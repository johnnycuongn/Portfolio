/**
 * Every career screen must ship a loading boundary.
 *
 * Not a style rule — a latency one. Each career page is `force-dynamic`, and for a
 * dynamic route Next prefetches a `<Link>` only as far as the nearest `loading.tsx`.
 * With no boundary there is nothing to prefetch and nothing to commit early, so the
 * router holds the *old* screen on screen for the whole server render — measured at
 * ~450ms above the network floor on production — with no feedback that the click
 * registered. Adding the boundary is what turns a tab switch into an instant swap.
 *
 * The other two assertions guard where the navigation is mounted, from both sides.
 * It is rendered exactly once, by `CareerChrome`, outside every route boundary —
 * that is what keeps it on screen and correctly marked through a swap. A page or a
 * `loading.tsx` that mounts its own copy draws a second nav; a chrome that drops
 * its copy leaves none at all, and an assertion for only one of those would pass
 * happily on the other. No database, no framework: run via `npm run check`.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const APP = join(process.cwd(), 'src', 'app');
const CAREER = join(APP, 'career');

/** The one place the navigation is allowed to be mounted, and the nav itself. */
const CHROME = join(CAREER, '_components', 'PanelLayout', 'CareerChrome.tsx');
const SIDENAV = join(CAREER, '_components', 'SideNav.tsx');

/** Every directory under `src/app/career` that renders a page. */
function routeDirs(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (!statSync(path).isDirectory()) continue;
    // `_components`, `_queries` and friends are not routes.
    if (entry.startsWith('_')) continue;
    found.push(...routeDirs(path));
  }
  if (readdirSync(dir).includes('page.tsx')) found.push(dir);
  return found;
}

/**
 * Every `.tsx` under `src/app/career`, components included. The screens delegate
 * most of their body to a component — the dashboard is one — so checking only
 * `page.tsx` and `loading.tsx` would miss the mount that matters most.
 */
function tsxFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) found.push(...tsxFiles(path));
    else if (entry.endsWith('.tsx')) found.push(path);
  }
  return found;
}

const routes = routeDirs(CAREER).sort();

assert.ok(
  routes.length >= 8,
  `expected at least 8 career routes (4 public + 4 admin), found ${routes.length}`,
);

for (const dir of routes) {
  const where = relative(process.cwd(), dir);

  assert.ok(
    readdirSync(dir).includes('loading.tsx'),
    `${where} renders a page but has no loading.tsx — a tab click into it will freeze ` +
      `the previous screen for the whole server render`,
  );
}

/** `TopBar` is gone, but the name is kept here so a revert of it fails loudly too. */
const MOUNTS_NAV = /<(SideNav|TopBar)\b/;

const screens = tsxFiles(CAREER).filter((file) => file !== CHROME && file !== SIDENAV);

for (const file of screens) {
  const where = relative(process.cwd(), file);

  assert.ok(
    !MOUNTS_NAV.test(readFileSync(file, 'utf8')),
    `${where} mounts the navigation itself — CareerChrome already renders it once, ` +
      `outside every route boundary, so this draws a second nav below the first. The ` +
      `screens each carried their own bar before the sidebar landed; adding one back ` +
      `is duplicating the chrome, not filling a gap`,
  );
}

assert.match(
  readFileSync(CHROME, 'utf8'),
  /<SideNav\b/,
  `${relative(process.cwd(), CHROME)} does not render <SideNav /> — it is the only ` +
    `mount left now that the screens have none, so dropping it leaves the app with no ` +
    `navigation at all, which the assertion above is happy to let through`,
);

console.log(
  `check-nav: ${routes.length} career routes all have a loading boundary, ` +
    `${screens.length} career files leave the nav to CareerChrome`,
);
