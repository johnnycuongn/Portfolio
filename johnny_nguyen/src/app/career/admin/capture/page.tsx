'use client';

/**
 * `/career/admin/capture` — the quick-add box with nothing else around it.
 *
 * This is the one web-side change the desktop shell asks for. The Electron capture
 * panel is a 560×150 frameless always-on-top window summoned with ⌥Space, and it has
 * to load *something*; this is that something. Per the sync principle that governs
 * the whole desktop project — one `src/`, one set of components, no second
 * implementation of a screen that already exists — it lands on the web too, where a
 * URL that opens straight into the capture dialog is harmless and occasionally
 * useful.
 *
 * **It reuses `QuickAdd`, it does not fork it.** Every behaviour worth having here
 * already lives in that component: the model parse that always hands back a form, the
 * offline fallback, the focus trap, the Escape handler, the phone sheet layout that
 * happens to be exactly right for a 560px panel. A copy would drift within a week and
 * the drift would be invisible, because nobody opens two capture boxes side by side.
 *
 * **Why this file is a client component, and what that costs.** The plan called for a
 * server component holding `requireAdmin()` and a `'use client'` wrapper "in the same
 * file". That is not possible: `'use client'` is a module-level boundary, so one file
 * is either a Server Component or a Client Component and never both. `QuickAdd` needs
 * `onClose`, a function, which a server component cannot hand to a client one. Rather
 * than split into a second file, the two things the server version was buying are
 * bought another way:
 *
 *   - **The gate.** `useCareerChrome().editable` is the *same boolean* the server
 *     computed — `career/layout.tsx` calls `requireAdmin()` and passes it into
 *     `CareerChrome`, which ANDs it with "are we in the admin tree". Reading it here
 *     reproduces `!(await requireAdmin()) → <CodeGate />` exactly, including the
 *     unlock path: `CodeGate` calls `router.refresh()`, the layout re-runs on the
 *     server, and the gate swaps for the box without a navigation.
 *   - **noindex and dynamic rendering.** Both are already settled one level up.
 *     `career/layout.tsx` exports `robots: { index: false, follow: false }` for the
 *     entire subtree, and its `requireAdmin()` reads cookies, which opts every page
 *     under it out of static prerendering. A `metadata` export is illegal in a client
 *     component and a `force-dynamic` export would be restating what the layout has
 *     already forced.
 *
 * **Closing.** The panel is frameless, so it has no close button, and the shell hides
 * it rather than destroying it — creating a `BrowserWindow` is far too slow to do on
 * a keystroke. So closing is two things at once: dismiss the dialog locally, and tell
 * main to put the window away over the one IPC channel `preload.ts` exposes. The
 * optional chaining is what makes the same route work in an ordinary browser tab,
 * where `window.ledger` simply is not there.
 *
 * Because the window is hidden and not destroyed, the page survives between
 * summonings — so it has to notice when it is on screen again and re-open. Otherwise
 * the second ⌥Space of the session shows an empty panel, which reads as a hang.
 */

import { useCallback, useEffect, useState } from 'react';

import CodeGate from '../_components/CodeGate';
import QuickAdd from '../../_components/QuickAdd/QuickAdd';
import { useCareerChrome } from '../../_components/PanelLayout/CareerChrome';

declare global {
  interface Window {
    /**
     * The bridge `desktop/preload.ts` installs. Optional on both levels on purpose:
     * in a browser the whole object is missing, and a future preload that drops a
     * method should degrade rather than throw inside an event handler.
     */
    ledger?: { closeCapture?: () => void };
  }
}

export default function CaptureRoute() {
  const chrome = useCareerChrome();
  const [open, setOpen] = useState(true);

  const close = useCallback(() => {
    // Local first. The dialog goes away immediately whether or not a shell is
    // listening, and unmounting it is also what resets its draft — the next
    // summoning should be an empty box, not last night's half-typed sentence.
    setOpen(false);
    window.ledger?.closeCapture?.();
  }, []);

  // The shell hides this window instead of destroying it, so "shown again" arrives
  // as a visibility change or a focus, never as a fresh page load. Both are listened
  // for because the two are not reliably the same event: a window restored while the
  // app is in the background becomes visible without taking focus, and clicking back
  // into a browser tab takes focus without ever having gone invisible.
  useEffect(() => {
    const reopen = () => {
      if (document.visibilityState === 'visible') setOpen(true);
    };
    window.addEventListener('focus', reopen);
    document.addEventListener('visibilitychange', reopen);
    return () => {
      window.removeEventListener('focus', reopen);
      document.removeEventListener('visibilitychange', reopen);
    };
  }, []);

  // Same branch every other admin screen makes, from the same value. The gate is a
  // courtesy — `adminOnly()` runs inside the quick-add API route regardless of what
  // is rendered here — so it stays exactly as cheap as it is everywhere else.
  if (!chrome?.editable) return <CodeGate />;

  return <QuickAdd open={open} onClose={close} />;
}
