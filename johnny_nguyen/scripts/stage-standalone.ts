/**
 * Copy the two directories `next build --output standalone` leaves behind.
 *
 * **Why this script has to exist.** Next's standalone output is a self-contained
 * server *for the parts it traced*: route code and the node_modules those routes
 * actually import. It deliberately does not copy `.next/static` or `public`, on the
 * documented assumption that a CDN serves them. A desktop app has no CDN. The
 * standalone server resolves both paths relative to its own directory, so without
 * this copy the app boots, answers the health check, and renders a page with no CSS,
 * no JS chunks and no images — which looks like a styling bug and is actually a
 * packaging bug. `desktop/server.ts` sets `cwd` to the standalone directory for the
 * same reason.
 *
 * **Why a script instead of `cp -R` in the npm script.** `electron-builder` runs on
 * whatever machine builds, and `package.json` already carries `win` and `linux` icon
 * config. `cp -R` is not a command on Windows. `fs.cpSync` is.
 *
 * It is idempotent — `force: true` overwrites — so re-running after an incremental
 * `next build` refreshes the copy rather than merging two generations of hashed
 * chunks.
 */

import { cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const standalone = join(root, '.next/standalone');

/**
 * Fail loudly rather than stage a half-app. Every one of these is a build that did
 * not run or ran without `output: 'standalone'`, and the failure a person would
 * otherwise meet is a blank window several minutes later, after electron-builder has
 * finished and the app has been installed.
 */
function require_(path: string, hint: string): void {
  if (existsSync(path)) return;
  console.error(`stage-standalone: missing ${path}\n  ${hint}`);
  process.exit(1);
}

require_(standalone, "run `npm run build` first, with `output: 'standalone'` in next.config.ts");
require_(join(root, '.next/static'), 'the build produced no static assets — did it fail?');

// `public` is in the repo, so its absence means the copy would silently skip the
// favicon and project images. Cheap to assert, confusing to debug.
require_(join(root, 'public'), 'the public/ directory is missing from the checkout');

cpSync(join(root, '.next/static'), join(standalone, '.next/static'), {
  recursive: true,
  force: true,
});
cpSync(join(root, 'public'), join(standalone, 'public'), { recursive: true, force: true });

console.log('stage-standalone: ok');
