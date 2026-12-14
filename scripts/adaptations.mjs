// Site-side changes applied to each scrnsvr piece as it is synced, so the
// pieces hold up on desktop and landscape canvases. Re-applied on every sync;
// the scrnsvr originals are never edited.
//
// Rule for anything added here: a portrait phone must render exactly as it
// does in scrnsvr. Scale fixes swap `width` for `min(width, height)`, which is
// the same number in portrait. Anything else is gated on SITE_DESKTOP, which
// site-adaptive.js sets to false on phones.

const SHIM_TAG = '<script src="site-adaptive.js"></script>';
const fit = 'Math.min(width, height)';

// file -> [text to find, replacement, times it must occur]
const edits = {
  // Compositions scaled to fit the width; in landscape they overflowed the height.
  Beziorb: [['scale(width / REF);', `scale(${fit} / REF);`, 1]],
  Hearth: [['scale(width / REF);', `scale(${fit} / REF);`, 1]],
  Hypertorus: [['const s = (width / REF) * SIZE_BUMP;', `const s = (${fit} / REF) * SIZE_BUMP;`, 1]],
  Tesseractal: [['const s = width / 430;', `const s = ${fit} / 430;`, 1]],
  Hive: [['width * 0.4', `${fit} * 0.4`, 2]],
  // Locked to a 9:19.5 column, which pillarboxes in any wider window: desktop,
  // a phone browser with its toolbars showing, the square preview card. Fill
  // the window instead; the shader frames by height, so a wider canvas shows
  // more of the scene to each side. (Requested for phones too.)
  Gyroid: [['w = h * REF_ASPECT;', 'w = windowWidth;', 1]],
  // Laid out in fixed pixels for a phone-width canvas, so it sat as a narrow
  // column with visible line ends. Off-phone: scale the scene to the short
  // side, run the outer rungs to the canvas edge, and map the pointer back
  // into scene coordinates so touch still lands on the rung under it.
  DNA: [
    [
      'function draw() {',
      `function siteK() { return window.SITE_DESKTOP ? Math.max(1, ${fit} / 390) : 1; }
function siteX(x) { const k = siteK(); return k === 1 ? x : width / 2 + (x - width / 2) / k; }
function siteY(y) { const k = siteK(); return k === 1 ? y : height / 2 + (y - height / 2) / k; }

function draw() {
  const SITE_K = siteK();
  if (SITE_K !== 1) scale(SITE_K);
  const SITE_EXT = window.SITE_DESKTOP ? Math.max(baseSpacing, width / (2 * SITE_K) - baseSpacing + 50) : baseSpacing;`,
      1,
    ],
    ['else strokeWeight(1);', 'else strokeWeight(SITE_K);', 1], // lines thicken with the scene
    ['P[0][0] - baseSpacing', 'P[0][0] - SITE_EXT', 1],
    ['P[2][0] + baseSpacing', 'P[2][0] + SITE_EXT', 1],
    ['x: e.clientX, y: e.clientY, t0', 'x: siteX(e.clientX), y: siteY(e.clientY), t0', 1],
    ['f.x = e.clientX; f.y = e.clientY;', 'f.x = siteX(e.clientX); f.y = siteY(e.clientY);', 1],
  ],
};

export function adapt(file, html) {
  const warnings = [];
  let out = html;

  if (/<head[^>]*>/i.test(out)) out = out.replace(/<head[^>]*>/i, (m) => `${m}\n${SHIM_TAG}`);
  else warnings.push(`${file}: no <head>, site-adaptive.js not added`);

  for (const [find, replace, times] of edits[file] ?? []) {
    const found = out.split(find).length - 1;
    if (found !== times) {
      warnings.push(`${file}: expected ${times}x "${find}", found ${found}. Adaptation skipped; the piece changed in scrnsvr.`);
      continue;
    }
    out = out.split(find).join(replace);
  }
  return { html: out, warnings };
}
