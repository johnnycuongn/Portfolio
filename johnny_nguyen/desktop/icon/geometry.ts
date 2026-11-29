/**
 * The Career Dashboard mark, as data.
 *
 * A monoline staircase rising left to right, ending in a filled node: three risers,
 * two treads, one dot at the summit. Progress with a milestone on top — the goal
 * tree the app is actually built around, reduced to the fewest strokes that still
 * say it.
 *
 * Why this file is geometry and not an `.svg`. The mark has to exist as a macOS
 * `.icns` (ten rasters), a menu-bar template image (two more), a favicon and an SVG.
 * Rasterising an SVG needs a converter this machine does not have — there is no
 * `rsvg-convert`, and `sips` will not read SVG. So `scripts/build-icons.ts` draws the
 * pixels itself, from these numbers, and writes the `.svg` from them too. One source
 * of truth, thirteen outputs, no dependency.
 *
 * Nothing imports this at runtime. It is build-time only, which is why it sits in
 * `desktop/icon/` rather than `desktop/` — `desktop/tsconfig.json` includes `*.ts`
 * at the top level only, so this is never compiled into the main process bundle.
 *
 * ## The grid
 *
 * Everything is expressed on a 32×32 unit grid, y pointing down (SVG's convention).
 * The grid is a proportion system, not a pixel size: the renderer measures the
 * shape's true bounding box — stroke and node radius included — and fits *that* to
 * the target, so these numbers never need to know what they are being drawn into.
 *
 * ## Why these proportions
 *
 * Risers are 6.5 and treads 9, equal throughout, because an uneven staircase reads
 * as a mistake rather than a rhythm. Two treads rather than three: at 16px in the
 * menu bar a tread is about four pixels, and a third step would put it below three,
 * where the steps stop resolving and the mark turns into a smudge.
 */

/** A point on the 32×32 grid. */
export type Point = { x: number; y: number };

/**
 * The staircase, as a polyline walked from the bottom-left foot to the summit.
 *
 * It starts on a riser and ends on one, so the node sits directly above a vertical
 * rather than floating off the end of a horizontal — the ascent arrives at the
 * milestone instead of passing it.
 */
export const PATH: Point[] = [
  { x: 6, y: 26.5 },
  { x: 6, y: 20 },
  { x: 15, y: 20 },
  { x: 15, y: 13.5 },
  { x: 24, y: 13.5 },
  { x: 24, y: 7 },
];

/** The milestone, at the polyline's last point. */
export const NODE: Point = PATH[PATH.length - 1];

/**
 * Node radius. Comfortably larger than the stroke's half-width (1.6) so the dot reads as its own
 * object and not as a fat round cap.
 */
export const NODE_RADIUS = 3.5;

/**
 * Stroke width, round-capped and round-jointed.
 *
 * 3.2 of 32 is heavier than a line chart would want and that is deliberate: this has
 * to hold up at 16 pixels next to the system's own menu-bar glyphs, which are drawn
 * far bolder than any in-app icon. A hairline mark disappears up there.
 */
export const STROKE = 3.2;

/** The grid's extent. Not a pixel size — see the module comment. */
export const GRID = 32;

/**
 * The mark's true bounding box on the grid, stroke and node included.
 *
 * Computed rather than written down, so moving a point in `PATH` cannot silently
 * leave the mark off-centre in every one of the thirteen outputs.
 */
export function bounds(): { minX: number; minY: number; maxX: number; maxY: number } {
  const half = STROKE / 2;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const p of PATH) {
    // Every vertex is round-capped or round-jointed, so each one contributes a disc
    // of the stroke's half-width; the node contributes a larger one.
    const r = p === NODE ? Math.max(half, NODE_RADIUS) : half;
    minX = Math.min(minX, p.x - r);
    minY = Math.min(minY, p.y - r);
    maxX = Math.max(maxX, p.x + r);
    maxY = Math.max(maxY, p.y + r);
  }

  return { minX, minY, maxX, maxY };
}
