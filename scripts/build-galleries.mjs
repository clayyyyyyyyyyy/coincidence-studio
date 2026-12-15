// Prepares the work galleries on the home page.
//
//   npm run galleries
//
// For each category below it reads public/work/<slug>/, writes a web-sized
// copy of every image to public/work/web/<slug>/ (the originals are up to
// 18 MB and are left untouched), and rewrites src/data/galleries.json, which
// the home page reads. Run it again after adding or removing media.
//
// To add a category, add a line here. `cover` is the file shown on the tile
// and first in the gallery; everything else follows in alphabetical order.

import { readdir, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';
import { execFileSync } from 'node:child_process';

// A video's pixel size, so the page can hold its shape before it loads.
// Needs ffprobe (part of ffmpeg); without it the size is left out.
function videoSize(file) {
  try {
    const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file], { encoding: 'utf8' });
    const [width, height] = out.trim().split(',').map(Number);
    if (width && height) return { width, height };
  } catch {}
  console.warn(`Warning: could not read the size of ${path.basename(file)} (is ffprobe installed?)`);
  return {};
}

const categories = [
  { slug: 'synthetic-video', label: 'Synthetic Video', cover: 'ClayDevlin_SubwayDaydream_1x1_web.mp4' },
  { slug: 'painting', label: 'Painting', cover: 'Devlin_Clay_1.jpeg' },
  { slug: 'mixed-media', label: 'Mixed Media', cover: 'IMG_8051.jpg' },
  { slug: 'film-photography', label: 'Film Photography', cover: 'bound.jpg' },
  { slug: 'client-work', label: 'Client Work', cover: 'steps-instrumental_web.mp4' },
];

const MAX_SIDE = 2000; // longest side of the web copy, in pixels
const IMAGE = /\.(jpe?g|png|webp)$/i;
const VIDEO = /\.(mp4|mov|webm)$/i;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workDir = path.join(root, 'public/work');
const webDir = path.join(workDir, 'web');
const url = (...parts) => '/' + parts.map((p) => p.split('/').map(encodeURIComponent).join('/')).join('/');

await rm(webDir, { recursive: true, force: true });

const galleries = [];
for (const { slug, label, cover } of categories) {
  const files = (await readdir(path.join(workDir, slug)))
    .filter((f) => IMAGE.test(f) || VIDEO.test(f))
    .sort((a, b) => (a === cover ? -1 : b === cover ? 1 : a.localeCompare(b, 'en', { sensitivity: 'base' })));
  if (!files.includes(cover)) console.warn(`Warning: ${slug}: cover "${cover}" not found; using ${files[0]}`);

  const items = [];
  await mkdir(path.join(webDir, slug), { recursive: true });
  for (const file of files) {
    if (VIDEO.test(file)) {
      items.push({ type: 'video', src: url('work', slug, file), ...videoSize(path.join(workDir, slug, file)) });
      continue;
    }
    const name = file.replace(/\.[^.]+$/, '') + '.jpg';
    const info = await sharp(path.join(workDir, slug, file))
      .rotate() // honour the camera's orientation
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 82, mozjpeg: true })
      .toFile(path.join(webDir, slug, name));
    items.push({ type: 'image', src: url('work', 'web', slug, name), width: info.width, height: info.height });
  }
  galleries.push({ slug, label, items });
  console.log(`${label}: ${items.length} items`);
}

await writeFile(path.join(root, 'src/data/galleries.json'), JSON.stringify(galleries, null, 2) + '\n');
