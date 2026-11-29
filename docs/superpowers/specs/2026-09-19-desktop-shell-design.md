# Ledger desktop shell — design

**Date:** 2026-09-19
**Status:** approved, ready to build
**Scope:** project 1 of 4. The Electron shell only.

---

## Why this exists

The career ledger's Claude features run through the local `claude` CLI, because the
subscription OAuth token is refused when this app calls `/v1/messages` directly (see
`src/lib/career/claudeCli.ts`). There is no `claude` binary on Vercel, so **localhost
is the only place Claude works**.

The desktop app is not a port of the dashboard. It is *the same Next.js app, running
locally, in a native shell* — the one environment where the ledger is fully capable.

This framing is also the answer to the sync requirement: "anything changed on the web
must appear in the desktop app." There is one `src/`, one set of components, one API.
A change to the web **is** a change to the desktop app, structurally, not by
discipline.

## Non-goals

Explicitly out of scope for v1, and not to be added opportunistically:

- Auto-update, code signing, notarization
- Native notifications
- Deep links (`ledger://`)
- Offline mode or any local cache
- Any reimplementation of a screen that already exists on the web
- The three Claude features (NL commands, weekly review, triage) — those are
  projects 2–4, built in the Next app, not in Electron

---

## Architecture

```
Electron main (Node)
  ├─ spawn Next standalone server → 127.0.0.1:<free port>
  │    └─ existing API routes → Neon, and spawn('claude')
  ├─ BrowserWindow → http://127.0.0.1:<port>/career/admin
  ├─ Tray + global hotkey (⌥Space) → frameless capture panel
  └─ on quit: kill the child
```

**Renderer is sandboxed.** `contextIsolation: true`, `nodeIntegration: false`,
`sandbox: true`. It is loading a website; all Node privilege stays in main.

**The child runs on Electron's bundled Node** via `ELECTRON_RUN_AS_NODE=1`, so the
packaged `.app` does not require a system Node install. This is the difference
between "works on my machine" and "works".

**Claude is unchanged.** `claudeCli.ts` spawns from the Next server process exactly as
it does today. Nothing in this project touches it.

---

## Module contract

Three modules, disjoint ownership, wired through the types below. **These signatures
are the contract — implement to them exactly; do not renegotiate them locally.**

### `desktop/config.ts` — pure, no `electron`, no `child_process`

Must stay importable by `tsx` with no Electron present, because the check script
imports it directly.

```ts
export type RunMode = 'dev' | 'packaged';

/** Where a packaged app looks for secrets, in order. */
export type EnvCandidates = {
  /** $LEDGER_ENV_FILE, when set. */
  override?: string;
  /** ~/Library/Application Support/Ledger/.env.local */
  appSupport: string;
  /** The repo path, baked in at build time. Dev convenience. */
  repo?: string;
};

export type EnvResolution =
  | { ok: true; path: string; values: Record<string, string> }
  | { ok: false; tried: string[] };

/** Parse a dotenv file's text. Handles quotes, `#` comments, blank lines, and
 *  values containing `=` or `&`. Never throws. */
export function parseEnvFile(text: string): Record<string, string>;

/** First candidate that exists AND defines DATABASE_URL wins. On failure the
 *  result lists every path tried, in order, for the error dialog. */
export function resolveEnvFile(
  candidates: EnvCandidates,
  read: (path: string) => string | null,
): EnvResolution;

/** The URL the window loads. */
export function serverUrl(port: number, path?: string): string;

/** argv for the Next standalone server child. */
export function buildServerArgs(serverJsPath: string): string[];

/** env for that child: inherited + parsed secrets + PORT/HOSTNAME +
 *  ELECTRON_RUN_AS_NODE. Must not mutate its inputs. */
export function buildServerEnv(
  base: NodeJS.ProcessEnv,
  secrets: Record<string, string>,
  port: number,
): NodeJS.ProcessEnv;
```

### `desktop/server.ts` — impure. Imports `config.ts`. No `electron` import.

```ts
export type ServerOptions = {
  mode: RunMode;
  /** mode 'dev': the URL of an already-running `next dev`. */
  devUrl?: string;
  /** mode 'packaged': directory containing .next/standalone/server.js */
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

export class ServerBootError extends Error {
  readonly tried?: string[];
  readonly logTail?: string;
}

/** In 'dev' mode: verifies devUrl answers and returns a handle whose stop() is a
 *  no-op — it must never kill a server it did not start.
 *  In 'packaged' mode: resolves env, picks a free port, spawns, waits for health.
 *  Throws ServerBootError with `tried` (env missing) or `logTail` (boot failed). */
export async function startServer(opts: ServerOptions): Promise<ServerHandle>;
```

Health check: poll `GET /career` until a non-5xx response or timeout (20s). A dev
server compiling on first hit can take >15s — do not use a short timeout.

### `desktop/main.ts`, `menu.ts`, `preload.ts` — Electron only

`main.ts` owns app lifecycle, the main window, the tray, the global hotkey, and
translating a `ServerBootError` into a dialog that names what failed.

`menu.ts` builds the application menu. **Electron ships no menu by default**, which
means no Cmd+C, Cmd+V, Cmd+A, Cmd+Q, Cmd+W or Cmd+R until one exists. Easy to skip,
miserable to live with.

`preload.ts` is the only IPC bridge, exposed via `contextBridge`. v1 needs one
channel: the capture panel telling main to close it.

---

## Run modes

| Command | Behaviour |
|---|---|
| `npm run desktop:dev` | Attaches to an existing `next dev` on :3000. Never spawns a server, never kills one. Hot reload intact. |
| `npm run desktop:build` | `next build` (with `output: 'standalone'`), then electron-builder → `Ledger.app` |

---

## Secrets

The packaged app has no repo, so `resolveEnvFile` tries, in order:

1. `$LEDGER_ENV_FILE`
2. `~/Library/Application Support/Ledger/.env.local`
3. the repo path baked in at build time

A candidate counts only if it exists **and** defines `DATABASE_URL`. If none does, the
app shows a dialog listing every path it tried and quits. It never starts a window it
cannot fill — a blank window with no explanation is the worst available outcome.

No secret is ever written into the bundle.

---

## Native affordances — v1

- Main window, 1280×860, remembers nothing (no state persistence in v1)
- Tray menu: Open Ledger / Quick capture / Quit
- Global hotkey **⌥Space** → frameless always-on-top capture panel, 560×150,
  Escape closes
- Full application menu (see `menu.ts` above)

**Admin unlock persists.** Electron keeps cookies in its own userData partition, so
the code is entered once, ever.

---

## The one web-side change

`/career/admin/capture` — a route rendering only the existing `QuickAdd` dialog, no
dashboard chrome, for the capture panel to load. Per the sync principle it lands on
the web too, where it is harmless.

It must reuse `QuickAdd`; it must not fork it.

---

## Failure modes

Each of these otherwise presents to the user as a blank window:

| Failure | Behaviour |
|---|---|
| Port taken | Pick another; never hard-code |
| `.env.local` not found | Dialog naming every path tried, then quit |
| Server won't boot | Dialog with the last ~20 lines of its stderr |
| Server dies later | `onExit` fires; dialog offers Restart or Quit |
| Dev server not running (`desktop:dev`) | Dialog saying to run `npm run dev` first |

---

## Testing

`scripts/check-desktop.ts`, in the repo's existing tsx-assertion style (no test
runner — see `scripts/check-career-*.ts`), wired into `npm run check`.

Covers the pure surface of `config.ts`:

- `parseEnvFile`: quotes, `#` comments, blank lines, values containing `=` and `&`
  (the real `.env.local` has both — it broke a shell `source` earlier in this
  project), CRLF, and a trailing newline-less final line
- `resolveEnvFile`: order of precedence; a file that exists but lacks
  `DATABASE_URL` is skipped, not accepted; the failure path lists every path tried
- `serverUrl` / `buildServerArgs` / `buildServerEnv`: exact output, and that
  `buildServerEnv` does not mutate `base`

The window, tray and hotkey are verified by launching the app.

---

## Risk

Packaging `.next/standalone` + `.next/static` + `public` into an Electron bundle is
the fiddly part. The failure mode is an app that works in dev and 404s everything once
packaged. Mitigation: `desktop:dev` ships first and is independently useful;
packaging is a separate, later step.
