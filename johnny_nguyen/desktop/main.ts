/**
 * The Electron main process — the whole of the shell's wiring.
 *
 * What this app *is* matters for reading the rest of the file: it is not a port of
 * the career dashboard, it is the existing Next app running on a loopback port
 * inside a native window. The reason it exists at all is that the dashboard's Claude
 * features shell out to the local `claude` CLI (see `src/lib/career/claudeCli.ts`),
 * and there is no `claude` binary on Vercel — localhost is the only place the app is
 * fully capable. So this process boots a server, points a window at it, and adds the
 * three things a browser tab cannot give you: a menu bar, a tray, and a global
 * hotkey.
 *
 * Responsibilities, and nothing beyond them:
 *
 *   - decide the run mode and where secrets live
 *   - boot the server, or explain in a dialog why it could not and quit
 *   - own the main window, the capture panel, the tray and the ⌥Space shortcut
 *   - notice if the server dies and offer to bring it back
 *
 * **The rule that shapes the error handling.** Never open a window this process
 * cannot fill. A blank white window with no explanation is the single worst outcome
 * available here — it looks like the app, so nobody suspects the server, and there is
 * nowhere to read what happened. Every failure path below therefore ends in a dialog
 * that names the thing that failed, followed by a quit.
 *
 * **The rule that shapes the lifecycle.** Never kill a server this process did not
 * start. In dev mode the handle's `stop()` is a no-op by construction, so quitting
 * the shell leaves your `npm run dev` running and your terminal where you left it.
 */

import path from 'node:path';

import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Tray,
} from 'electron';

import { serverUrl, type EnvCandidates } from './config';
import { startServer, ServerBootError, type ServerHandle } from './server';
import { buildMenu } from './menu';

/** Everything mutable in the process, in one place so the lifecycle is readable. */
let serverHandle: ServerHandle | null = null;
let mainWindow: BrowserWindow | null = null;
let captureWindow: BrowserWindow | null = null;
let tray: Tray | null = null;

/**
 * Set as soon as a quit is genuinely underway. Two things read it: the capture
 * window's close handler, which normally hides instead of closing and must stop doing
 * that when the app is actually going away; and the server's exit callback, which
 * must not offer to restart a server we deliberately just killed.
 */
let quitting = false;

/* -------------------------------------------------------------------- config */

/**
 * Where to look for secrets, in order. Only `mode: 'packaged'` consults these — a dev
 * boot attaches to a `next dev` that already loaded `.env.local` itself.
 *
 * The order is override, then user data, then repo. `userData` comes before the repo
 * path because the packaged app's whole point is to run without one, and a stale
 * checkout sitting on disk should never quietly out-rank the file the person
 * deliberately installed.
 */
function envCandidates(): EnvCandidates {
  return {
    override: process.env.LEDGER_ENV_FILE,
    appSupport: path.join(app.getPath('userData'), '.env.local'),
    repo: path.join(app.getAppPath(), '.env.local'),
  };
}

/**
 * Resolve a route against whatever the running server actually answers on.
 *
 * `serverUrl(port)` is the canonical form and is exactly what a packaged boot
 * produced, so the fallback is not dead code — it is the shape this returns whenever
 * we started the server ourselves. But dev mode attaches to a server *someone else*
 * started, on whatever host they started it on, and rewriting `localhost` to
 * `127.0.0.1` behind their back would be a gamble on which loopback address `next
 * dev` bound.
 *
 * It also has to be the same origin for both windows, which is less cosmetic than it
 * looks: the admin session is a cookie, cookies are per-origin, and `localhost` and
 * `127.0.0.1` are two different origins. Split them and you unlock the dashboard and
 * find the capture panel still showing the code gate.
 */
function pageUrl(handle: ServerHandle, routePath: string): string {
  const base = handle.url || serverUrl(handle.port);
  return new URL(routePath, base).toString();
}

/**
 * The renderer is loading a website — the same pages served to the public internet,
 * rendering text a language model wrote and rows a database returned. All three flags
 * are non-negotiable, and `preload.js` is the only thing that crosses the line.
 */
function rendererPreferences() {
  return {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    preload: path.join(__dirname, 'preload.js'),
  };
}

/* ------------------------------------------------------------------- windows */

function createMainWindow(handle: ServerHandle): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    title: 'Career Dashboard',
    icon: iconPath('icon.png'),
    // Held back until the first paint. Electron shows a white rectangle the instant
    // a window is created, and on a cold `next dev` the first compile of /career can
    // take fifteen seconds — which would be fifteen seconds of exactly the blank
    // window this whole file is written to avoid.
    show: false,
    webPreferences: rendererPreferences(),
  });

  // `ready-to-show` is the right *preferred* signal — it fires on the first paint,
  // so the window never appears as a white rectangle. It is not a reliable one:
  // Electron documents it as not always emitted, and it was observed silently never
  // firing here with `sandbox: true`, leaving a running app with a menu bar, a live
  // renderer, and no window anywhere on screen. That failure is indistinguishable
  // from a crash, which makes it worse than the blank rectangle it was avoiding.
  //
  // So the paint signal is the preference, not the contract. `did-finish-load`
  // catches a lost paint, a timer catches both being lost, and a failed load shows
  // the window anyway — an error page you can read beats an app that appears dead.
  // Whichever arrives first wins; `reveal` is idempotent.
  let shown = false;
  let fallback: ReturnType<typeof setTimeout> | null = null;

  const reveal = (why: string) => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    if (fallback) clearTimeout(fallback);
    win.show();
    console.log(`[career-dashboard] main window shown (${why})`);
  };

  // Longer than the ~15s a cold `next dev` spends compiling /career, so this only
  // ever fires when both real signals are genuinely lost.
  fallback = setTimeout(() => reveal('fallback timer'), 25_000);

  win.once('ready-to-show', () => reveal('ready-to-show'));
  win.webContents.once('did-finish-load', () => reveal('did-finish-load'));
  win.webContents.on('did-fail-load', (_event, code, description, url) => {
    // -3 is ERR_ABORTED, which a client-side navigation raises routinely.
    if (code === -3) return;
    console.error(`[career-dashboard] could not load ${url}: ${description} (${code})`);
    reveal('did-fail-load');
  });

  win.on('closed', () => {
    if (fallback) clearTimeout(fallback);
    mainWindow = null;
  });

  void win.loadURL(pageUrl(handle, '/career/admin'));
  return win;
}

/**
 * Show the quick-capture panel, creating it the first time it is asked for.
 *
 * Lazily, and then never again: constructing a `BrowserWindow` and loading a route
 * into it takes long enough to be felt, and this window is summoned by a keystroke
 * from inside another app. The second ⌥Space has to be instant, so the window is
 * hidden on close rather than destroyed and the page stays loaded and warm.
 * `capture/page.tsx` knows this and re-opens its dialog when it becomes visible.
 */
function showCapture(): void {
  // Before the server is up there is nothing to load, and the tray item and the
  // global shortcut both exist during boot. Doing nothing is right: a dialog here
  // would be a second, redundant explanation of a failure already on screen.
  if (!serverHandle) return;

  if (!captureWindow || captureWindow.isDestroyed()) {
    // 560x150 was the original size and it was wrong twice over, because it was
    // chosen for a Spotlight-style one-line capture bar and `QuickAdd` is not one.
    //
    // Width: `QuickAdd`'s dialog is `sm:max-w-[620px]`, and Tailwind's `sm:` starts
    // at 640px. At 560 the whole dialog fell below its own breakpoint and rendered
    // in the *phone* layout — a bottom-anchored sheet with a rounded top edge,
    // glued into a frameless box. 680 clears the breakpoint and gets the desktop
    // card the component was designed as, with a little room either side.
    //
    // Height: capture is two phases. Typing is one line; confirming is a form of
    // eighteen fields. The dialog is `max-h-[92dvh]`, so at 150px it had 138px to
    // put all eighteen in and scrolled inside a slot the size of a text box. 640
    // gives the `sm:max-h-[82vh]` card its full height with the 9vh top inset.
    //
    // Resizable, because a fixed guess is what caused this in the first place.
    captureWindow = new BrowserWindow({
      width: 680,
      height: 640,
      minWidth: 640,
      minHeight: 240,
      frame: false,
      resizable: true,
      alwaysOnTop: true,
      // It is a panel, not a document. It should not collect a Dock icon or an
      // entry in the window cycler.
      skipTaskbar: true,
      show: false,
      webPreferences: rendererPreferences(),
    });

    // Cmd+W on a frameless panel means "put it away", not "throw it out" — see the
    // lazy-creation note above. Only a real quit is allowed through.
    captureWindow.on('close', (event) => {
      if (quitting) return;
      event.preventDefault();
      captureWindow?.hide();
    });
    captureWindow.on('closed', () => {
      captureWindow = null;
    });

    void captureWindow.loadURL(pageUrl(serverHandle, '/career/admin/capture'));
  }

  // Re-centred every time. The panel is summoned from inside whatever app you were
  // in, possibly on a different display than last time, and it should land where you
  // are looking rather than where it happened to be left.
  captureWindow.center();
  captureWindow.show();
  captureWindow.focus();
}

/** Bring the dashboard back, re-creating it if it was closed outright. */
function showMain(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  if (serverHandle) mainWindow = createMainWindow(serverHandle);
}

/* ---------------------------------------------------------------------- tray */

/**
 * Resolve a file in `desktop/icon/`.
 *
 * The icons sit beside `desktop/dist/` rather than inside it because
 * `desktop/tsconfig.json` compiles `*.ts` and copies nothing else — so anything the
 * shell loads at runtime is found relative to the compiled file's *parent*, not its
 * own directory. Get this wrong and `createFromPath` returns an empty image rather
 * than throwing, which is the quiet kind of failure this file exists to avoid.
 */
function iconPath(file: string): string {
  return path.join(__dirname, '..', 'icon', file);
}

function createTray(): void {
  if (tray) return;

  // A *template* image: black pixels and an alpha channel, which macOS recolours to
  // suit the menu bar instead of drawing literally. The `Template` suffix in the
  // filename is the entire opt-in — AppKit keys off that exact word, and `@2x` beside
  // it is how the Retina variant is found. Rename either and the mark becomes a black
  // smudge, invisible against a dark menu bar.
  const image = nativeImage.createFromPath(iconPath('trayTemplate.png'));
  image.setTemplateImage(true);

  tray = new Tray(image);

  // `createFromPath` answers a missing or unreadable file with an empty image, not an
  // error. An empty image with no title is a genuinely invisible tray item: it exists,
  // it occupies menu bar space, it answers clicks, and there is nothing to click on.
  // So a lost icon degrades to the text mark rather than to nothing.
  if (image.isEmpty()) {
    console.warn(`[career-dashboard] tray icon missing at ${iconPath('trayTemplate.png')}`);
    tray.setTitle('\u25c6');
  }

  tray.setToolTip('Career Dashboard');

  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Career Dashboard', click: () => showMain() },
      { label: 'Quick capture', accelerator: 'Alt+Space', click: () => showCapture() },
      { type: 'separator' },
      { label: 'Quit', role: 'quit' },
    ]),
  );
}

/* --------------------------------------------------------------------- boot */

/**
 * Turn a boot failure into something a person can act on.
 *
 * `ServerBootError` carries whichever kind of detail its failure had: `tried` when no
 * `.env.local` was found (so the dialog can list the exact paths, which is the only
 * thing that makes "put the file somewhere" an actionable instruction), `logTail`
 * when the child started and then died (so the dialog can show the stderr that says
 * why, instead of a shrug).
 */
function reportBootFailure(error: unknown): void {
  const title = 'Career Dashboard could not start';

  if (error instanceof ServerBootError) {
    if (error.tried && error.tried.length > 0) {
      dialog.showErrorBox(
        title,
        `${error.message}\n\nLooked for a .env.local defining DATABASE_URL in:\n` +
          error.tried.map((candidate) => `  • ${candidate}`).join('\n'),
      );
      return;
    }
    if (error.logTail) {
      dialog.showErrorBox(title, `${error.message}\n\nLast output from the server:\n\n${error.logTail}`);
      return;
    }
    dialog.showErrorBox(title, error.message);
    return;
  }

  dialog.showErrorBox(title, error instanceof Error ? error.message : String(error));
}

/**
 * Start the server and open the dashboard on it.
 *
 * Also called by the restart path, which is why it tears down any existing handle
 * first — a restart that leaks the old child would leave a second Next server owning
 * a port and reading the same database.
 */
async function boot(): Promise<void> {
  if (serverHandle) {
    const previous = serverHandle;
    serverHandle = null;
    await previous.stop();
  }

  try {
    const handle = await startServer({
      // `isPackaged` is the only honest signal. An env var would be one more thing
      // to get wrong, and the two modes differ in whether we own the server's life,
      // which is not something to leave to a shell profile.
      mode: app.isPackaged ? 'packaged' : 'dev',
      appRoot: app.getAppPath(),
      candidates: envCandidates(),
    });

    serverHandle = handle;
    handle.onExit((code) => onServerExit(handle, code));

    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
    mainWindow = createMainWindow(handle);
  } catch (error) {
    reportBootFailure(error);
    app.quit();
  }
}

/**
 * The server died on its own.
 *
 * Offered rather than done silently: an automatic restart loop around a server that
 * crashes on startup is an infinite loop with a window flashing in it, and the exit
 * code is usually the most useful thing anyone will see about the failure.
 *
 * The `handle` it was registered for is compared against the current one so a
 * callback from a server we already replaced cannot pop a dialog about a process
 * nobody is waiting on.
 */
function onServerExit(handle: ServerHandle, code: number | null): void {
  if (quitting || serverHandle !== handle) return;
  serverHandle = null;

  const choice = dialog.showMessageBoxSync({
    type: 'error',
    buttons: ['Restart', 'Quit'],
    defaultId: 0,
    cancelId: 1,
    message: 'The Career Dashboard server stopped.',
    detail:
      code === null
        ? 'It was terminated by a signal. Nothing in the app will load until it is back.'
        : `It exited with code ${code}. Nothing in the app will load until it is back.`,
  });

  if (choice === 0) void boot();
  else app.quit();
}

/* ----------------------------------------------------------------- lifecycle */

void app.whenReady().then(async () => {
  // The Dock icon, for a run that has no app bundle to read one from. A packaged
  // build gets this from `build.icon` in `package.json` and never reaches here, but
  // `npm run desktop:dev` runs inside Electron's own bundle — so without this line
  // the dashboard sits in the Dock wearing Electron's default atom.
  app.dock?.setIcon(iconPath('icon.png'));

  // Without this there is no menu at all, and therefore no Cmd+C, Cmd+V, Cmd+A,
  // Cmd+Q, Cmd+W or Cmd+R. See `menu.ts` — it is the least obvious and most
  // load-bearing line in this file.
  Menu.setApplicationMenu(buildMenu(showCapture));

  // The one channel `preload.ts` exposes. Scoped to the capture panel deliberately:
  // a renderer asking to hide a window should only ever be able to hide its own, and
  // only this one.
  ipcMain.on('capture:close', (event) => {
    const sender = BrowserWindow.fromWebContents(event.sender);
    if (sender && sender === captureWindow) sender.hide();
  });

  await boot();

  // Nothing below should exist if the boot already decided to quit.
  if (!serverHandle) return;

  createTray();

  // ⌥Space is a popular chord — Spotlight replacements in particular tend to want
  // it. Losing it is a degraded app, not a broken one: the tray item and the app
  // menu both still open the panel. So this logs and carries on rather than failing
  // the launch over a keyboard shortcut.
  if (!globalShortcut.register('Alt+Space', showCapture)) {
    console.warn('[career-dashboard] ⌥Space is already taken; use the tray or the app menu.');
  }
});

// Deliberately does not quit. The tray is the app's real home — closing the
// dashboard window is "I am done reading", not "I am done capturing", and the whole
// point of a global hotkey is that it works when no window is open.
app.on('window-all-closed', () => {
  /* keep running */
});

// Clicking the Dock icon. The window may have been closed rather than hidden, so
// `showMain` re-creates it when there is nothing left to show.
app.on('activate', () => showMain());

/**
 * Stop the child before the process goes away.
 *
 * `before-quit` is synchronous and `stop()` is not — SIGTERM, up to three seconds of
 * grace, then SIGKILL — so the first quit is cancelled, the stop is awaited, and the
 * quit is re-issued. `serverHandle` is cleared first so the second pass falls
 * straight through instead of looping.
 *
 * In dev mode all of this costs nothing: `stop()` resolves immediately having killed
 * nothing, because the `next dev` on :3000 belongs to the terminal that started it.
 */
app.on('before-quit', (event) => {
  quitting = true;
  globalShortcut.unregisterAll();

  const handle = serverHandle;
  if (!handle) return;

  serverHandle = null;
  event.preventDefault();
  void handle.stop().finally(() => app.quit());
});
