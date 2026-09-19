/**
 * The only bridge between the sandboxed renderer and the main process.
 *
 * The renderer is loading a website — the same Next app that is also served to a
 * browser on the public internet — so it runs with `contextIsolation: true`,
 * `nodeIntegration: false` and `sandbox: true`. All Node privilege stays in main.
 * That is not a precaution for its own sake: the pages here render text a language
 * model wrote and rows a database returned, and the moment any of that executes with
 * `require` in scope, a prompt injection is a shell.
 *
 * `contextBridge` is what keeps that true while still allowing one specific thing
 * through. It copies a frozen, structured-cloned surface into the page's world; the
 * page can call `window.ledger.closeCapture()` but cannot reach `ipcRenderer`,
 * cannot enumerate other channels, and cannot hand main anything but the send.
 *
 * **Exactly one channel, deliberately.** v1 needs the capture panel to tell main to
 * put itself away — the panel is frameless, so it has no close button, and Escape is
 * handled by the web page's own dialog rather than by the shell. Everything else the
 * app does goes over HTTP to the local Next server, which is already the security
 * boundary it was designed to be. Every additional channel added here is a new piece
 * of main-process API reachable from a web page, so the bar for a second one is that
 * it genuinely cannot be done in the page.
 *
 * `capture:close` is fire-and-forget (`send`, not `invoke`): the page is telling the
 * shell about an intention, not asking it a question, and there is no answer it
 * could do anything with.
 */

import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('ledger', {
  /** Ask the shell to hide the quick-capture panel. No-op in an ordinary browser. */
  closeCapture: () => ipcRenderer.send('capture:close'),
});
