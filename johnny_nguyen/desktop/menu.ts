/**
 * The application menu.
 *
 * **Why this file exists at all.** Electron ships no menu by default. Not a reduced
 * one — none. And on macOS the menu bar is where the standard editing accelerators
 * actually live, so an app without a menu is an app where Cmd+C, Cmd+V, Cmd+A,
 * Cmd+Z, Cmd+W, Cmd+R and Cmd+Q all silently do nothing. The window still renders,
 * the page still works, and copying a goal title out of it is impossible. It is the
 * single easiest thing to skip when wiring a shell and the most miserable to live
 * with afterwards, because nothing about it looks broken — it just refuses.
 *
 * So the bulk of this is `role:` entries rather than hand-written handlers. A role
 * is Electron's name for "the platform's own version of this command": it carries
 * the correct label, the correct accelerator for the OS, the correct enabled state,
 * and it targets whatever is focused rather than a window we happened to capture in
 * a closure. Writing `click: () => webContents.copy()` instead would be more code
 * and a worse menu — it would fire at the wrong window and it would stay enabled
 * when there is nothing to copy.
 *
 * The one non-standard item is Quick capture, which is the same action the tray item
 * and the ⌥Space global shortcut invoke. It is listed here as well because a global
 * shortcut is invisible: a chord nobody can discover is a chord nobody uses, and the
 * menu is the only place in the app that can tell you it exists.
 */

import { app, Menu, type MenuItemConstructorOptions } from 'electron';

/**
 * Build the menu.
 *
 * `onCapture` is injected rather than imported because the capture panel is owned by
 * `main.ts` — this module knows that something should happen, not what. That keeps
 * the menu free of any dependency on window lifecycle, which is the part most likely
 * to change once there is more than one panel.
 */
export function buildMenu(onCapture: () => void): Menu {
  const isMac = process.platform === 'darwin';

  const template: MenuItemConstructorOptions[] = [
    // The macOS application menu — the one bearing the app's own name, which holds
    // About, Services, Hide and Quit. `role: 'appMenu'` would give the default
    // version; it is spelled out here only so Quit keeps its accelerator explicitly
    // on the record, since losing Cmd+Q is the failure this file is guarding.
    ...(isMac
      ? ([
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ] satisfies MenuItemConstructorOptions[])
      : []),

    // The app's own verbs. Only one so far. It sits before Edit rather than after so
    // that the app's actual purpose is the first thing to the right of the app menu,
    // where a File menu would normally be — this app has no files to open.
    {
      label: 'Career Dashboard',
      submenu: [
        {
          label: 'Quick capture',
          // ⌥Space, matching the global shortcut registered in `main.ts`. The two
          // are separate registrations of the same chord: this one works when the
          // app is focused, the global one works when it is not.
          accelerator: 'Alt+Space',
          click: () => onCapture(),
        },
        { type: 'separator' },
        // Cmd+W closes the focused window. In this app that is usually the capture
        // panel, which intercepts its own close and hides instead, so this is
        // "put it away" rather than "destroy it".
        { role: 'close' },
      ],
    },

    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        // The renderer is a web page full of text fields, so the pasteboard should
        // behave the way it does in a browser: drop the source formatting unless
        // asked otherwise.
        ...(isMac
          ? ([
              { role: 'pasteAndMatchStyle' },
              { role: 'delete' },
              { role: 'selectAll' },
            ] satisfies MenuItemConstructorOptions[])
          : ([{ role: 'delete' }, { type: 'separator' }, { role: 'selectAll' }] satisfies MenuItemConstructorOptions[])),
      ],
    },

    {
      label: 'View',
      submenu: [
        // Reload matters more here than in a normal desktop app: the content is a
        // Next dev server, and after an edit that the fast-refresh socket missed,
        // Cmd+R is the difference between debugging the shell and debugging nothing.
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },

    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac
          ? ([{ type: 'separator' }, { role: 'front' }] satisfies MenuItemConstructorOptions[])
          : ([{ role: 'close' }] satisfies MenuItemConstructorOptions[])),
      ],
    },
  ];

  return Menu.buildFromTemplate(template);
}
