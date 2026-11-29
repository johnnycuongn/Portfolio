# Ledger Desktop Shell Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An Electron shell that runs the existing Next.js career ledger locally, so the Claude CLI features work, with native capture affordances on top.

**Architecture:** Electron's main process boots the Next server as a child (dev mode attaches to an existing `next dev` instead) and points a sandboxed `BrowserWindow` at it. Pure configuration logic is isolated in `desktop/config.ts` so it can be asserted without Electron. Nothing re-implements a screen the web already has.

**Tech Stack:** Electron 41, TypeScript (CommonJS for `desktop/`, separate tsconfig), Next.js 15, tsx assertion scripts (no test runner in this repo).

**Spec:** `docs/superpowers/specs/2026-09-19-desktop-shell-design.md`

## Global Constraints

- **Node/module style in `desktop/`:** CommonJS, compiled by `desktop/tsconfig.json` to `desktop/dist/`. Do **not** use ESM `import.meta` — it will not compile.
- **`desktop/config.ts` must never import `electron` or `child_process`.** `scripts/check-desktop.ts` imports it under `tsx` where Electron does not exist.
- **The root `tsconfig.json` excludes `desktop/`.** Typecheck desktop code with `npm run desktop:compile`, not `npx tsc --noEmit`.
- **No test runner.** Assertions are `tsx` scripts using `node:assert/strict`, matching `scripts/check-career-plan.ts`. `scripts/check-desktop.ts` is already wired into `npm run check`.
- **Renderer security, non-negotiable:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- **Child server runs on Electron's Node** via `ELECTRON_RUN_AS_NODE: '1'`.
- **Never kill a server you did not start.** In dev mode `stop()` is a no-op.
- **Health-check timeout is 20000ms.** A cold `next dev` first hit takes >15s.
- **Comment style:** this repo writes substantial explanatory comments that say *why*, not *what*. Match `src/lib/career/claudeCli.ts`. Do not write bare code.
- **Do not create `electron-builder.yml` or any packaging config.** Packaging is deliberately out of scope for this plan.
- **Do not modify** `package.json`, `tsconfig.json`, `desktop/tsconfig.json`, or `.gitignore` — they are already configured.

---

### Task 1: Pure configuration logic + assertions

**Files:**
- Create: `johnny_nguyen/desktop/config.ts`
- Create: `johnny_nguyen/scripts/check-desktop.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: everything in the contract below. Tasks 2 and 3 import from `desktop/config.ts` and rely on these exact names and types.

```ts
export type RunMode = 'dev' | 'packaged';

export type EnvCandidates = {
  override?: string;
  appSupport: string;
  repo?: string;
};

export type EnvResolution =
  | { ok: true; path: string; values: Record<string, string> }
  | { ok: false; tried: string[] };

export function parseEnvFile(text: string): Record<string, string>;
export function resolveEnvFile(
  candidates: EnvCandidates,
  read: (path: string) => string | null,
): EnvResolution;
export function serverUrl(port: number, path?: string): string;
export function buildServerArgs(serverJsPath: string): string[];
export function buildServerEnv(
  base: NodeJS.ProcessEnv,
  secrets: Record<string, string>,
  port: number,
): NodeJS.ProcessEnv;
```

Behavioural requirements, all asserted in Step 1:

- `parseEnvFile` handles `KEY=value`, single and double quotes, `#` comment lines, inline `#` only when preceded by whitespace outside quotes, blank lines, CRLF, a final line with no trailing newline, values containing `=` and `&`, and `export KEY=value`. Never throws. Ignores malformed lines rather than failing.
- `resolveEnvFile` tries `override`, then `appSupport`, then `repo`, in that order. A candidate qualifies only if `read` returns a string **and** the parsed result has a non-empty `DATABASE_URL`. Undefined candidates are skipped without appearing in `tried`. On total failure, `tried` lists every path actually attempted, in order.
- `serverUrl(port)` → `http://127.0.0.1:<port>`; `serverUrl(port, '/career/admin')` → `http://127.0.0.1:<port>/career/admin`. A `path` that does not start with `/` gets one added.
- `buildServerArgs(p)` → `[p]`.
- `buildServerEnv` returns a new object; it must not mutate `base` or `secrets`. It sets `PORT` to `String(port)`, `HOSTNAME` to `'127.0.0.1'`, and `ELECTRON_RUN_AS_NODE` to `'1'`. Secrets override `base`. `PORT`/`HOSTNAME`/`ELECTRON_RUN_AS_NODE` override both.

- [ ] **Step 1: Write the failing assertions**

Create `johnny_nguyen/scripts/check-desktop.ts`. Open with a file comment in the style of `scripts/check-career-plan.ts` explaining that this covers the desktop shell's pure configuration surface, and why it matters (a wrong env resolution is a blank window with no explanation).

```ts
import assert from 'node:assert/strict';

import {
  buildServerArgs,
  buildServerEnv,
  parseEnvFile,
  resolveEnvFile,
  serverUrl,
} from '../desktop/config';

/* ------------------------------------------------------------- parseEnvFile */

{
  const parsed = parseEnvFile(
    [
      '# a comment',
      '',
      'PLAIN=value',
      'QUOTED="double quoted"',
      "SINGLE='single quoted'",
      'export EXPORTED=exported-value',
      'WITH_EQUALS=postgres://u:p@host/db?sslmode=require&channel_binding=require',
      'TRAILING=value # not a comment because it is quoted below',
      'HASHED=value  # trailing comment',
      'EMPTY=',
      'NO_NEWLINE_AT_EOF=last',
    ].join('\n'),
  );

  assert.equal(parsed.PLAIN, 'value');
  assert.equal(parsed.QUOTED, 'double quoted');
  assert.equal(parsed.SINGLE, 'single quoted');
  assert.equal(parsed.EXPORTED, 'exported-value');
  // The real .env.local has both `=` and `&` in DATABASE_URL. Splitting on every
  // `=` or treating `&` specially corrupts the connection string silently.
  assert.equal(
    parsed.WITH_EQUALS,
    'postgres://u:p@host/db?sslmode=require&channel_binding=require',
  );
  assert.equal(parsed.HASHED, 'value');
  assert.equal(parsed.EMPTY, '');
  assert.equal(parsed.NO_NEWLINE_AT_EOF, 'last');
  assert.equal('# a comment' in parsed, false);
}

{
  // CRLF must not leave a \r glued to every value.
  const parsed = parseEnvFile('A=one\r\nB=two\r\n');
  assert.equal(parsed.A, 'one');
  assert.equal(parsed.B, 'two');
}

{
  // Never throws, whatever it is handed.
  for (const junk of ['', '\n\n\n', 'no equals sign here', '=novalue', '   ']) {
    assert.doesNotThrow(() => parseEnvFile(junk));
  }
}

/* ----------------------------------------------------------- resolveEnvFile */

const DB = 'DATABASE_URL=postgres://u:p@host/db\n';

{
  // Precedence: override wins outright.
  const result = resolveEnvFile(
    { override: '/o/.env', appSupport: '/a/.env', repo: '/r/.env' },
    (p) => (p === '/o/.env' || p === '/a/.env' ? DB : null),
  );
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.path, '/o/.env');
}

{
  // A file that exists but has no DATABASE_URL is skipped, not accepted.
  const result = resolveEnvFile(
    { appSupport: '/a/.env', repo: '/r/.env' },
    (p) => (p === '/a/.env' ? 'GEMINI_AI_API_KEY=x\n' : DB),
  );
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.path, '/r/.env');
}

{
  // An empty DATABASE_URL does not qualify either.
  const result = resolveEnvFile(
    { appSupport: '/a/.env', repo: '/r/.env' },
    (p) => (p === '/a/.env' ? 'DATABASE_URL=\n' : DB),
  );
  assert.equal(result.ok && result.path, '/r/.env');
}

{
  // Total failure lists every path tried, in order, for the dialog.
  const result = resolveEnvFile(
    { override: '/o/.env', appSupport: '/a/.env', repo: '/r/.env' },
    () => null,
  );
  assert.equal(result.ok, false);
  assert.deepEqual(result.ok === false && result.tried, ['/o/.env', '/a/.env', '/r/.env']);
}

{
  // Undefined candidates never appear in `tried`.
  const result = resolveEnvFile({ appSupport: '/a/.env' }, () => null);
  assert.deepEqual(result.ok === false && result.tried, ['/a/.env']);
}

/* --------------------------------------------------------------- serverUrl */

assert.equal(serverUrl(3210), 'http://127.0.0.1:3210');
assert.equal(serverUrl(3210, '/career/admin'), 'http://127.0.0.1:3210/career/admin');
assert.equal(serverUrl(3210, 'career/admin'), 'http://127.0.0.1:3210/career/admin');

/* --------------------------------------------------------- buildServerArgs */

assert.deepEqual(buildServerArgs('/app/.next/standalone/server.js'), [
  '/app/.next/standalone/server.js',
]);

/* ---------------------------------------------------------- buildServerEnv */

{
  const base: NodeJS.ProcessEnv = { PATH: '/usr/bin', PORT: '3000', EXISTING: 'keep' };
  const secrets = { DATABASE_URL: 'postgres://x', EXISTING: 'overridden' };
  const env = buildServerEnv(base, secrets, 4321);

  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.DATABASE_URL, 'postgres://x');
  assert.equal(env.EXISTING, 'overridden', 'secrets win over inherited env');
  assert.equal(env.PORT, '4321', 'the chosen port wins over an inherited PORT');
  assert.equal(env.HOSTNAME, '127.0.0.1');
  assert.equal(env.ELECTRON_RUN_AS_NODE, '1');

  // Inputs are not mutated — main reuses process.env afterwards.
  assert.equal(base.PORT, '3000');
  assert.equal(base.EXISTING, 'keep');
  assert.equal(secrets.EXISTING, 'overridden');
}

console.log('check-desktop: ok');
```

- [ ] **Step 2: Run it to confirm it fails**

```bash
cd johnny_nguyen && npx tsx scripts/check-desktop.ts
```

Expected: failure — `Cannot find module '../desktop/config'`.

- [ ] **Step 3: Implement `desktop/config.ts`**

Write the module to satisfy every assertion above. Include a file-header comment explaining that this module is deliberately pure so the check script can import it without Electron, and that it is the only place env resolution is decided.

- [ ] **Step 4: Run it to confirm it passes**

```bash
cd johnny_nguyen && npx tsx scripts/check-desktop.ts
```

Expected: `check-desktop: ok`

- [ ] **Step 5: Confirm the suite and the compile are both clean**

```bash
cd johnny_nguyen && npm run check && npx tsc --noEmit
```

Expected: every `check-*` line prints `ok`, and `tsc` prints nothing.

- [ ] **Step 6: Commit**

```bash
git add johnny_nguyen/desktop/config.ts johnny_nguyen/scripts/check-desktop.ts
git commit -m "feat(desktop): pure config surface for the Electron shell"
```

---

### Task 2: Next server lifecycle

**Files:**
- Create: `johnny_nguyen/desktop/server.ts`

**Interfaces:**
- Consumes, from `desktop/config.ts` (Task 1 — assume it exists and matches exactly):
  ```ts
  import {
    buildServerArgs, buildServerEnv, resolveEnvFile, serverUrl,
    type EnvCandidates, type RunMode,
  } from './config';
  ```
- Produces, imported by Task 3:
  ```ts
  export type ServerOptions = {
    mode: RunMode;
    devUrl?: string;
    appRoot?: string;
    candidates: EnvCandidates;
  };

  export type ServerHandle = {
    url: string;
    port: number;
    stop(): Promise<void>;
    onExit(cb: (code: number | null) => void): void;
  };

  export class ServerBootError extends Error {
    readonly tried?: string[];
    readonly logTail?: string;
    constructor(message: string, detail?: { tried?: string[]; logTail?: string });
  }

  export async function startServer(opts: ServerOptions): Promise<ServerHandle>;
  ```

Requirements:

- **`mode: 'dev'`** — do not resolve env, do not spawn, do not pick a port. Poll `opts.devUrl` (default `http://localhost:3000`) for health. On success return a handle whose `url` is `devUrl`, `port` is that URL's port, `stop()` resolves immediately having killed nothing, and `onExit` never fires. On failure throw `ServerBootError` whose message tells the person to run `npm run dev` first.
- **`mode: 'packaged'`** — call `resolveEnvFile`. On `ok: false` throw `ServerBootError` carrying `tried`. Otherwise pick a free port, spawn `process.execPath` with `buildServerArgs(path.join(appRoot, '.next/standalone/server.js'))` and `buildServerEnv(process.env, values, port)`, `cwd` set to the standalone directory. Collect stderr into a rolling buffer of the last 20 lines. Wait for health. On timeout or early child exit, kill the child and throw `ServerBootError` carrying `logTail`.
- **Free port:** bind a `node:net` server to port 0 on 127.0.0.1, read the assigned port, close, return it. Do not hard-code and do not scan a range.
- **Health check:** poll `serverUrl(port, '/career')` every 300ms until a response with `status < 500`, or 20000ms elapses. Use `fetch`. A connection refusal is a retry, not a failure.
- **`stop()`** in packaged mode sends `SIGTERM`, waits up to 3000ms for exit, then `SIGKILL`. Resolves either way. Calling it twice is safe.
- **`onExit`** registers callbacks fired when the child exits *after* a successful boot. Callbacks registered before boot completes must still fire.

- [ ] **Step 1: Write `desktop/server.ts`**

Implement to the contract above. This module has no assertions of its own — it is all process and network I/O, and the repo has no test runner or mocking library. Its pure inputs are already covered by Task 1. Comment the non-obvious decisions: why dev mode never kills, why the timeout is 20s, why stderr is kept.

- [ ] **Step 2: Verify it compiles**

```bash
cd johnny_nguyen && npm run desktop:compile
```

Expected: no output, and `desktop/dist/server.js` exists.

- [ ] **Step 3: Verify dev-mode health detection against a real server**

With `npm run dev` running on :3000 in another terminal:

```bash
cd johnny_nguyen && npx tsx -e "
import { startServer } from './desktop/server';
const h = await startServer({ mode: 'dev', candidates: { appSupport: '/nope' } });
console.log('url:', h.url, 'port:', h.port);
await h.stop();
console.log('stop() resolved and killed nothing');
"
```

Expected: `url: http://localhost:3000 port: 3000`, then the stop line. Confirm your `npm run dev` is **still running** afterwards — that is the "never kill a server you did not start" rule.

- [ ] **Step 4: Verify the dev-mode failure path**

With nothing on port 9999:

```bash
cd johnny_nguyen && npx tsx -e "
import { startServer, ServerBootError } from './desktop/server';
try {
  await startServer({ mode: 'dev', devUrl: 'http://localhost:9999', candidates: { appSupport: '/nope' } });
  console.log('FAIL: expected a throw');
} catch (e) {
  console.log('threw ServerBootError:', e instanceof ServerBootError);
  console.log('message:', (e as Error).message);
}
"
```

Expected: `true`, and a message naming `npm run dev`. This takes 20s — that is the health timeout, and is correct.

- [ ] **Step 5: Verify the missing-env failure path**

```bash
cd johnny_nguyen && npx tsx -e "
import { startServer, ServerBootError } from './desktop/server';
try {
  await startServer({ mode: 'packaged', appRoot: '/tmp/nope', candidates: { appSupport: '/tmp/nope/.env.local' } });
  console.log('FAIL: expected a throw');
} catch (e) {
  const err = e as ServerBootError;
  console.log('tried:', err.tried);
}
"
```

Expected: `tried: [ '/tmp/nope/.env.local' ]`.

- [ ] **Step 6: Commit**

```bash
git add johnny_nguyen/desktop/server.ts
git commit -m "feat(desktop): boot and supervise the Next server"
```

---

### Task 3: Electron shell and capture route

**Files:**
- Create: `johnny_nguyen/desktop/main.ts`
- Create: `johnny_nguyen/desktop/menu.ts`
- Create: `johnny_nguyen/desktop/preload.ts`
- Create: `johnny_nguyen/src/app/career/admin/capture/page.tsx`

**Interfaces:**
- Consumes, from `desktop/server.ts` (Task 2 — assume it exists and matches exactly):
  ```ts
  import { startServer, ServerBootError, type ServerHandle } from './server';
  ```
  and from `desktop/config.ts` (Task 1):
  ```ts
  import { serverUrl, type EnvCandidates } from './config';
  ```
- Produces: the app entry point. `package.json` already has `"main": "desktop/dist/main.js"`.

Requirements:

**`menu.ts`** exports `buildMenu(onCapture: () => void): Menu`. Electron ships **no** default menu, so without this there is no Cmd+C, Cmd+V, Cmd+A, Cmd+Q, Cmd+W or Cmd+R. Include the standard macOS app menu, an Edit menu with the standard roles (`undo`, `redo`, `cut`, `copy`, `paste`, `selectAll`), a View menu (`reload`, `toggleDevTools`, zoom roles), a Window menu, and a Ledger menu item "Quick capture" bound to `Alt+Space` calling `onCapture`.

**`preload.ts`** exposes exactly one bridge via `contextBridge.exposeInMainWorld('ledger', { closeCapture: () => ipcRenderer.send('capture:close') })`. Nothing else.

**`main.ts`** owns:

- Mode detection: `app.isPackaged ? 'packaged' : 'dev'`.
- Env candidates: `override` from `process.env.LEDGER_ENV_FILE`; `appSupport` = `path.join(app.getPath('userData'), '.env.local')`; `repo` = `path.join(app.getAppPath(), '.env.local')`.
- Boot: `await startServer(...)`, then create the main window at 1280×860 loading `serverUrl(port, '/career/admin')`, with `webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload }`.
- **Boot failure:** catch `ServerBootError`. If `tried` is set, `dialog.showErrorBox` listing every path, one per line. If `logTail` is set, show the message plus the log tail. Otherwise show the message. Then `app.quit()`. Never open a window that cannot be filled.
- **Server death:** `handle.onExit(...)` → `dialog.showMessageBox` with Restart and Quit. Restart re-runs the boot sequence.
- Tray: an icon with a menu of Open Ledger / Quick capture / Quit. Use `nativeImage.createEmpty()` as a placeholder with a `// TODO` comment noting the real icon arrives later — a tray with no icon is invisible on macOS, so also set `tray.setTitle('◆')` so it can be found.
- Global hotkey: `globalShortcut.register('Alt+Space', showCapture)`. If registration returns false, log it and carry on — another app may own that chord; it must not be fatal.
- Capture panel: a 560×150 frameless, always-on-top, non-resizable `BrowserWindow` loading `serverUrl(port, '/career/admin/capture')`, hidden rather than destroyed on close, created lazily on first use. `ipcMain.on('capture:close', ...)` hides it. Escape is handled by the web page, which already closes the QuickAdd dialog.
- Lifecycle: `app.on('window-all-closed')` does **not** quit (the tray keeps it alive). `app.on('before-quit')` calls `handle.stop()` and `globalShortcut.unregisterAll()`. `app.on('activate')` re-shows the main window.

**`src/app/career/admin/capture/page.tsx`** — a route rendering only the existing `QuickAdd` dialog, no dashboard chrome. It **must reuse** `@/app/career/_components/QuickAdd/QuickAdd`; do not fork it. Read that component first: it takes `{ open, onClose }` and needs a client wrapper to hold `open` state, so this page is a thin server component rendering a small `'use client'` wrapper defined in the same file. `onClose` should call `window.ledger?.closeCapture?.()` when present, so it works in Electron and degrades harmlessly in a browser. Follow the existing admin pages' conventions: `export const dynamic = 'force-dynamic'`, a `metadata` export with `robots: { index: false, follow: false }`, and `requireAdmin()` / `<CodeGate />` exactly as `src/app/career/admin/goal/[id]/page.tsx` does.

- [ ] **Step 1: Read the components you are reusing**

```bash
cd johnny_nguyen && sed -n '1,60p' src/app/career/_components/QuickAdd/QuickAdd.tsx && cat src/app/career/admin/goal/\[id\]/page.tsx
```

Note `QuickAdd`'s exact props and the admin page's gate pattern before writing anything.

- [ ] **Step 2: Write `menu.ts` and `preload.ts`**

Both are small and have no dependency on the other two files.

- [ ] **Step 3: Write the capture route**

- [ ] **Step 4: Verify the web side compiles and lints**

```bash
cd johnny_nguyen && npx tsc --noEmit && npx next lint --file src/app/career/admin/capture/page.tsx
```

Expected: no output from `tsc`; `✔ No ESLint warnings or errors`.

- [ ] **Step 5: Write `main.ts`**

- [ ] **Step 6: Verify the desktop code compiles**

```bash
cd johnny_nguyen && npm run desktop:compile
```

Expected: no output, and `desktop/dist/main.js` exists.

- [ ] **Step 7: Launch it**

With `npm run dev` running on :3000 in another terminal:

```bash
cd johnny_nguyen && npm run desktop:dev
```

Expected: a window opens on the admin dashboard (or the code gate). Check each of these and report what you saw:
- Cmd+C / Cmd+V work in a text field
- The tray item appears in the menu bar and its three items work
- ⌥Space opens the capture panel; Escape closes it
- Quitting leaves the `npm run dev` on :3000 **still running**

- [ ] **Step 8: Commit**

```bash
git add johnny_nguyen/desktop/main.ts johnny_nguyen/desktop/menu.ts johnny_nguyen/desktop/preload.ts johnny_nguyen/src/app/career/admin/capture/page.tsx
git commit -m "feat(desktop): Electron shell, tray, hotkey and capture panel"
```

---

## Self-review notes

- **Spec coverage:** architecture → Tasks 2, 3. Module contract → Tasks 1, 2, 3. Run modes → Task 2 (dev/packaged branches) and the `desktop:dev` script (already added). Secrets → Task 1 (`resolveEnvFile`) and Task 3 (dialog). Native affordances → Task 3. Web capture route → Task 3. Failure modes → Task 2 (throwing) and Task 3 (dialogs). Testing → Task 1.
- **Deliberately deferred:** `output: 'standalone'` in `next.config.ts` and `electron-builder.yml`. Both belong to packaging, which the spec defers; `mode: 'packaged'` is implemented and unit-covered but is not exercised end-to-end until then.
- **Type consistency:** `EnvCandidates`, `EnvResolution`, `RunMode`, `ServerOptions`, `ServerHandle`, `ServerBootError`, `startServer`, `serverUrl`, `buildServerArgs`, `buildServerEnv`, `parseEnvFile`, `resolveEnvFile` are spelled identically in the spec, Task 1's contract, Task 2's consumes/produces, and Task 3's consumes.
