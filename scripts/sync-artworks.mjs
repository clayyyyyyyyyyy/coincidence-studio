// Pulls the current scrnsvr artworks into the site.
//
//   npm run sync-artworks
//
// Reads the app's `artworks` table (active rows, in app order), downloads each
// piece's HTML into public/work/generative-interactive/, applies the site's
// desktop adaptations (scripts/adaptations.mjs), saves each piece's still
// (thumbs/, used by the home carousel's cards), and rewrites
// src/data/sketches.json, which every gallery page reads.
//
// Pieces marked "source": "local" in sketches.json are not in scrnsvr; they are
// kept as they are and listed after the scrnsvr pieces.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';
import { adapt } from './adaptations.mjs';

// The scrnsvr app's Supabase project. The anon key is public by design:
// row-level security limits it to reading active artworks.
const SUPABASE_URL = 'https://obpnkyunkleugwrlwjqh.supabase.co';
const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9icG5reXVua2xldWd3cmx3anFoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTg3NzU5NzAsImV4cCI6MjA3NDM1MTk3MH0.icMnKQrljtNYTQDEjR0OKivmf_miWi-VGbiKg0OybKM';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const htmlDir = path.join(root, 'public/work/generative-interactive');
const thumbDir = path.join(htmlDir, 'thumbs');
const dataFile = path.join(root, 'src/data/sketches.json');
const THUMB_WIDTH = 900; // the catalogue's stills are full phone screenshots; this is plenty for a card

// "Hidden Message" -> slug "hidden-message", file "HiddenMessage"
const words = (title) => title.trim().split(/[^A-Za-z0-9]+/).filter(Boolean);
const toSlug = (title) => words(title).join('-').toLowerCase();
const toFile = (title) => words(title).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
// The catalogue has "mobius" in lowercase; titles on the site start with a capital.
const toTitle = (title) => title.trim().replace(/^./, (c) => c.toUpperCase());

async function get(url, init) {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res;
}

const query = new URLSearchParams({
  select: 'title,html_url,thumb_url,order_index,haptic_audio_profile',
  is_active: 'eq.true',
  order: 'order_index.asc,title.asc',
});
const rows = await (
  await get(`${SUPABASE_URL}/rest/v1/artworks?${query}`, { headers: { apikey: SUPABASE_ANON_KEY } })
).json();
if (!Array.isArray(rows) || rows.length === 0) throw new Error('No active artworks returned; nothing changed.');

// Download everything before writing anything, so a failure leaves the site untouched.
const pieces = [];
const warnings = [];
for (const row of rows) {
  const html = await (await get(row.html_url)).text();
  if (!/<html[\s>]/i.test(html)) throw new Error(`${row.title}: response is not an HTML document`);
  const file = toFile(row.title);
  const adapted = adapt(file, html);
  warnings.push(...adapted.warnings);
  let thumb = null;
  if (row.thumb_url) {
    const original = Buffer.from(await (await get(row.thumb_url)).arrayBuffer());
    thumb = await sharp(original).resize({ width: THUMB_WIDTH, withoutEnlargement: true }).jpeg({ quality: 78, mozjpeg: true }).toBuffer();
  } else {
    warnings.push(`${file}: no still in the catalogue; its carousel card will be blank until the piece loads`);
  }
  pieces.push({ slug: toSlug(row.title), file, title: toTitle(row.title), source: 'scrnsvr', html: adapted.html, thumb, sound: row.haptic_audio_profile?.audio ?? null });
}

let previous = [];
try {
  previous = JSON.parse(await readFile(dataFile, 'utf8'));
} catch {}
const taken = new Set(pieces.map((p) => p.slug));
const local = previous.filter((p) => p.source === 'local' && !taken.has(p.slug));

await mkdir(htmlDir, { recursive: true });
await mkdir(path.dirname(dataFile), { recursive: true });
await mkdir(thumbDir, { recursive: true });
for (const p of pieces) {
  await writeFile(path.join(htmlDir, `${p.file}.html`), p.html);
  if (p.thumb) await writeFile(path.join(thumbDir, `${p.file}.jpg`), p.thumb);
}

// The app's sound design for each piece, played on the site by site-sound.js.
const sounds = Object.fromEntries(pieces.filter((p) => p.sound).map((p) => [p.file, p.sound]));
await writeFile(path.join(htmlDir, 'sound-profiles.json'), JSON.stringify(sounds) + '\n');

const list = [...pieces.map(({ html, thumb, sound, ...rest }) => rest), ...local];
await writeFile(dataFile, JSON.stringify(list, null, 2) + '\n');

const before = new Set(previous.map((p) => p.slug));
const after = new Set(list.map((p) => p.slug));
const added = list.filter((p) => !before.has(p.slug)).map((p) => p.title);
for (const w of warnings) console.warn(`Warning: ${w}`);
const dropped = previous.filter((p) => !after.has(p.slug));
console.log(`${pieces.length} scrnsvr pieces synced, ${local.length} local kept.`);
if (added.length) console.log(`New: ${added.join(', ')}`);
for (const p of dropped) {
  console.log(`No longer active in scrnsvr: ${p.title} (${p.file}.html left in place, removed from the list)`);
}
