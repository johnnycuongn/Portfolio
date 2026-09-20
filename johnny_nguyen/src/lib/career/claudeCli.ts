/**
 * Claude, through the local Claude Code CLI rather than the HTTP API.
 *
 * **Why a subprocess instead of the SDK.** The credential this project has is a
 * subscription OAuth token (`sk-ant-oat01…`), minted by a `claude` login. That token
 * authenticates against `api.anthropic.com` — `GET /v1/models` answers 200 with it —
 * but `POST /v1/messages` from this app is refused with a bare `rate_limit_error`
 * carrying no quota headers, and it stays refused with a freshly minted token, a day
 * later, while `/usage` reports the subscription nowhere near its limits. Every
 * quota explanation is eliminated by those four facts together; what is left is that
 * the token is scoped to Claude Code and is not a general-purpose API credential.
 *
 * So: let Claude Code make the call. The CLI is the context the token is issued for,
 * and it answers in about six seconds.
 *
 * **The cost of this choice, stated plainly.** It is a local-development path. There
 * is no `claude` binary on Vercel and no way to log one in there, so in a deployed
 * build every call here fails — deliberately, and detectably, via `CLI_MISSING`.
 * Callers must have an answer for that:
 *
 *   - quick-add falls through to Gemini/Groq, which is what its provider chain is for
 *   - the plan generator has no fallback and says so to the person's face
 *
 * A console API key (`sk-ant-api03…`) with `x-api-key` is what makes either work in
 * production. This module is the thing that makes them work *now*, on a laptop.
 *
 * **On spawning a process from a request handler.** Both callers are behind
 * `adminOnly()`. Beyond that, three things keep the blast radius small: the prompt
 * travels on stdin rather than argv, so nothing in it is ever parsed as a flag;
 * the agent is given no MCP servers and no tools at all unless the caller names
 * one — the only caller that does is quick-add's suggestion path, and the only
 * name it passes is `WebSearch`, so nothing spawned here can read a file and
 * nothing reaches the network without a deliberate opt-in;
 * and it runs in a temp directory with nothing to find.
 */

import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';

/** Roughly seven times a normal answer. Long enough to be generous, short enough to fail. */
export const CLAUDE_TIMEOUT_MS = 90_000;

/** `claude` is not on PATH — the deployed case, and worth telling apart from a bad answer. */
export const CLI_MISSING = 'cli_missing';

export type ClaudeCliOptions = {
  /** Replaces Claude Code's own agent prompt wholesale. */
  system: string;
  /** The user turn. Sent on stdin. */
  prompt: string;
  model: string;
  /** Caller's cancellation. Raced against the timeout. */
  signal?: AbortSignal;
  /**
   * Tools the agent may use. Empty — the default — means none at all, which is
   * what every caller but quick-add's suggestion path wants.
   */
  tools?: readonly string[];
  /**
   * Turns the agent may take. A tool call and the answer after it are separate
   * turns, so a one-turn agent can never use a tool it was granted: raise this
   * whenever `tools` is non-empty.
   */
  maxTurns?: number;
  /** Overrides `CLAUDE_TIMEOUT_MS`. Searching takes longer than answering. */
  timeoutMs?: number;
};

/**
 * The argv, alone, so it can be asserted without spawning anything.
 *
 * Exported for `scripts/check-career-suggest.ts`, which pins the no-arguments
 * result to the exact array this project has always used. That assertion is the
 * guard on the decision below: tools are opt-in per call, so granting one caller
 * a capability cannot leak into the others.
 */
export function buildCliArgs({
  system,
  model,
  tools = [],
  maxTurns = 1,
}: {
  system: string;
  model: string;
  tools?: readonly string[];
  maxTurns?: number;
}): string[] {
  return [
    '-p', // print mode: one turn, prompt on stdin, then exit
    '--output-format',
    'json',
    '--model',
    model,
    '--system-prompt',
    system,
    '--max-turns',
    String(maxTurns),
    // No MCP servers, ever, and no tools unless the caller named one. The only
    // name any caller passes is WebSearch, from quick-add's suggestion path —
    // nothing here can read a file, and nothing reaches the network uninvited.
    '--allowedTools',
    tools.join(' '),
    '--strict-mcp-config',
  ];
}

/**
 * The CLI's `--output-format json` envelope. Only the three fields used here are
 * declared; it carries session id, cost and token usage as well.
 */
type CliEnvelope = {
  is_error?: boolean;
  result?: string;
  subtype?: string;
};

/**
 * One shot. Resolves to the assistant's text, or throws.
 *
 * Throws `Error(CLI_MISSING)` when the binary is absent, so a caller can tell "not
 * installed here" from "asked and got nothing useful" — the first is a deployment
 * fact worth explaining to someone, the second is a retry.
 */
export async function askClaudeCli({
  system,
  prompt,
  model,
  signal,
  tools,
  maxTurns,
  timeoutMs,
}: ClaudeCliOptions): Promise<string> {
  const args = buildCliArgs({ system, model, tools, maxTurns });

  // Strip both API credentials so the CLI uses the subscription login rather than
  // falling back to pay-per-token billing on a key that happens to be exported.
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;

  const timeout = AbortSignal.timeout(timeoutMs ?? CLAUDE_TIMEOUT_MS);
  const raw = await run('claude', args, prompt, {
    env,
    // An empty-ish directory: no CLAUDE.md to pick up, no repo to wander into.
    cwd: tmpdir(),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });

  let envelope: CliEnvelope;
  try {
    envelope = JSON.parse(raw) as CliEnvelope;
  } catch {
    throw new Error('claude returned something that was not JSON');
  }

  if (envelope.is_error || !envelope.result) {
    throw new Error(envelope.subtype ? `claude: ${envelope.subtype}` : 'claude returned no result');
  }

  return envelope.result;
}

/** True when the CLI is simply not installed, as it never is on Vercel. */
export function isCliMissing(error: unknown): boolean {
  return error instanceof Error && error.message === CLI_MISSING;
}

/**
 * Spawn, feed stdin, collect stdout. Rejects with stderr's text on a non-zero exit
 * so the caller logs why rather than just the code.
 */
function run(
  cmd: string,
  args: string[],
  stdin: string,
  opts: { env: NodeJS.ProcessEnv; cwd: string; signal: AbortSignal },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { ...opts, stdio: ['pipe', 'pipe', 'pipe'] });

    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));

    child.on('error', (error: NodeJS.ErrnoException) => {
      // ENOENT is the deployed case and gets its own sentinel. An abort also
      // lands here, having already killed the child.
      reject(error.code === 'ENOENT' ? new Error(CLI_MISSING) : error);
    });

    child.on('close', (code) =>
      code === 0 ? resolve(out) : reject(new Error(err.trim() || `claude exited ${code}`)),
    );

    // stdin rather than argv: no length ceiling, and nothing in the prompt can
    // ever be read as a flag.
    child.stdin.on('error', () => {
      /* the child died before reading; `close` reports the real reason */
    });
    child.stdin.end(stdin);
  });
}

/**
 * Is there a `claude` on PATH at all?
 *
 * It spawns `--version` rather than shelling out to `which`, so it answers the
 * question that actually matters — can this process start the binary — on every
 * platform, without a shell.
 *
 * Two rules keep this off the critical path, because it is awaited by the
 * request that opens quick-add and that request also carries the goal picker:
 *
 * - The probe is aborted after {@link PROBE_TIMEOUT_MS}. `--version` answers in
 *   milliseconds; anything slower is a first-run consent prompt, a stalled
 *   update check or a wrapper waiting on stdin, and the honest answer is "no".
 * - A "no" is cached only for {@link RETRY_AFTER_MS}, never for the life of the
 *   process. A yes cannot go stale, but a no can — the CLI may be installed, or
 *   the machine unwedged, while the server runs.
 *
 * Used to decide whether to *offer* a feature. It is never a security control:
 * `adminOnly()` guards the route whatever this returns.
 */
const PROBE_TIMEOUT_MS = 2_000;
const RETRY_AFTER_MS = 30_000;

let availability: Promise<boolean> | null = null;
/** When the cached answer turned out to be `false`; `0` while it is `true` or pending. */
let negativeAt = 0;

export function claudeCliAvailable(): Promise<boolean> {
  if (availability !== null && negativeAt !== 0 && Date.now() - negativeAt >= RETRY_AFTER_MS) {
    availability = null;
  }
  availability ??= probeCli();
  return availability;
}

function probeCli(): Promise<boolean> {
  negativeAt = 0;
  return new Promise<boolean>((resolve) => {
    // `signal` makes node kill the child on timeout and surface it as `error`,
    // the same mechanism `run()` uses. `stdio: 'ignore'` means there is no pipe
    // left holding the event loop open afterwards.
    const child = spawn('claude', ['--version'], {
      stdio: 'ignore',
      cwd: tmpdir(),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  }).then((answer) => {
    if (!answer) negativeAt = Date.now();
    return answer;
  });
}
