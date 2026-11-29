/**
 * Every decision the desktop shell can make without touching the world.
 *
 * **Why this module is pure, and why that is enforced rather than hoped for.** It
 * imports nothing — no `electron`, no `node:child_process`, no `node:fs`. That is a
 * hard constraint, not a preference: `scripts/check-desktop.ts` imports this file
 * directly under `tsx`, in a plain Node process where `require('electron')` resolves
 * to a path string and `app` does not exist. The moment something in here reaches
 * for Electron, the entire assertion suite stops running and the shell's only
 * automated coverage disappears. `resolveEnvFile` therefore takes its reader as an
 * argument instead of calling `fs.readFileSync` itself.
 *
 * **Why the split is drawn here specifically.** The rest of the shell is spawning,
 * health-polling, tray icons and window lifecycle — I/O against Electron, which this
 * repo has no runner or mocking library to fake. So everything that *can* be decided
 * by a function from values to values is decided in this file, and the untestable
 * remainder is kept as thin as it will go.
 *
 * **What goes wrong if this is wrong.** All of it fails silently. Pick the wrong
 * `.env.local` and the Next server boots without `DATABASE_URL` and every query
 * fails inside a page the user is staring at. Corrupt the connection string while
 * parsing it and Neon refuses the handshake with an error that names nothing in this
 * codebase. Point the window at the wrong port and it renders nothing at all. A
 * desktop app has no error page and no console anyone will read — it just shows a
 * blank window. These functions exist to make that class of failure impossible
 * before a window is ever created.
 *
 * Module style: CommonJS, compiled by `desktop/tsconfig.json`. No `import.meta`.
 */

/** `dev` attaches to an already-running `next dev`; `packaged` spawns its own server. */
export type RunMode = 'dev' | 'packaged';

/** Where a packaged app looks for secrets, in order. */
export type EnvCandidates = {
  /**
   * `$LEDGER_ENV_FILE`, when set. The variable keeps its original name on purpose:
   * it is a contract with whatever already exports it, not a label anybody reads.
   */
  override?: string;
  /**
   * `.env.local` under Electron's `userData`, which is
   * `~/Library/Application Support/<app name>/` on macOS. The directory follows
   * `app.getName()` rather than being spelled out here, so it is `Career Dashboard`
   * either way: unpackaged, `app.getName()` reads the top-level `productName` in
   * `package.json`; packaged, it reads `CFBundleName`, which electron-builder writes
   * from `build.productName`. Those two keys are the same string and have to stay
   * that way, or a packaged build stops finding the file a dev run wrote.
   */
  appSupport: string;
  /** The repo path, baked in at build time. Dev convenience. */
  repo?: string;
};

export type EnvResolution =
  | { ok: true; path: string; values: Record<string, string> }
  | { ok: false; tried: string[] };

/**
 * Parse a dotenv file's text into key/value pairs.
 *
 * This is a deliberate re-implementation rather than a `dotenv` dependency: the
 * packaged main process should not carry a runtime dependency to read one file, and
 * the handful of rules below are the whole of what this project's `.env.local`
 * actually uses.
 *
 * The rules it honours, and why each one is here:
 *
 *   - **The value is everything after the *first* `=`.** This project's
 *     `DATABASE_URL` is a Neon connection string containing `?sslmode=require&
 *     channel_binding=require`. Splitting on every `=` truncates it into something
 *     that is still a plausible-looking URL, which is how that mistake survives
 *     review and fails at connect time instead.
 *   - **`#` starts a comment only after whitespace, and never inside quotes.** A
 *     generated password or a URL fragment contains `#` often enough that the naive
 *     rule silently hands back a truncated credential.
 *   - **`export KEY=value` is accepted**, because a file that has been `source`d
 *     from a shell at some point tends to acquire the prefix.
 *   - **It never throws.** A hand-edited env file picks up malformed lines, and
 *     refusing to start over one line is worse than ignoring it. Anything that is
 *     not a well-formed assignment is dropped; the caller's real check is whether
 *     `DATABASE_URL` came back, not whether every line parsed.
 */
export function parseEnvFile(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  if (typeof text !== 'string') return values;

  // Split on \n and strip a trailing \r, which covers LF, CRLF and a final line
  // with no newline after it in one pass. A \r left glued to the end of a value is
  // the classic version of this bug: it survives every log statement and every
  // string comparison you would write to look for it.
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\r$/, '').trim();
    if (line === '' || line.startsWith('#')) continue;

    const assignment = line.startsWith('export ') ? line.slice('export '.length).trim() : line;

    // First `=` only — see the note about connection strings above.
    const separator = assignment.indexOf('=');
    if (separator <= 0) continue;

    const key = assignment.slice(0, separator).trim();
    // Anything that is not a shell-legal name is a malformed line, not a variable.
    // This is what drops `=novalue` and prose lines that happen to contain an `=`.
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    values[key] = readValue(assignment.slice(separator + 1).trim());
  }

  return values;
}

/**
 * Turn the right-hand side of an assignment into its value: unwrap a matching pair
 * of quotes, or strip a trailing comment from a bare value.
 */
function readValue(raw: string): string {
  const quote = raw.charAt(0);

  if (quote === '"' || quote === "'") {
    // The *first* closing quote, not the last: whatever follows it is a comment or
    // stray whitespace, and treating a `#` inside a later comment as part of the
    // value is how `KEY="a" # note "b"` turns into nonsense.
    const close = raw.indexOf(quote, 1);
    if (close > 0) {
      const inner = raw.slice(1, close);
      // Only double quotes expand escapes, matching every dotenv implementation.
      // A single-quoted value is literal, which is what you want for a password
      // that contains a backslash.
      return quote === '"' ? inner.replace(/\\n/g, '\n').replace(/\\r/g, '\r') : inner;
    }
    // An unterminated quote is a typo. Fall through and keep the text rather than
    // dropping a line that probably holds the one secret that matters.
  }

  // Whitespace then `#` ends an unquoted value. Without the whitespace requirement
  // this would eat the tail of `postgres://user:pa#ss@host/db`.
  const comment = raw.search(/\s#/);
  return comment === -1 ? raw : raw.slice(0, comment).trim();
}

/**
 * First candidate that exists **and** defines a non-empty `DATABASE_URL` wins.
 *
 * "Exists" is not a sufficient test on its own, and that is the point of this
 * function. A packaged app's Application Support directory can easily hold a stale
 * or half-written `.env.local` from an earlier run; accepting it because the file is
 * there means booting a server that cannot reach the database, which presents as a
 * working window full of failed queries. Requiring the one variable that nothing
 * works without turns that into a clean "not found" and lets the next candidate win.
 *
 * `read` is injected so this module stays importable without `node:fs` — see the
 * file header. It returns `null` for a missing file; if it throws instead (a
 * permissions error on a path outside the sandbox, say), that is one dead candidate
 * rather than a dead app, so the throw is swallowed and the search continues.
 *
 * On total failure the result lists every path actually attempted, in order, because
 * the only useful thing the error dialog can say is "here is where I looked".
 * Candidates that were never configured are not paths that were tried, so they are
 * left out of `tried` entirely rather than printed as `undefined`.
 */
export function resolveEnvFile(
  candidates: EnvCandidates,
  read: (path: string) => string | null,
): EnvResolution {
  const tried: string[] = [];

  for (const path of [candidates.override, candidates.appSupport, candidates.repo]) {
    if (!path) continue;
    tried.push(path);

    let text: string | null = null;
    try {
      text = read(path);
    } catch {
      continue;
    }
    if (typeof text !== 'string') continue;

    const values = parseEnvFile(text);
    if (!values.DATABASE_URL || values.DATABASE_URL.trim() === '') continue;

    return { ok: true, path, values };
  }

  return { ok: false, tried };
}

/**
 * The URL the window loads.
 *
 * Always `127.0.0.1` rather than `localhost`: on a machine whose resolver answers
 * `localhost` with `::1` first, a server bound to IPv4 is simply not there, and the
 * window shows nothing while `curl localhost` from a terminal works fine. Pinning
 * both ends of this to the same literal removes the question. `buildServerEnv` sets
 * the matching `HOSTNAME`.
 */
export function serverUrl(port: number, path?: string): string {
  const origin = `http://127.0.0.1:${port}`;
  if (!path) return origin;
  return path.startsWith('/') ? `${origin}${path}` : `${origin}/${path}`;
}

/**
 * argv for the Next standalone server child.
 *
 * One element today, and a function anyway, so that the shape of the spawn call is
 * fixed by something the check script covers rather than by an array literal buried
 * in `server.ts`.
 */
export function buildServerArgs(serverJsPath: string): string[] {
  return [serverJsPath];
}

/**
 * The environment for the child server: inherited env, then the resolved secrets,
 * then the three variables this shell owns outright.
 *
 * The precedence is deliberate in both directions. Secrets beat the inherited
 * environment so that a `DATABASE_URL` exported in whatever shell launched the app
 * cannot quietly point the desktop app at a different database than the file it just
 * told the user it was reading. `PORT`, `HOSTNAME` and `ELECTRON_RUN_AS_NODE` beat
 * *everything*, because they are not configuration: the port was chosen by binding
 * it a moment ago, the hostname has to match the URL the window is about to load,
 * and the run-as-node flag is what makes `process.execPath` behave like Node instead
 * of relaunching Electron. An `.env.local` with a leftover `PORT=3000` in it would
 * otherwise start the server somewhere the window is not looking.
 *
 * It returns a new object and mutates neither input, because the caller passes
 * `process.env` straight in and goes on using it afterwards.
 */
export function buildServerEnv(
  base: NodeJS.ProcessEnv,
  secrets: Record<string, string>,
  port: number,
): NodeJS.ProcessEnv {
  return {
    ...base,
    ...secrets,
    PORT: String(port),
    HOSTNAME: '127.0.0.1',
    ELECTRON_RUN_AS_NODE: '1',
  };
}
