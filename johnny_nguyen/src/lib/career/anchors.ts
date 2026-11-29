/**
 * The one place the `#milestone-<id>` convention is written down.
 *
 * The master table links a milestone row into its goal's detail screen, and the
 * tree on that screen has to open the milestone the link meant. Those two are in
 * different halves of the app, so the string that joins them lives on its own
 * rather than being spelled out twice and drifting apart.
 */

const MILESTONE_PREFIX = 'milestone-';

/** The DOM id (and hash fragment) for a milestone row on the goal detail screen. */
export function milestoneAnchor(id: string): string {
  return `${MILESTONE_PREFIX}${id}`;
}

/**
 * The milestone id a location hash points at, or null when it points at something
 * else. Takes the hash with or without its leading `#`.
 */
export function milestoneIdFromHash(hash: string): string | null {
  const fragment = decodeURIComponent(hash.startsWith('#') ? hash.slice(1) : hash);
  return fragment.startsWith(MILESTONE_PREFIX) ? fragment.slice(MILESTONE_PREFIX.length) || null : null;
}
