// Generates the Turbo Pilot icons from a few geometric parameters.
//   node scripts/generate-icon.mjs            -> media/icon.svg (marketplace) + media/turbo.svg (activity bar)
//   node scripts/generate-icon.mjs --preview  -> also writes an HTML sheet comparing play-arrow offsets
//
// Ring: solid arc from 12 o'clock clockwise to 6 o'clock, three segments from 6 to 9,
// and a 90° opening from 9 to 12. Center: a rounded play triangle, optically centered.
import fs from 'node:fs';

const C = 64; // icon center (128 × 128 canvas)

const defaults = {
  radius: 40, // ring center-line radius
  width: 11, // ring stroke width
  gap: 8, // gap between ring pieces, in degrees
  segments: 3, // pieces between 6 and 9 o'clock
  // Play triangle (before the rounding stroke is added)
  triW: 28,
  triH: 32,
  rounding: 6,
  // Horizontal offset of the triangle's bounding-box center from the ring center.
  // 0 = box-centered (looks left-heavy); +triW/6 ≈ centroid-centered (looks right-heavy).
  dx: 2.5,
};

const rad = (deg) => (deg * Math.PI) / 180;
const pt = (deg, r) => [C + r * Math.cos(rad(deg)), C + r * Math.sin(rad(deg))].map((n) => +n.toFixed(2));

/** Arc path along the ring center line from angle a to b (degrees, 0 = 3 o'clock, clockwise). */
function arc(a, b, r) {
  const [x1, y1] = pt(a, r);
  const [x2, y2] = pt(b, r);
  const large = b - a > 180 ? 1 : 0;
  return `M${x1} ${y1}A${r} ${r} 0 ${large} 1 ${x2} ${y2}`;
}

export function ringPaths(o = defaults) {
  const { radius: r, gap: g, segments: n } = o;
  // 12 o'clock = -90°, 6 = 90°, 9 = 180°. The opening is exactly 180°..270°.
  const paths = [arc(-90, 90 - g / 2, r)];
  const start = 90 + g / 2;
  const seg = (180 - start - (n - 1) * g) / n;
  for (let i = 0; i < n; i++) {
    const a = start + i * (seg + g);
    paths.push(arc(a, a + seg, r));
  }
  return paths;
}

export function triangle(o = defaults) {
  const left = C + o.dx - o.triW / 2;
  return `M${left} ${C - o.triH / 2}L${left + o.triW} ${C}L${left} ${C + o.triH / 2}Z`;
}

export function iconSvg(o = defaults) {
  const ring = ringPaths(o)
    .map((d) => `<path d="${d}" fill="none" stroke="url(#ring)" stroke-width="${o.width}"/>`)
    .join('\n    ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#131a35"/>
      <stop offset="1" stop-color="#070a17"/>
    </linearGradient>
    <linearGradient id="ring" x1="104" y1="24" x2="24" y2="104" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#22d3ee"/>
      <stop offset="0.5" stop-color="#6366f1"/>
      <stop offset="1" stop-color="#ec4899"/>
    </linearGradient>
  </defs>
  <rect width="128" height="128" rx="28" fill="url(#bg)"/>
  <g>
    ${ring}
  </g>
  <path d="${triangle(o)}" fill="#fff" stroke="#fff" stroke-width="${o.rounding}" stroke-linejoin="round"/>
</svg>
`;
}

/**
 * Monochrome activity-bar icon. Matches codicon proportions: the ring spans ~`size` of the
 * 24px box (codicons use ~20px) with a ~`strokePx` line, so it doesn't look heavier than its neighbours.
 */
export function activityBarSvg(base = defaults, { size = 20, strokePx = 1.6 } = {}) {
  const outerDiameter = 2 * (base.radius + base.width / 2);
  const view = (outerDiameter * 24) / size;
  const o = { ...base, width: (strokePx * view) / 24, gap: base.gap + 2, triW: 24, triH: 28, rounding: 5, dx: (2.5 * 24) / 28 };
  const ring = ringPaths(o)
    .map((d) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="${o.width.toFixed(2)}"/>`)
    .join('');
  const min = +(C - view / 2).toFixed(2);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="${min} ${min} ${view.toFixed(2)} ${view.toFixed(2)}">${ring}<path d="${triangle(o)}" fill="currentColor" stroke="currentColor" stroke-width="${o.rounding}" stroke-linejoin="round"/></svg>
`;
}

const isMain = import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1].endsWith('generate-icon.mjs');
if (isMain) {
  fs.writeFileSync('media/icon.svg', iconSvg());
  fs.writeFileSync('media/turbo.svg', activityBarSvg());
  if (process.argv.includes('--preview')) {
    const variants = [
      { label: 'dx = 0 (box-centered)', dx: 0 },
      { label: `dx = ${defaults.dx} (chosen)`, dx: defaults.dx },
      { label: 'dx = 4.7 (centroid-centered)', dx: defaults.triW / 6 },
    ];
    const cell = (v) => {
      const svg = iconSvg({ ...defaults, dx: v.dx }).replace(/id="(bg|ring)"/g, `id="$1${v.dx}"`).replace(/url\(#(bg|ring)\)/g, `url(#$1${v.dx})`);
      const b64 = Buffer.from(svg).toString('base64');
      const img = (size) => `<img width="${size}" height="${size}" src="data:image/svg+xml;base64,${b64}">`;
      return `<figure>${img(128)} ${img(48)} ${img(24)}<figcaption>${v.label}</figcaption></figure>`;
    };
    fs.writeFileSync(
      'media/icon-preview.html',
      `<html><body style="margin:0;padding:16px;display:flex;gap:28px;background:#1e1e1e;color:#ccc;font:13px system-ui">${variants.map(cell).join('')}</body></html>`,
    );
  }
}
