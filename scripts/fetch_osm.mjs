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

const queryFor = ([, w, s, e, n], kind) =>
  kind === 'crossover'
    ? `[out:json][timeout:900];way["railway"="rail"]["service"="crossover"](${s},${w},${n},${e});out geom;`
    : `[out:json][timeout:900];way["railway"="rail"]["service"!~".+"](${s},${w},${n},${e});out geom;`;

async function fetchCell(cell, idx, total, kind) {
  const name = cell[0];
  // Key cache files by the stable cell name only (not its position in CELLS),
  // so adding/reordering cells never invalidates or mislabels existing caches.
  // Crossovers (short links between the tracks of a double-track line) are cached
  // separately so the large mainline caches stay reusable.
  const file = path.join(CACHE, kind === 'crossover' ? `${name}.crossover.json` : `${name}.json`);
  const label = kind === 'crossover' ? `${name} crossovers` : name;
  if (!REFRESH && fs.existsSync(file) && fs.statSync(file).size > 1000) {
    console.log(`[${idx + 1}/${total}] ${label}: cached`);
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  }
  const body = 'data=' + encodeURIComponent(queryFor(cell, kind));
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
        console.log(`[${idx + 1}/${total}] ${label}: ${j.elements?.length ?? 0} ways via ${new URL(mirror).host} (${Math.round(text.length / 1048576)}MB, ${Date.now() - t0}ms)`);
        fs.writeFileSync(file, text);
        return j;
      }
      const errMsg = /runtime error[^<]*/.exec(text)?.[0]?.slice(0, 120) || `HTTP ${r.status}`;
      console.log(`[${idx + 1}/${total}] ${label}: ${errMsg} (via ${new URL(mirror).host}), retrying (${attempt + 1}/20)`);
    } catch (e) {
      console.log(`[${idx + 1}/${total}] ${label}: ${e.message} from ${new URL(mirror).host}, retrying (${attempt + 1}/20)`);
    }
    await sleep(20000 + attempt * 10000);
  }
  throw new Error(`cell ${name} (${kind}) failed after all retries`);
}

// Douglas-Peucker simplification (planar approximation, fine at ~50m eps).
// Vertices flagged in `keep` (junction nodes shared with other ways, e.g. where
// a crossover or another line branches off) are always preserved: the graph
// builder splits edges at shared vertices, so dropping a collinear junction
// vertex would silently disconnect the branching way.
function rdp(pts, eps, keep) {
  if (pts.length < 3) return pts;
  // Split the way at every kept vertex so RDP simplifies each piece
  // independently without dropping the kept junctions themselves.
  const cuts = [0];
  if (keep) for (let i = 1; i < pts.length - 1; i++) if (keep[i]) cuts.push(i);
  cuts.push(pts.length - 1);
  if (cuts.length === 2) return rdpRaw(pts, eps);
  const out = [];
  for (let c = 0; c < cuts.length - 1; c++) {
    const piece = rdpRaw(pts.slice(cuts[c], cuts[c + 1] + 1), eps);
    for (let j = out.length ? 1 : 0; j < piece.length; j++) out.push(piece[j]);
  }
  return out;
}

function rdpRaw(pts, eps) {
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
  const ways = [];
  for (let i = 0; i < CELLS.length; i++) {
    for (const kind of ['mainline', 'crossover']) {
      const j = await fetchCell(CELLS[i], i, CELLS.length, kind);
      for (const el of j.elements || []) {
        if (el.type !== 'way' || !el.geometry || seen.has(el.id)) continue;
        seen.add(el.id);
        // Keep plain running track (mainline + crossovers that join the tracks of
        // a double-track line); station yards, sidings and spurs stay excluded.
        const tags = el.tags || {};
        if (tags.railway !== 'rail') continue;
        if (tags.service !== undefined && tags.service !== 'crossover') continue;
        ways.push(el);
      }
    }
  }
  // Junction nodes = OSM nodes used by more than one kept way. These vertices
  // must survive simplification so the graph builder can split/join ways there.
  const nodeUse = new Map();
  for (const el of ways) {
    if (!Array.isArray(el.nodes) || el.nodes.length !== el.geometry.length) continue;
    for (const nid of new Set(el.nodes)) nodeUse.set(nid, (nodeUse.get(nid) || 0) + 1);
  }
  let rawPts = 0, keptPts = 0;
  const lines = [];
  for (const el of ways) {
    const geom = el.geometry;
    const aligned = Array.isArray(el.nodes) && el.nodes.length === geom.length;
    const pts = [];
    const keep = [];
    for (let i = 0; i < geom.length; i++) {
      const g = geom[i];
      if (!g || !Number.isFinite(g.lon) || !Number.isFinite(g.lat)) {
        pts.push(null);
        keep.push(false);
        continue;
      }
      pts.push([+g.lon.toFixed(6), +g.lat.toFixed(6)]);
      keep.push(aligned && (nodeUse.get(el.nodes[i]) || 0) > 1);
    }
    // Drop invalid points while keeping the keep flags aligned.
    const cleanPts = [];
    const cleanKeep = [];
    for (let i = 0; i < pts.length; i++) {
      if (!pts[i]) continue;
      cleanPts.push(pts[i]);
      cleanKeep.push(keep[i]);
    }
    if (cleanPts.length < 2) continue;
    rawPts += cleanPts.length;
    const simp = rdp(cleanPts, 0.0005, cleanKeep);
    if (simp.length < 2) continue;
    keptPts += simp.length;
    lines.push(simp);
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
      geometry: { type: 'LineString', coordinates: coords },
    })),
  };
  fs.writeFileSync(OUT, JSON.stringify(fc));
  console.log(`osm_railways.json: ${lines.length} ways, ${rawPts} -> ${keptPts} pts, ${Math.round(fs.statSync(OUT).size / 1048576)}MB`);
}

main().catch((e) => { console.error(e); process.exit(1); });
