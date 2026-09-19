/**
 * Shown while this route's boundary resolves.
 *
 * The file existing at all is the point, and `scripts/check-nav.ts` enforces it:
 * every career route needs a `loading.tsx`, because without one the router keeps the
 * previous screen on screen for the whole server render and the click looks ignored.
 *
 * What it must *not* do is borrow `ScreenSkeleton`, which every other career route
 * uses. That component draws a page — a heading block, prose-width rows, page
 * padding — and this route is not a page. It is loaded into a 560×150 frameless
 * always-on-top panel summoned with ⌥Space, where a page skeleton would render as a
 * half-visible title bar with its rows cut off below the bottom edge, and would land
 * on a bare `bg-ground` rectangle instead of the dark scrim the dialog itself paints.
 * The panel would flash as something that is not what arrives.
 *
 * So this traces the one thing that *is* about to appear: `QuickAdd`'s scrim and the
 * sheet anchored to the bottom edge, with a block where the text box goes. Same
 * geometry, same colours, nothing claimed beyond "the box, shortly". Below `sm` the
 * dialog anchors to the bottom and squares off its lower corners; at 560px wide that
 * is always the branch taken, so it is the only one drawn here.
 *
 * `motion-safe:` gates the pulse, matching `ScreenSkeleton` — a viewer who asked for
 * reduced motion gets the same shapes holding still.
 */

export default function Loading() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading"
      /* The scrim is a literal rgba rather than a token for the same reason it is one
         in `QuickAdd`: `ink` inverts between the six themes and would put a white
         veil over the dark ones. A dark wash is the one value that means the same
         thing in all of them. */
      className="fixed inset-0 z-50 flex items-end justify-center bg-[rgba(10,11,14,0.45)] backdrop-blur-[2px]"
    >
      <div className="w-full rounded-t-2xl border border-rule bg-surface px-4 pb-4 pt-4 motion-safe:animate-pulse">
        {/* The capture line. 44px because that is the height the real control is
            below `sm` — a touch target, and here simply the shape that arrives. */}
        <div className="h-11 w-full rounded-md bg-surface-2" />

        {/* The button row that sits under it, right-aligned as it is in the dialog. */}
        <div className="mt-3 flex justify-end gap-2">
          <div className="h-9 w-20 rounded-md bg-surface-2" />
          <div className="h-9 w-24 rounded-md bg-surface-2" />
        </div>
      </div>
    </div>
  );
}
