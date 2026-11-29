/**
 * Shown while this screen's data is in flight.
 *
 * The file existing at all is the point. Every career page is `force-dynamic`, and
 * Next prefetches a `<Link>` into a dynamic route only as far as its nearest
 * `loading.tsx` — with no boundary there is nothing to prefetch and nothing to show
 * early, so the router keeps the *previous* screen on screen for the whole server
 * render and the click looks ignored. With one, the swap happens immediately and
 * the data streams in behind it.
 *
 * The nav is deliberately absent. It is rendered once by `CareerChrome`, outside
 * every route's boundary, so it is already on screen and already marking the tab
 * you just clicked; mounting one here would draw a second.
 */

import ScreenSkeleton from '@/app/career/_components/ScreenSkeleton';

export default function Loading() {
  return <ScreenSkeleton />;
}
