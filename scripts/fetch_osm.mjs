// Download OSM mainline railway geometry for China via Overpass API and cache it
// locally. Run manually with `npm run data:osm` when you want fresher data; the
// build pipeline (build_data.mjs) reads the merged output to estimate train paths.
//
//   node scripts/fetch_osm.mjs            # download missing cells, then merge
//   node scripts/fetch_osm.mjs --refresh  # re-download everything
//
// Raw per-cell Overpass responses are cached in data/raw/osm_rail/; the merged,
// simplified network is written to data/raw/osm_railways.json (ODbL, © OpenStreetMap
// contributors).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = path.join(ROOT, 'data', 'raw');
const CACHE = path.join(RAW, 'osm_rail');
const OUT = path.join(RAW, 'osm_railways.json');
const REFRESH = process.argv.includes('--refresh');

// Rough bounding boxes covering mainland China (W,S,E,N). Overlaps are fine:
// ways are deduplicated by OSM way id when merging.
const CELLS = [
  ['northeast-nw', 116, 45, 120, 54],
  ['northeast-n', 119, 43, 135, 54],
  ['northeast-s', 119, 38, 131.5, 45],
  ['north-cent-w', 105, 35, 116, 45],
  ['north-cent-e', 110, 35, 123.5, 45],
  ['east-cent-w', 103, 27, 110, 35],
  ['east-cent', 110, 27, 122, 35],
  ['east-coast-nw', 115, 27, 120, 32],
  ['east-coast-ne', 120, 27, 125, 32],
  ['east-coast-sw', 115, 22, 120, 27],
  ['east-coast-se', 120, 22, 125, 27],
  ['south', 104, 18, 115, 28],
  ['southwest', 97, 21, 106, 29],
  ['xinjiang-n', 73, 36, 90, 50],
  ['qinghai-tibet', 78, 28, 95, 45],
  ['northwest', 90, 32, 105, 45],
];

const MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.osm.jp/api/interpreter',
  'https://overpass.nchc.org.tw/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const queryFor = ([, w, s, e, n]) =>
  `[out:json][timeout:900];way["railway"="rail"]["service"!~".+"](${s},${w},${n},${e});out geom;`;

async function fetchCell(cell, idx, total) {
  const name = cell[0];
  // Key cache files by the stable cell name only (not its position in CELLS),
  // so adding/reordering cells never invalidates or mislabels existing caches.
  const file = path.join(CACHE, `${name}.json`);
  if (!REFRESH && fs.existsSync(file) && fs.statSync(file).size > 1000) {
    console.log(`[${idx + 1}/${total}] ${name}: cached`);
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  }
  const body = 'data=' + encodeURIComponent(queryFor(cell));
  for (let attempt = 0; attempt < 20; attempt++) {
    const mirror = MIRRORS[attempt % MIRRORS.length];
    const t0 = Date.now();
    try {
      const r = await fetch(mirror, {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'railmap-builder/1.0' },
      });
      const text = await r.text();
      if (r.ok && text.startsWith('{')) {
        const j = JSON.parse(text);
        console.log(`[${idx + 1}/${total}] ${name}: ${j.elements?.length ?? 0} ways via ${new URL(mirror).host} (${Math.round(text.length / 1048576)}MB, ${Date.now() - t0}ms)`);
        fs.writeFileSync(file, text);
        return j;
      }
      const errMsg = /runtime error[^<]*/.exec(text)?.[0]?.slice(0, 120) || `HTTP ${r.status}`;
      console.log(`[${idx + 1}/${total}] ${name}: ${errMsg} (via ${new URL(mirror).host}), retrying (${attempt + 1}/20)`);
    } catch (e) {
      console.log(`[${idx + 1}/${total}] ${name}: ${e.message} from ${new URL(mirror).host}, retrying (${attempt + 1}/20)`);
    }
    await sleep(20000 + attempt * 10000);
  }
  throw new Error(`cell ${name} failed after all retries`);
}

// Douglas-Peucker simplification (planar approximation, fine at ~50m eps)
function rdp(pts, eps) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a < 2) continue;
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let bd = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      let d;
      if (len2 === 0) {
        d = (px - ax) ** 2 + (py - ay) ** 2;
      } else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
        d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
      }
      if (d > bd) { bd = d; bi = i; }
    }
    if (bd > eps * eps) {
      keep[bi] = 1;
      stack.push([a, bi], [bi, b]);
    }
  }
  const out = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

async function main() {
  fs.mkdirSync(CACHE, { recursive: true });
  const seen = new Set();
  const lines = [];
  let rawPts = 0, keptPts = 0;
  for (let i = 0; i < CELLS.length; i++) {
    const j = await fetchCell(CELLS[i], i, CELLS.length);
    for (const el of j.elements || []) {
      if (el.type !== 'way' || !el.geometry || seen.has(el.id)) continue;
      seen.add(el.id);
      // keep plain track geometry only (tags checked client-side here; the query
      // already excludes service-tagged station internals)
      const tags = el.tags || {};
      if (tags.railway !== 'rail') continue;
      const pts = el.geometry
        .filter((g) => g && Number.isFinite(g.lon) && Number.isFinite(g.lat))
        .map((g) => [+g.lon.toFixed(6), +g.lat.toFixed(6)]);
      if (pts.length < 2) continue;
      rawPts += pts.length;
      const simp = rdp(pts, 0.0005);
      if (simp.length < 2) continue;
      keptPts += simp.length;
      lines.push(simp);
    }
  }
  const fc = {
    type: 'FeatureCollection',
    generator: 'railmap fetch_osm.mjs',
    source: 'OpenStreetMap (ODbL) via Overpass API',
    fetchedAt: new Date().toISOString(),
    ways: lines.length,
    points: keptPts,
    features: lines.map((coords) => ({
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coords },
    })),
  };
  // NOTE: keep "coordinates" key name compatible with GeoJSON
  for (const f of fc.features) f.geometry = { type: 'LineString', coordinates: f.geometry.coords };
  fs.writeFileSync(OUT, JSON.stringify(fc));
  console.log(`osm_railways.json: ${lines.length} ways, ${rawPts} -> ${keptPts} pts, ${Math.round(fs.statSync(OUT).size / 1048576)}MB`);
}

main().catch((e) => { console.error(e); process.exit(1); });
