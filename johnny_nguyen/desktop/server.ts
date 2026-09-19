/**
 * The Next server, as the desktop shell sees it: start it, know when it is ready,
 * know when it dies, and — in dev — know to keep your hands off it.
 *
 * **Two modes, and the asymmetry between them is the whole point.** In `packaged`
 * mode this module owns the server: it picks the port, spawns the process, and is
 * responsible for reaping it. In `dev` mode it owns nothing. Someone already has
 * `npm run dev` running in a terminal, usually with unsaved work in flight, and the
 * shell is merely a second window onto it. So dev mode never spawns and — the rule
 * that matters — `stop()` never kills. Quitting the desktop app must leave that
 * terminal exactly as it found it. The cost of getting this wrong is someone's dev
 * server vanishing for reasons they cannot see, which is a genuinely awful bug to
 * chase, so the no-op is explicit rather than incidental.
 *
 * **Why `electron` is not imported here.** This module is reachable from `tsx` for
 * the plan's verification steps, and from `scripts/` in principle. Everything it
 * needs — spawn, net, fetch — is plain Node. `process.execPath` happens to be the
 * Electron binary when Electron is the one running us, which is exactly how the
 * child ends up on Electron's bundled Node (see `buildServerEnv`'s
 * `ELECTRON_RUN_AS_NODE`); no Electron API is required to arrange that.
 *
 * **Why everything here is failure-shaped.** Every failure this module can hit
 * presents to the user as a blank window unless it is named. So the only way out of
 * `startServer` other than a live handle is a `ServerBootError` carrying enough for
 * `main.ts` to write a dialog a person can act on: `tried` (the paths searched for
 * secrets) or `logTail` (what the child said on its way down).
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';

import {
  buildServerArgs,
  buildServerEnv,
  resolveEnvFile,
  serverUrl,
  type EnvCandidates,
  type RunMode,
} from './config';

export type ServerOptions = {
  mode: RunMode;
  /** mode 'dev': the URL of an already-running `next dev`. */
  devUrl?: string;
  /** mode 'packaged': directory containing `.next/standalone/server.js`. */
  appRoot?: string;
  candidates: EnvCandidates;
};

export type ServerHandle = {
  url: string;
  port: number;
  stop(): Promise<void>;
  /** Fires if the child exits on its own — main offers a restart. */
  onExit(cb: (code: number | null) => void): void;
};

/**
 * A boot that failed with something worth showing a person.
 *
 * `tried` and `logTail` are mutually exclusive in practice and both optional: the
 * dialog in `main.ts` picks its shape from whichever is present, and falls back to
 * the bare message when neither is.
 */
export class ServerBootError extends Error {
  readonly tried?: string[];
  readonly logTail?: string;

  constructor(message: string, detail?: { tried?: string[]; logTail?: string }) {
    super(message);
    this.name = 'ServerBootError';
    this.tried = detail?.tried;
    this.logTail = detail?.logTail;
  }
}

/**
 * Twenty seconds, and not a shorter number however tempting.
 *
 * `next dev` compiles a route on its first request. For `/career` — server
 * components, Drizzle, the whole dashboard tree — that regularly runs past fifteen
 * seconds on a cold `.next`. A five-second timeout would "fail" against a server
 * that is working perfectly and about to answer, and would do it most reliably on
 * the very first launch after a checkout, which is the worst possible first
 * impression. Twenty is long enough to cover that and still short enough that a
 * genuinely dead server is reported while the person is still watching.
 */
const HEALTH_TIMEOUT_MS = 20_000;

/** Fast enough to feel instant once the server is up; slow enough not to spin a core. */
const HEALTH_POLL_MS = 300;

/**
 * `/career` rather than `/`. It exercises the real route tree — if this answers, the
 * window has something to show. A 200 from a static root page would prove much less.
 */
const HEALTH_PATH = '/career';

/** Where `npm run dev` puts it. Overridable, because someone will run on another port. */
const DEFAULT_DEV_URL = 'http://localhost:3000';

/**
 * How much of the child's stderr to keep. Enough to carry a stack trace and the line
 * above it, little enough to paste into a dialog box without it becoming a wall.
 */
const STDERR_TAIL_LINES = 20;

/** Grace between SIGTERM and SIGKILL. Next flushes and closes well inside this. */
const STOP_GRACE_MS = 3_000;

/**
 * Get a live server, or throw explaining why there isn't one.
 *
 * Callers should assume this takes seconds, not milliseconds — the health wait is the
 * bulk of it in both modes — and should not race it against a window that is already
 * open. `main.ts` waits for this before creating a `BrowserWindow` precisely so it
 * never shows a frame it cannot fill.
 */
export async function startServer(opts: ServerOptions): Promise<ServerHandle> {
  return opts.mode === 'dev' ? attachToDevServer(opts) : spawnPackagedServer(opts);
}

/* ------------------------------------------------------------------ dev mode */

/**
 * Attach to a server someone else started.
 *
 * No env resolution (the dev server already read `.env.local` itself), no port
 * selection (it is wherever they put it), no spawn, and — the important part — a
 * `stop()` that does nothing at all and an `onExit` that will never fire. We have no
 * child, so we have no business claiming to supervise one.
 */
async function attachToDevServer(opts: ServerOptions): Promise<ServerHandle> {
  const url = opts.devUrl ?? DEFAULT_DEV_URL;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ServerBootError(`devUrl is not a URL: ${url}`);
  }

  try {
    await waitForHealth(new URL(HEALTH_PATH, parsed).toString(), () => null);
  } catch {
    // The underlying message is "nothing answered", which is true but unhelpful.
    // What the person needs is the command that fixes it.
    throw new ServerBootError(
      `No dev server answered at ${url}. Run \`npm run dev\` in johnny_nguyen first, ` +
        `then start the desktop shell again.`,
    );
  }

  return {
    // Returned verbatim rather than via `parsed.toString()`, which would normalise
    // `http://localhost:3000` into a trailing-slash form and make every log line and
    // every comparison against the configured value subtly disagree.
    url,
    port: Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80)),
    stop: async () => {
      /* Deliberately nothing: we did not start it, so it is not ours to stop. */
    },
    onExit: () => {
      /* Deliberately nothing: there is no child whose exit we could observe. */
    },
  };
}

/* ------------------------------------------------------------- packaged mode */

/**
 * Own the server end to end: find secrets, find a port, spawn, wait, supervise.
 *
 * Ordering note: env resolution happens before anything else, including validating
 * `appRoot`. A missing `.env.local` is by far the likeliest failure on a fresh
 * machine, and its dialog (the list of paths tried) is the most actionable one we
 * have, so it wins the right to be reported first.
 */
async function spawnPackagedServer(opts: ServerOptions): Promise<ServerHandle> {
  const resolution = resolveEnvFile(opts.candidates, readIfPresent);
  if (!resolution.ok) {
    throw new ServerBootError(
      'No .env.local defining DATABASE_URL was found, so the ledger has no database to read.',
      { tried: resolution.tried },
    );
  }

  if (!opts.appRoot) {
    throw new ServerBootError("startServer({ mode: 'packaged' }) requires appRoot.");
  }

  const serverJs = join(opts.appRoot, '.next/standalone/server.js');
  const port = await freePort();

  /**
   * Created before the spawn, on purpose. The child's `exit` listener closes over
   * this array rather than over a snapshot of it, so a callback registered at any
   * point — including by a caller that is still inside `await startServer(...)` —
   * is seen by an exit that happens later.
   */
  const exitCallbacks: Array<(code: number | null) => void> = [];

  /** Last lines of stderr, kept rolling so memory does not grow with uptime. */
  const stderrTail: string[] = [];

  /** Set once, by whichever of `exit` or `error` lands first. */
  let dead: { code: number | null; reason: string } | null = null;
  let booted = false;

  const child = spawn(process.execPath, buildServerArgs(serverJs), {
    // Next's standalone output resolves `.next/static` and `public` relative to its
    // own directory, so it must be launched from there, not from the app root.
    cwd: dirname(serverJs),
    env: buildServerEnv(process.env, resolution.values, port),
    // stdout is piped rather than inherited because a packaged .app has nowhere to
    // inherit to; it is drained below so a full pipe can never stall the child.
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  child.stdout?.resume();

  // Why stderr is kept at all: when the server fails to boot, its stderr is the only
  // evidence of why — a bad DATABASE_URL, a port collision, a missing build. Without
  // it the dialog can only say "it didn't start", which tells the person nothing.
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    for (const line of chunk.split('\n')) {
      if (!line.trim()) continue;
      stderrTail.push(line);
      if (stderrTail.length > STDERR_TAIL_LINES) stderrTail.shift();
    }
  });

  // `error` is the spawn itself failing (no such binary, no permission). The child
  // never existed, so it is recorded as a death rather than waited on.
  child.on('error', (error: Error) => {
    dead ??= { code: null, reason: `the server process could not be started: ${error.message}` };
    stderrTail.push(error.message);
  });

  child.on('exit', (code) => {
    dead ??= { code, reason: `the server exited with code ${code} before it answered` };
    // Only after a successful boot. An exit *during* boot is reported by the throw
    // below, and firing "the server died, restart?" at someone who never got a
    // window would be nonsense.
    if (booted) for (const cb of exitCallbacks) cb(code);
  });

  try {
    await waitForHealth(serverUrl(port, HEALTH_PATH), () => dead?.reason ?? null);
  } catch (error) {
    // Kill before throwing: a child that is merely slow rather than dead would
    // otherwise outlive the app that spawned it and hold the port.
    await terminate(child, () => dead !== null);
    throw new ServerBootError((error as Error).message, {
      logTail: stderrTail.join('\n'),
    });
  }

  booted = true;

  // Memoised, so a `before-quit` that fires alongside a tray "Quit" does not send two
  // SIGTERMs and start two kill timers. Calling `stop()` twice is safe by design.
  let stopping: Promise<void> | null = null;

  return {
    url: serverUrl(port),
    port,
    stop: () => (stopping ??= terminate(child, () => dead !== null)),
    onExit: (cb) => {
      exitCallbacks.push(cb);
    },
  };
}

/* -------------------------------------------------------------------- pieces */

/**
 * Poll until the server answers, the caller says to give up, or the budget runs out.
 *
 * `abandon` is how a dead child short-circuits the wait: without it a server that
 * crashed on line one would still cost the full twenty seconds before we said so.
 *
 * A connection refusal is a retry, never a failure — that is simply "not listening
 * yet", which is the expected state for most of this loop. Anything under 500 counts
 * as alive, including a 404 or a redirect: the question being asked is "is there a
 * Next server on the other end", not "is this route healthy".
 */
async function waitForHealth(healthUrl: string, abandon: () => string | null): Promise<void> {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;

  for (;;) {
    const reason = abandon();
    if (reason) throw new Error(reason);

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error(`nothing answered at ${healthUrl} within ${HEALTH_TIMEOUT_MS}ms`);
    }

    try {
      // The per-request timeout is the whole remaining budget rather than some small
      // fixed value, because on a cold `next dev` the first request *is* the fifteen
      // second wait — it hangs while the route compiles and then answers. Aborting it
      // early would throw away the very request that was about to succeed.
      const response = await fetch(healthUrl, { signal: AbortSignal.timeout(remaining) });
      void response.body?.cancel();
      if (response.status < 500) return;
    } catch {
      /* Refused, reset, or aborted at the deadline — the loop decides what that means. */
    }

    await delay(Math.min(HEALTH_POLL_MS, Math.max(0, deadline - Date.now())));
  }
}

/**
 * Ask the OS for a port rather than guessing one.
 *
 * Binding to port 0 and reading back the assignment is the only approach without a
 * race worth worrying about and without a hard-coded number that will one day collide
 * with whatever else the person has running. There is a theoretical window between
 * closing this probe and the child binding, which is unavoidable and vanishingly
 * unlikely; scanning a fixed range would be strictly worse on both counts.
 */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = address && typeof address === 'object' ? address.port : null;
      probe.close(() => {
        if (port === null) reject(new Error('the OS did not report a port'));
        else resolve(port);
      });
    });
  });
}

/**
 * SIGTERM, then SIGKILL if it is still there after the grace period. Resolves either
 * way — a caller shutting down has no useful response to "the kill failed", and
 * hanging `before-quit` on it would leave the app unquittable.
 */
function terminate(child: ChildProcess, hasExited: () => boolean): Promise<void> {
  if (hasExited() || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const hard = setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS);
    // Unreferenced so a child that dies promptly (the normal case) does not leave the
    // event loop pinned open for three seconds waiting on a timer nobody needs.
    hard.unref?.();

    child.once('exit', () => {
      clearTimeout(hard);
      resolve();
    });

    child.kill('SIGTERM');
  });
}

/**
 * Read a candidate env file, treating every failure as absence.
 *
 * `resolveEnvFile` is handed this rather than `fs` directly so it stays pure and
 * testable; from its side "not there", "no permission" and "it is a directory" are
 * all the same answer — try the next path.
 */
function readIfPresent(filePath: string): string | null {
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
