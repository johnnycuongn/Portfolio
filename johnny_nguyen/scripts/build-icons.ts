/**
 * Draw the Career Dashboard mark into every raster the app needs, from the geometry
 * in `desktop/icon/geometry.ts`. Run via `npm run desktop:icons`.
 *
 * ## Why this draws pixels instead of converting an SVG
 *
 * The usual route — author an `.svg`, shell out to a converter — is not available.
 * This machine has no `rsvg-convert`, `sips` refuses SVG input, and adding a
 * rasteriser to `devDependencies` (`sharp`, `svg2img`, a headless Chrome) to render
 * one thirteen-output icon is a large dependency for a small job.
 *
 * It turns out not to be needed. The mark is nothing but round-capped line segments,
 * a disc and a rounded rectangle, and all three have exact signed-distance
 * functions. Evaluating an SDF per pixel gives analytic antialiasing that is better
 * than a supersampled scan conversion, in about a page of arithmetic, with `zlib`
 * from the standard library as the only thing required to get a PNG out the far end.
 *
 * ## How the antialiasing works
 *
 * For every output pixel, the shape's signed distance to that pixel's centre is
 * measured in pixel units: negative inside, zero on the edge, positive outside.
 * Coverage is then `clamp(0.5 - d, 0, 1)` — a pixel a half-pixel inside the edge is
 * fully covered, one a half-pixel outside is empty, and the boundary ramps linearly
 * between. That is the exact coverage for a straight edge through a square pixel and
 * a very close approximation for a curved one, which is why no supersampling is
 * needed.
 *
 * Distances are evaluated in *grid* space and scaled into pixels, rather than
 * transforming the geometry: a uniform scale turns a distance field into a distance
 * field, so `d_pixels = d_grid × scale` is exact and costs one multiply.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { GRID, NODE, NODE_RADIUS, PATH, STROKE, bounds } from '../desktop/icon/geometry';

/* ------------------------------------------------------------------ palette */

/** `--ink` from `src/app/career/theme.css`. The mark is the app's own ink. */
const INK: RGB = [0x1a, 0x1b, 0x1e];

/** `--surface`. The squircle the glyph sits on. */
const PAPER: RGB = [0xff, 0xff, 0xff];

type RGB = [number, number, number];

/* ------------------------------------------------------------------ measures */

/**
 * Apple's icon grid: the rounded square occupies 824 of 1024 points and its corner
 * radius is 185.4. Expressed as fractions so any output size lands on the same
 * proportions — a macOS app icon that ignores this reads as visibly the wrong size
 * beside every other icon in the Dock.
 */
const SQUIRCLE_SIDE = 824 / 1024;
const SQUIRCLE_RADIUS = 185.4 / 1024;

/** How much of the squircle's side the glyph's longest axis spans. */
const GLYPH_IN_SQUIRCLE = 0.62;

/** Menu-bar padding, as a fraction of the tray image. One pixel at 16px. */
const TRAY_PADDING = 1 / 16;

/* ----------------------------------------------------------------------- SDF */

/** Distance from `p` to the segment `a`–`b`. */
function sdSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  // `denom` is zero only for a degenerate segment, which would make this a point.
  const h = denom === 0 ? 0 : Math.min(1, Math.max(0, (pax * bax + pay * bay) / denom));
  const dx = pax - bax * h;
  const dy = pay - bay * h;
  return Math.hypot(dx, dy);
}

/**
 * The mark's signed distance at a point in grid space.
 *
 * The whole glyph is a union, and the signed distance of a union is the minimum of
 * its parts: each stroke segment is a segment distance shrunk by the half-width (a
 * capsule, which is where the round caps and joins come from for free), and the node
 * is a disc.
 */
function sdMark(x: number, y: number): number {
  let d = Math.hypot(x - NODE.x, y - NODE.y) - NODE_RADIUS;

  for (let i = 0; i < PATH.length - 1; i += 1) {
    const a = PATH[i];
    const b = PATH[i + 1];
    d = Math.min(d, sdSegment(x, y, a.x, a.y, b.x, b.y) - STROKE / 2);
  }

  return d;
}

/** Signed distance to a rounded rectangle centred on `(cx, cy)`, in pixel space. */
function sdRoundedRect(
  px: number,
  py: number,
  cx: number,
  cy: number,
  half: number,
  radius: number,
): number {
  const dx = Math.abs(px - cx) - half + radius;
  const dy = Math.abs(py - cy) - half + radius;
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return outside + inside - radius;
}

/** Coverage in [0, 1] from a signed distance measured in pixels. See the header. */
function coverage(distanceInPixels: number): number {
  return Math.min(1, Math.max(0, 0.5 - distanceInPixels));
}

/* --------------------------------------------------------------------- paint */

type Canvas = { size: number; data: Uint8Array };

function canvas(size: number): Canvas {
  return { size, data: new Uint8Array(size * size * 4) };
}

/** Source-over compositing of one colour at one coverage onto one pixel. */
function blend(c: Canvas, i: number, [r, g, b]: RGB, alpha: number): void {
  if (alpha <= 0) return;

  const o = i * 4;
  const dstA = c.data[o + 3] / 255;
  const outA = alpha + dstA * (1 - alpha);
  if (outA <= 0) return;

  // Un-premultiplied source-over. `dstA * (1 - alpha) / outA` is the weight the
  // existing pixel keeps; the rest is the incoming colour.
  const keep = (dstA * (1 - alpha)) / outA;
  const take = 1 - keep;
  c.data[o] = Math.round(c.data[o] * keep + r * take);
  c.data[o + 1] = Math.round(c.data[o + 1] * keep + g * take);
  c.data[o + 2] = Math.round(c.data[o + 2] * keep + b * take);
  c.data[o + 3] = Math.round(outA * 255);
}

/**
 * The grid→pixel transform that fits the mark's bounding box into a centred box of
 * `boxSize` pixels, and its inverse, which is what the per-pixel loop actually uses.
 */
function fit(size: number, boxSize: number) {
  const b = bounds();
  const scale = boxSize / Math.max(b.maxX - b.minX, b.maxY - b.minY);
  const gridCx = (b.minX + b.maxX) / 2;
  const gridCy = (b.minY + b.maxY) / 2;
  const cx = size / 2;
  const cy = size / 2;

  return {
    scale,
    toGridX: (px: number) => (px - cx) / scale + gridCx,
    toGridY: (py: number) => (py - cy) / scale + gridCy,
  };
}

/** The glyph alone: black on transparent, for a macOS template image. */
function renderTemplate(size: number): Canvas {
  const c = canvas(size);
  const { scale, toGridX, toGridY } = fit(size, size * (1 - 2 * TRAY_PADDING));

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const d = sdMark(toGridX(x + 0.5), toGridY(y + 0.5)) * scale;
      // Pure black, because a template image is read for its alpha alone — macOS
      // recolours it to match the menu bar, light or dark.
      blend(c, y * size + x, [0, 0, 0], coverage(d));
    }
  }

  return c;
}

/** The full icon: ink glyph on a paper squircle. */
function renderIcon(size: number): Canvas {
  const c = canvas(size);
  const side = size * SQUIRCLE_SIDE;
  const { scale, toGridX, toGridY } = fit(size, side * GLYPH_IN_SQUIRCLE);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = y * size + x;
      const px = x + 0.5;
      const py = y + 0.5;

      const plate = sdRoundedRect(px, py, size / 2, size / 2, side / 2, size * SQUIRCLE_RADIUS);
      blend(c, i, PAPER, coverage(plate));

      // The glyph is clipped to the plate so a stroke can never bleed past the
      // squircle's corner, which at 16px is a single stray dark pixel in mid-air.
      const glyph = sdMark(toGridX(px), toGridY(py)) * scale;
      blend(c, i, INK, Math.min(coverage(glyph), coverage(plate)));
    }
  }

  return c;
}

/* ----------------------------------------------------------------- PNG output */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** 8-bit RGBA, no interlacing, filter 0 on every scanline. */
function encodePng(c: Canvas): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(c.size, 0);
  ihdr.writeUInt32BE(c.size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: truecolour with alpha
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  const stride = c.size * 4;
  const raw = Buffer.alloc((stride + 1) * c.size);
  for (let y = 0; y < c.size; y += 1) {
    raw[y * (stride + 1)] = 0; // filter type: None
    Buffer.from(c.data.buffer, y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ----------------------------------------------------------------- SVG output */

/**
 * The same numbers as a vector, for anywhere a vector is wanted. Written from the
 * geometry rather than hand-authored, so it cannot drift from the rasters.
 */
function renderSvg(): string {
  const d = PATH.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${GRID} ${GRID}" width="${GRID}" height="${GRID}">
  <!-- Generated by scripts/build-icons.ts from desktop/icon/geometry.ts. Do not edit. -->
  <title>Career Dashboard</title>
  <path d="${d}" fill="none" stroke="currentColor" stroke-width="${STROKE}" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="${NODE.x}" cy="${NODE.y}" r="${NODE_RADIUS}" fill="currentColor"/>
</svg>
`;
}

/* ---------------------------------------------------------------------- build */

const root = path.resolve(__dirname, '..');
const iconDir = path.join(root, 'desktop', 'icon');

function write(file: string, contents: Buffer | string): void {
  fs.writeFileSync(file, contents);
  console.log(`  ${path.relative(root, file)}`);
}

function main(): void {
  fs.mkdirSync(iconDir, { recursive: true });

  console.log('mark');
  write(path.join(iconDir, 'icon.svg'), renderSvg());

  // The menu bar. `Template` in the filename is not decoration: Electron and AppKit
  // key off that exact suffix to treat the image as a mask and recolour it, and
  // `@2x` is how the Retina variant is found. Rename either and the tray silently
  // renders a black blob that is invisible on a dark menu bar.
  console.log('tray');
  write(path.join(iconDir, 'trayTemplate.png'), encodePng(renderTemplate(16)));
  write(path.join(iconDir, 'trayTemplate@2x.png'), encodePng(renderTemplate(32)));

  // Windows, Linux, and the `BrowserWindow` icon.
  console.log('app');
  write(path.join(iconDir, 'icon.png'), encodePng(renderIcon(1024)));

  // The favicon for /career, picked up by Next's file-based metadata convention.
  write(path.join(root, 'src', 'app', 'career', 'icon.png'), encodePng(renderIcon(512)));

  // macOS wants every size baked into one `.icns`. Rendering each size from the
  // geometry rather than downscaling one big raster keeps the small ones sharp:
  // a 16px icon resampled from 1024 is mush, the same 16px icon drawn at 16px is not.
  console.log('icns');
  const iconset = path.join(iconDir, 'icon.iconset');
  fs.rmSync(iconset, { recursive: true, force: true });
  fs.mkdirSync(iconset);

  for (const base of [16, 32, 128, 256, 512]) {
    write(path.join(iconset, `icon_${base}x${base}.png`), encodePng(renderIcon(base)));
    write(path.join(iconset, `icon_${base}x${base}@2x.png`), encodePng(renderIcon(base * 2)));
  }

  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(iconDir, 'icon.icns')]);
  fs.rmSync(iconset, { recursive: true, force: true });
  console.log(`  ${path.relative(root, path.join(iconDir, 'icon.icns'))}`);
}

main();
