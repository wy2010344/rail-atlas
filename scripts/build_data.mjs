#!/usr/bin/env node
/**
 * Build web-ready GeoJSON/JSON for the rail map from the open China Railway GTFS feed.
 * (TypeScript/JavaScript port of the former scripts/build_data.py — the pipeline is
 *  now Node/JS only; see package.json `npm run data` / `npm run update`.)
 *
 * Inputs (data/raw/ + scripts/station_coords.json):
 *   output_gtfs.zip   https://github.com/wensimehrp/chinese-railway-gtfs (CC BY 4.0)
 *   lines.json        railway line catalog from the same release
 *   osm_railways.json derived from data/raw/osm_rail/*.json by scripts/fetch_osm.mjs
 *                     (optional; if present, estimated paths route on this network)
 *   scripts/station_coords.json  curated coordinate overrides for stations whose
 *                     upstream coordinates are missing/interpolated incorrectly
 *   scripts/upstream_fixes.json  curated overrides for confirmed upstream trip
 *                     errors (wrong stop lists / headsigns), keyed by train number
 * Build-time repairs (logged): +24h midnight-arrival offsets in stop_times,
 * terminus departures earlier than arrival, and shape_id pairings that do not
 * match the trip's first/last station (upstream shape_id collisions) — those
 * trips are re-routed on the OSM network instead of drawing the wrong shape.
 * Every file in public/data/ below is a pure deterministic function of these inputs;
 * never hand-edit the outputs — change an input and rerun `npm run data`.
 *
 * Outputs (public/data/):
 *   stations.geojson  stations with name/pinyin/en and service counts
 *   shapes.geojson    simplified train path geometry, deduplicated by shape_id
 *   trips.json        compact timetable: trips, stop sequences, calendars
 *   lines.json        line catalog (station lists per named railway line)
 *   meta.json         feed info & build stats
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const RAW = path.join(ROOT, 'data', 'raw');
const OUT = path.join(ROOT, 'public', 'data');
fs.mkdirSync(OUT, { recursive: true });

const ZIP = path.join(RAW, 'output_gtfs.zip');
const SIMPLIFY_TOL = 0.004; // degrees, ~400 m; keeps curves while cutting vertex count
const CLS_ORDER = { G: 0, D: 1, C: 2, P: 3 };

// ---------- small helpers ----------

// Round like Python's round(x, d): exact binary value -> decimal, ties to even.
// (Math.round(x * 10**d) drifts on values like 117.284875; toFixed rounds ties
// away from zero, e.g. 27.90625 -> 27.9063 instead of Python's 27.9062.)
const _rv = new DataView(new ArrayBuffer(8));
const round = (x, d) => {
  if (!Number.isFinite(x) || x === 0) return x;
  _rv.setFloat64(0, x);
  const bits = _rv.getBigUint64(0);
  const neg = (bits >> 63n) === 1n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  let mant = bits & 0xfffffffffffffn;
  let exp;
  if (expBits === 0) {
    exp = -1074;
  } else {
    mant |= 1n << 52n;
    exp = expBits - 1075;
  }
  let num = mant * 10n ** BigInt(d);
  let den = 1n;
  if (exp >= 0) num <<= BigInt(exp);
  else den <<= BigInt(-exp);
  let q = num / den;
  const twice = (num % den) * 2n;
  if (twice > den || (twice === den && (q & 1n) === 1n)) q += 1n;
  const val = Number(q) / 10 ** d;
  return neg ? -val : val;
};

export function classify(trainNo) {
  const c = (trainNo || '').slice(0, 1).toUpperCase();
  if (c === 'G') return 'G';
  if (c === 'D') return 'D';
  if (c === 'C') return 'C';
  return 'P';
}

/** GTFS time 'HH:MM:SS' -> minutes since service day start (may exceed 1440). */
export function toMinutes(t) {
  if (!t) return null;
  const parts = String(t).split(':');
  if (parts.length !== 3) return null;
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

export function distKm(a, b) {
  return Math.hypot((a[0] - b[0]) * 96.0, (a[1] - b[1]) * 111.0);
}

function plen(coords) {
  let s = 0;
  for (let i = 0; i < coords.length - 1; i++) s += distKm(coords[i], coords[i + 1]);
  return s;
}

function samePt(a, b) {
  return a[0] === b[0] && a[1] === b[1];
}

/** Iterative Ramer-Douglas-Peucker on [[lon, lat], ...]. */
function rdp(points, eps) {
  const n = points.length;
  if (n < 3) return points;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  const eps2 = eps * eps;
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = points[a][0];
    const ay = points[a][1];
    const bx = points[b][0];
    const by = points[b][1];
    const dx = bx - ax;
    const dy = by - ay;
    const den = dx * dx + dy * dy;
    let maxD = -1.0;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const px = points[i][0];
      const py = points[i][1];
      let d;
      if (den === 0) {
        d = (px - ax) ** 2 + (py - ay) ** 2;
      } else {
        let t = ((px - ax) * dx + (py - ay) * dy) / den;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = ax + t * dx;
        const qy = ay + t * dy;
        d = (px - qx) ** 2 + (py - qy) ** 2;
      }
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (idx !== -1 && maxD > eps2) {
      keep[idx] = 1;
      stack.push([a, idx]);
      stack.push([idx, b]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(points[i]);
  return out;
}

// ---------- minimal zip reader (stored / deflated entries, no zip64) ----------

export function readZipDirectory(buf) {
  // End of central directory record: signature 0x06054b50, scan backwards.
  let eocd = -1;
  const stop = Math.max(0, buf.length - 65558);
  for (let i = buf.length - 22; i >= stop; i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('invalid zip: EOCD not found');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('invalid zip: bad central header');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    entries.set(name, { method, csize, usize, lho });
    p += 46 + nlen + elen + clen;
  }
  return entries;
}

export function readZipEntry(zipBuf, entry) {
  const p = entry.lho;
  if (zipBuf.readUInt32LE(p) !== 0x04034b50) throw new Error('invalid zip: bad local header');
  const nlen = zipBuf.readUInt16LE(p + 26);
  const elen = zipBuf.readUInt16LE(p + 28);
  const start = p + 30 + nlen + elen;
  const comp = zipBuf.subarray(start, start + entry.csize);
  if (entry.method === 0) return comp;
  if (entry.method === 8) return zlib.inflateRawSync(comp);
  throw new Error(`unsupported zip compression method ${entry.method}`);
}

// ---------- CSV ----------

export function parseCsvText(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i++;
    } else if (ch === ',') {
      row.push(field);
      field = '';
      i++;
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else if (ch === '\r') {
      // normalize CRLF / CR line endings
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (text[i + 1] === '\n') i++;
      i++;
    } else {
      field += ch;
      i++;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function readCsvObjects(zipBuf, entries, name) {
  const text = readZipEntry(zipBuf, entries.get(name)).toString('utf8');
  const rows = parseCsvText(text);
  if (!rows.length) return [];
  const headers = rows[0];
  const out = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (row.length === 1 && row[0] === '') continue;
    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = c < row.length ? row[c] : undefined;
    }
    out.push(obj);
  }
  return out;
}

export function readCsvRows(zipBuf, entries, name) {
  const text = readZipEntry(zipBuf, entries.get(name)).toString('utf8');
  return parseCsvText(text);
}

/** Parse shapes.txt (343 MB uncompressed) straight from a Buffer with minimal allocations. */
export function* iterShapes(zipBuf, entries) {
  const buf = readZipEntry(zipBuf, entries.get('shapes.txt'));
  const n = buf.length;
  let start = 0;
  // skip header line
  while (start < n && buf[start] !== 0x0a) start++;
  start++;
  let curId = null; // { start, end }
  let cur = null;
  const parseNum = (from, to) => {
    let neg = false;
    let k = from;
    if (buf[k] === 0x2d) {
      neg = true;
      k++;
    } else if (buf[k] === 0x2b) k++;
    let v = 0;
    while (k < to && buf[k] >= 0x30 && buf[k] <= 0x39) {
      v = v * 10 + (buf[k] - 0x30);
      k++;
    }
    if (k < to && buf[k] === 0x2e) {
      k++;
      let frac = 0;
      let scale = 0.1;
      while (k < to && buf[k] >= 0x30 && buf[k] <= 0x39) {
        frac += (buf[k] - 0x30) * scale;
        scale *= 0.1;
        k++;
      }
      v += frac;
    }
    return neg ? -v : v;
  };
  while (start < n) {
    let end = buf.indexOf(0x0a, start);
    if (end < 0) end = n;
    let lineEnd = end;
    if (lineEnd > start && buf[lineEnd - 1] === 0x0d) lineEnd--;
    if (lineEnd > start) {
      // columns: shape_id,lat,lon,seq
      let c1 = buf.indexOf(0x2c, start);
      if (c1 < 0 || c1 > lineEnd) c1 = lineEnd;
      const idLen = c1 - start;
      let same = false;
      if (curId && curId.len === idLen) {
        same = true;
        const s = curId.start;
        for (let t = 0; t < idLen; t++) {
          if (buf[start + t] !== buf[s + t]) {
            same = false;
            break;
          }
        }
      }
      if (!same) {
        if (curId) yield [curId.id, cur];
        const id = buf.toString('utf8', start, c1);
        curId = { id, start, len: idLen };
        cur = [];
      }
      if (c1 < lineEnd) {
        const c2 = buf.indexOf(0x2c, c1 + 1);
        const latEnd = c2 < 0 || c2 > lineEnd ? lineEnd : c2;
        let c3 = c2 >= 0 && c2 < lineEnd ? buf.indexOf(0x2c, c2 + 1) : -1;
        if (c3 < 0 || c3 > lineEnd) c3 = lineEnd;
        if (c1 + 1 < latEnd && c2 + 1 < c3) {
          const lat = parseNum(c1 + 1, latEnd);
          const lon = parseNum(c2 + 1, c3);
          if (Number.isFinite(lat) && Number.isFinite(lon)) cur.push([lon, lat]);
        }
      }
    }
    start = end + 1;
  }
  if (curId) yield [curId.id, cur];
}

// ---------- priority queue for Dijkstra ----------

class MinHeap {
  constructor() {
    this.d = [];
    this.s = [];
    this.n = [];
  }
  get size() {
    return this.d.length;
  }
  push(dist, seq, node) {
    const d = this.d;
    const s = this.s;
    const n = this.n;
    let i = d.length;
    d.push(dist);
    s.push(seq);
    n.push(node);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (d[p] < dist || (d[p] === dist && s[p] <= seq)) break;
      d[i] = d[p];
      s[i] = s[p];
      n[i] = n[p];
      i = p;
    }
    d[i] = dist;
    s[i] = seq;
    n[i] = node;
  }
  pop() {
    const d = this.d;
    const s = this.s;
    const n = this.n;
    const topD = d[0];
    const topN = n[0];
    const lastD = d.pop();
    const lastS = s.pop();
    const lastN = n.pop();
    const len = d.length;
    if (len > 0) {
      let i = 0;
      for (;;) {
        let c = i * 2 + 1;
        if (c >= len) break;
        if (c + 1 < len && (d[c + 1] < d[c] || (d[c + 1] === d[c] && s[c + 1] < s[c]))) c++;
        if (lastD < d[c] || (lastD === d[c] && lastS <= s[c])) break;
        d[i] = d[c];
        s[i] = s[c];
        n[i] = n[c];
        i = c;
      }
      d[i] = lastD;
      s[i] = lastS;
      n[i] = lastN;
    }
    return [topD, topN];
  }
}

// ---------- main ----------

function main() {
  const t0 = Date.now();
  const elapsed = () => ((Date.now() - t0) / 1000).toFixed(1);
  const zipBuf = fs.readFileSync(ZIP);
  const entries = readZipDirectory(zipBuf);

  // ---------- feed info ----------
  const feedRows = readCsvObjects(zipBuf, entries, 'feed_info.txt');
  const feed = feedRows[0] || {};
  console.log('feed:', JSON.stringify(feed));

  // ---------- stops + translations ----------
  const stops = new Map();
  for (const r of readCsvObjects(zipBuf, entries, 'stops.txt')) {
    const lat = parseFloat(r.stop_lat);
    const lon = parseFloat(r.stop_lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    stops.set(r.stop_id, {
      id: r.stop_id,
      name: (r.stop_name || '').trim(),
      lat,
      lon,
      en: null,
      py: null,
      loc: r.location_type || '0',
    });
  }
  for (const r of readCsvObjects(zipBuf, entries, 'translations.txt')) {
    if (r.table_name === 'stops' && r.field_name === 'stop_name') {
      const s = stops.get(r.record_id);
      if (!s) continue;
      if (r.language === 'en') s.en = r.translation;
      else if (r.language === 'zh-Latn-pinyin') s.py = r.translation;
    }
  }

  // ---------- curated station coordinate fixes ----------
  const coordFixPath = path.join(ROOT, 'scripts', 'station_coords.json');
  if (fs.existsSync(coordFixPath)) {
    const fixes = JSON.parse(fs.readFileSync(coordFixPath, 'utf8')).stations || {};
    let nFix = 0;
    for (const s of stops.values()) {
      const f = fixes[s.name];
      if (f) {
        s.lon = parseFloat(f.lon);
        s.lat = parseFloat(f.lat);
        nFix++;
      }
    }
    console.log('station coordinate overrides applied:', nFix);
  }

  // ---------- routes / trips ----------
  const routeName = new Map();
  for (const r of readCsvObjects(zipBuf, entries, 'routes.txt')) {
    routeName.set(r.route_id, ((r.route_short_name || '') || r.route_id || '').trim());
  }

  const trips = new Map();
  for (const r of readCsvObjects(zipBuf, entries, 'trips.txt')) {
    const rid = r.route_id;
    const no = ((r.trip_short_name || '') || routeName.get(rid) || rid || '').trim();
    trips.set(r.trip_id, {
      id: r.trip_id,
      no,
      cls: classify(no),
      headsign: (r.trip_headsign || '').trim(),
      service: r.service_id,
      shape: r.shape_id || null,
      stops: [],
    });
  }

  // ---------- calendars ----------
  const calendars = new Map();
  for (const r of readCsvObjects(zipBuf, entries, 'calendar_dates.txt')) {
    if (r.exception_type === '1') {
      if (!calendars.has(r.service_id)) calendars.set(r.service_id, []);
      calendars.get(r.service_id).push(r.date);
    }
  }
  const calList = [...calendars.keys()].sort();
  const calIdx = new Map(calList.map((sid, i) => [sid, i]));
  for (const sid of calList) calendars.get(sid).sort();

  // ---------- stop_times ----------
  for (const r of readCsvObjects(zipBuf, entries, 'stop_times.txt')) {
    const tr = trips.get(r.trip_id);
    if (!tr) continue;
    let seq = parseInt(r.stop_sequence, 10);
    if (!Number.isFinite(seq)) seq = 0;
    tr.stops.push([seq, r.stop_id, toMinutes(r.arrival_time), toMinutes(r.departure_time)]);
  }

  // ---------- local upstream fixes (scripts/upstream_fixes.json) ----------
  // Curated overrides for confirmed upstream timetable errors. The upstream zip
  // is never edited; this patch layer is applied at build time and every entry
  // is validated (train + stop names must exist), so a silent no-op is impossible.
  const fixesPath = path.join(ROOT, 'scripts', 'upstream_fixes.json');
  let nPatched = 0;
  const tripByNo = new Map();
  for (const tr of trips.values()) if (!tripByNo.has(tr.no)) tripByNo.set(tr.no, tr);
  if (fs.existsSync(fixesPath)) {
    const fixes = JSON.parse(fs.readFileSync(fixesPath, 'utf8')).trips || {};
    const idsByName = new Map();
    for (const s of stops.values()) {
      if (s.loc !== '0' && s.loc !== '') continue;
      if (!idsByName.has(s.name)) idsByName.set(s.name, []);
      idsByName.get(s.name).push(s.id);
    }
    const parseHM = (v) => {
      if (v == null) return null;
      const t = toMinutes(String(v).length === 5 ? `${v}:00` : String(v));
      if (t === null) throw new Error(`upstream_fixes: invalid time "${v}"`);
      return t;
    };
    for (const [no, fix] of Object.entries(fixes)) {
      const tr = tripByNo.get(no);
      if (!tr) throw new Error(`upstream_fixes: train ${no} not found in feed`);
      if (fix.headsign !== undefined) tr.headsign = fix.headsign;
      if (Array.isArray(fix.stops)) {
        const out = [];
        fix.stops.forEach((row, i) => {
          if (!Array.isArray(row) || row.length < 3) throw new Error(`upstream_fixes: ${no} stop #${i} malformed`);
          const [name, arrS, depS] = row;
          const ids = idsByName.get(name);
          if (!ids) throw new Error(`upstream_fixes: ${no} stop "${name}" not found in stops.txt`);
          out.push([i + 1, ids[0], parseHM(arrS), parseHM(depS)]);
        });
        if (out.length < 2) throw new Error(`upstream_fixes: ${no} needs at least 2 stops`);
        tr.stops = out;
        if (fix.headsign === undefined) tr.headsign = fix.stops[fix.stops.length - 1][0];
      }
      nPatched++;
      console.log(`upstream fix: ${no} ${tr.headsign} (${tr.stops.length} stops)`);
    }
    console.log('upstream_fixes applied:', nPatched);
  }

  const stationDep = new Map();
  const stationCls = new Map();
  const shapeTrips = new Map();
  const repair = { arrDayOffset: 0, terminusDep: 0, firstArr: 0, remainingBackwards: 0 };
  // station usage + validate stops referenced
  for (const tr of trips.values()) {
    tr.stops.sort((a, b) => a[0] - b[0]);
    const clean = [];
    for (const [, sid, arr, dep] of tr.stops) {
      if (!stops.has(sid)) continue;
      clean.push([sid, arr !== null ? arr : dep, dep !== null ? dep : arr]);
    }
    // Deterministic upstream time repairs (logged, applied before anything is
    // derived): stop_times sometimes adds +24h to a midnight-crossing arrival
    // (arrival ends up ~24h after departure at the same stop), and terminus
    // departures are sometimes a few minutes earlier than arrival.
    for (let i = 0; i < clean.length; i++) {
      const s = clean[i];
      if (s[1] == null || s[2] == null) continue;
      if (i === 0) {
        if (s[1] !== s[2]) {
          s[1] = s[2];
          repair.firstArr++;
        }
      } else if (i === clean.length - 1) {
        if (s[2] < s[1]) {
          s[2] = s[1];
          repair.terminusDep++;
        }
      } else if (s[1] > s[2]) {
        while (s[1] > s[2]) {
          s[1] -= 1440;
          repair.arrDayOffset++;
        }
      }
      if (i > 0 && clean[i - 1][2] != null && s[1] < clean[i - 1][2] - 1e-6) repair.remainingBackwards++;
    }
    tr.stops = clean;
    if (!clean.length) continue;
    for (const [sid] of clean) {
      stationDep.set(sid, (stationDep.get(sid) || 0) + 1);
      let cc = stationCls.get(sid);
      if (!cc) {
        cc = new Map();
        stationCls.set(sid, cc);
      }
      cc.set(tr.cls, (cc.get(tr.cls) || 0) + 1);
    }
    if (tr.shape) {
      if (!shapeTrips.has(tr.shape)) shapeTrips.set(tr.shape, []);
      shapeTrips.get(tr.shape).push(tr);
    }
  }
  console.log(
    `time repairs: ${repair.arrDayOffset} midnight arrivals, ${repair.terminusDep} terminus departures, ${repair.firstArr} origin arrivals` +
      (repair.remainingBackwards ? `, WARNING: ${repair.remainingBackwards} backwards segments remain` : ''),
  );

  // ---------- station -> railway line names (from lines.json catalog) ----------
  const catRaw = JSON.parse(fs.readFileSync(path.join(RAW, 'lines.json'), 'utf8'));
  const lineCatalog = [];
  const nameToLines = new Map();
  for (const [lineName, rows] of Object.entries(catRaw)) {
    const sts = [];
    const provs = new Map();
    for (const row of rows) {
      if (row.length < 7) continue;
      const stName = (row[1] || '').trim();
      const code = (row[2] || '').trim();
      const city = (row[5] || '').trim();
      const prov = (row[6] || '').trim();
      const km = row.length > 7 ? (row[7] || '').trim() : '';
      const seg = row.length > 8 ? (row[8] || '').trim() : '';
      const conn = row
        .slice(9)
        .filter((c) => c && c.trim() && c.trim() !== '\u00a0')
        .map((c) => c.trim());
      sts.push({ name: stName, code, city, prov, km, seg, conn });
      if (prov) provs.set(prov, (provs.get(prov) || 0) + 1);
      if (stName) {
        if (!nameToLines.has(stName)) nameToLines.set(stName, new Set());
        nameToLines.get(stName).add(lineName);
      }
    }
    if (sts.length) {
      const topProvs = [...provs.entries()]
        .map(([p, c], i) => [p, c, i])
        .sort((a, b) => b[1] - a[1] || a[2] - b[2])
        .slice(0, 4)
        .map((x) => x[0]);
      lineCatalog.push({ name: lineName, stations: sts, provs: topProvs });
    }
  }
  lineCatalog.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  // only keep stations that are actually served by some trip;
  // merge duplicate stop_ids that share a station name (upstream carries two
  // telecodes for a few stations, e.g. 成都东 ICW / WEI, at identical coordinates)
  const nameIds = new Map();
  for (const sid of stops.keys()) {
    if ((stationDep.get(sid) || 0) > 0) {
      const nm = stops.get(sid).name;
      if (!nameIds.has(nm)) nameIds.set(nm, []);
      nameIds.get(nm).push(sid);
    }
  }
  const repOfName = new Map();
  const aggDep = new Map();
  const aggCls = new Map();
  for (const [nm, ids] of nameIds) {
    let rep = ids[0];
    for (const x of ids) if ((stationDep.get(x) || 0) > (stationDep.get(rep) || 0)) rep = x;
    repOfName.set(nm, rep);
    let depSum = 0;
    const cc = new Map();
    for (const x of ids) {
      depSum += stationDep.get(x) || 0;
      for (const [cl, cnt] of stationCls.get(x) || []) cc.set(cl, (cc.get(cl) || 0) + cnt);
    }
    aggDep.set(rep, depSum);
    aggCls.set(rep, cc);
  }
  const used = [...repOfName.values()].sort((a, b) => -(aggDep.get(a) || 0) - -(aggDep.get(b) || 0));
  const idxOfRep = new Map(used.map((rep, i) => [rep, i]));
  const sidx = new Map();
  for (const ids of nameIds.values()) for (const x of ids) sidx.set(x, idxOfRep.get(repOfName.get(stops.get(x).name)));
  const sc = used.map((s) => [stops.get(s).lon, stops.get(s).lat]); // canonical station coords
  console.log(
    'stations:',
    used.length,
    'merged duplicate telecodes:',
    [...nameIds.values()].reduce((s, v) => s + v.length, 0) - used.length,
  );

  const stationFeats = [];
  for (const sid of used) {
    const s = stops.get(sid);
    const cc = aggCls.get(sid) || new Map();
    const dep = aggDep.get(sid) || 0;
    const gd = (cc.get('G') || 0) + (cc.get('D') || 0) + (cc.get('C') || 0);
    let level;
    if (dep >= 200 || gd >= 120) level = 0;
    else if (dep >= 110) level = 1;
    else if (dep >= 40) level = 2;
    else if (dep >= 8) level = 3;
    else level = 4;
    const lines = [...(nameToLines.get(s.name) || [])].sort().slice(0, 6);
    stationFeats.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [round(s.lon, 5), round(s.lat, 5)] },
      properties: {
        id: sid,
        name: s.name,
        en: s.en || '',
        py: s.py || '',
        dep,
        g: cc.get('G') || 0,
        d: cc.get('D') || 0,
        c: cc.get('C') || 0,
        p: cc.get('P') || 0,
        lvl: level,
        lines,
      },
    });
  }
  const stationsFc = { type: 'FeatureCollection', features: stationFeats };
  fs.writeFileSync(path.join(OUT, 'stations.geojson'), JSON.stringify(stationsFc));

  // ---------- shapes ----------
  console.log('reading shapes ...');
  const shapesPts = new Map();
  for (const [sid, pts] of iterShapes(zipBuf, entries)) shapesPts.set(sid, pts);
  console.log('shapes parsed:', shapesPts.size, 'in', elapsed(), 's');

  // ---------- simplify existing shapes ----------
  // Upstream shape_ids collide across routes (e.g. G12 沈阳北→北京 references
  // the 上海虹桥→北京南 shape; C830 广州东 references a Xinjiang shape). Check
  // every trip against its shape's endpoints and length; mismatched pairings
  // are dropped (tr.shape = null) and re-routed on the OSM network later.
  const shapeSimp = new Map();
  let nShapeRejected = 0;
  const rejectedShapes = [];
  for (const [sid, pts] of shapesPts) {
    const trs = shapeTrips.get(sid);
    if (!trs || pts.length < 2) continue;
    const sa = pts[0];
    const sb = pts[pts.length - 1];
    const shapeLen = plen(pts);
    const valid = [];
    for (const tr of trs) {
      let first = null;
      let last = null;
      for (const x of tr.stops) {
        if (sidx.has(x[0])) {
          if (!first) first = x[0];
          last = x[0];
        }
      }
      let ok = false;
      if (first && last) {
        const p0 = sc[sidx.get(first)];
        const p1 = sc[sidx.get(last)];
        const d0 = Math.min(distKm(p0, sa), distKm(p0, sb));
        const d1 = Math.min(distKm(p1, sa), distKm(p1, sb));
        ok = Math.max(d0, d1) <= 25;
        if (ok) {
          let via = 0;
          let prev = null;
          for (const x of tr.stops) {
            if (!sidx.has(x[0])) continue;
            const p = sc[sidx.get(x[0])];
            if (prev) via += distKm(prev, p);
            prev = p;
          }
          if (via > 50 && (shapeLen / via > 3 || shapeLen / via < 0.5)) ok = false;
        }
        if (!ok) {
          tr.shape = null;
          nShapeRejected++;
          if (rejectedShapes.length < 10) rejectedShapes.push(`${tr.no}→${tr.headsign}(${sid})`);
        }
      } else {
        ok = true;
      }
      if (ok) valid.push(tr);
    }
    if (!valid.length) {
      shapeTrips.delete(sid);
      continue;
    }
    shapeTrips.set(sid, valid);
    let simp = rdp(pts, SIMPLIFY_TOL);
    if (simp.length < 2) simp = [pts[0], pts[pts.length - 1]];
    const coords = [];
    for (const [lon, lat] of simp) {
      const p = [round(lon, 4), round(lat, 4)];
      if (!coords.length || !samePt(coords[coords.length - 1], p)) coords.push(p);
    }
    if (coords.length >= 2) shapeSimp.set(sid, coords);
  }
  shapesPts.clear();

  // Reuse geometry from validated shapes when the OSM graph has a gap.
  // Upstream shape_ids are sometimes assigned to the wrong train (the wrong
  // pairing is rejected above), but another train on the same corridor often
  // carries a perfectly good shape. Index those shapes by coarse grid so a
  // failed leg can borrow the real track instead of drawing a straight line.
  const BORROW_CELL = 0.5;
  const borrowIndex = new Map(); // "cellx,celly" -> Set<sid>
  const cellOf = (lon, lat) => `${Math.floor(lon / BORROW_CELL)},${Math.floor(lat / BORROW_CELL)}`;
  for (const [sid, coords] of shapeSimp) {
    for (const [lon, lat] of coords) {
      const k = cellOf(lon, lat);
      let set = borrowIndex.get(k);
      if (!set) borrowIndex.set(k, (set = new Set()));
      set.add(sid);
    }
  }
  const borrowCache = new Map();
  let nBorrowed = 0;
  const borrowLegGeometry = (a, b, lim) => {
    const key = `${a}-${b}`;
    if (borrowCache.has(key)) return borrowCache.get(key);
    const pa = sc[a], pb = sc[b];
    const straight = distKm(pa, pb);
    const gx = Math.floor(pa[0] / BORROW_CELL), gy = Math.floor(pa[1] / BORROW_CELL);
    const cands = new Set();
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const set = borrowIndex.get(`${gx + dx},${gy + dy}`);
        if (set) for (const sid of set) cands.add(sid);
      }
    }
    let best = null;
    for (const sid of cands) {
      const coords = shapeSimp.get(sid);
      if (!coords || coords.length < 3) continue;
      let ia = -1, da = 1e9;
      for (let i = 0; i < coords.length; i++) {
        const d = distKm(coords[i], pa);
        if (d < da) { da = d; ia = i; }
      }
      if (da > 8) continue;
      let ib = -1, db = 1e9;
      for (let i = ia + 1; i < coords.length; i++) {
        const d = distKm(coords[i], pb);
        if (d < db) { db = d; ib = i; }
      }
      if (ib < 0 || db > 8 || ib - ia < 2) continue;
      let len = 0;
      for (let i = ia + 1; i <= ib; i++) len += distKm(coords[i - 1], coords[i]);
      if (len < straight * 0.8 || len > lim) continue;
      if (!best || len < best.len) best = { seg: coords.slice(ia, ib + 1), len, sid };
    }
    const seg = best ? best.seg : null;
    borrowCache.set(key, seg);
    return seg;
  };

  console.log(
    `shape validation: ${nShapeRejected} trips rejected (wrong upstream shape_id)` +
      (rejectedShapes.length ? `, e.g. ${rejectedShapes.slice(0, 6).join(' ')}` : ''),
  );

  // ---------- station-pair edges extracted from existing shapes ----------
  // Keyed by encoded vertex pair (a < b) -> coords from a to b. Preserves insertion order.
  const MUL = 1 << 24; // > max vertex id (~10.24M OSM nodes); a*MUL+b stays in safe int range
  const SPLIT_BASE = 5_000_000; // split-point vertex ids, between station idx and OSM node ids
  const ekey = (a, b) => (a < b ? a * MUL + b : b * MUL + a);
  const edges = new Map();
  let edgeMain = null;
  let edgeRoot = null;
  let edgeCompSize = null;
  const osmPath = path.join(RAW, 'osm_railways.json');
  if (fs.existsSync(osmPath) && fs.statSync(osmPath).size > 1000) {
    // OpenStreetMap mainline rail network (scripts/fetch_osm.mjs, refreshed
    // manually with `npm run data:osm`). Merge way endpoints into graph nodes
    // (~60 m tolerance) so connected ways share nodes; double-track parallel
    // ways collapse into a single edge per node pair.
    const osmFc = JSON.parse(fs.readFileSync(osmPath, 'utf8'));
    const NCELL = 0.001;
    // Way junctions in OSM share the exact same node coordinate, so only a tiny
    // tolerance is needed to absorb rounding. A large (e.g. 60 m) tolerance
    // merges distinct vertices of parallel tracks / short bridges into one
    // representative point and can silently cut a mainline in two.
    const NTOL = 0.005; // ~5 m
    // OSM node ids live in their own integer namespace: station indices are
    // 0..N_station, so offset node ids far above them.
    const NBASE = 10_000_000;
    const nodes = new Map(); // cell key -> [nodeIdx...]
    const nodePts = [];
    const nodeOf = (p) => {
      const cx = Math.floor(p[0] / NCELL);
      const cy = Math.floor(p[1] / NCELL);
      let best = -1;
      let bd = NTOL;
      for (let ix = cx - 1; ix <= cx + 1; ix++) {
        for (let iy = cy - 1; iy <= cy + 1; iy++) {
          const arr = nodes.get(ix * 1000000 + iy);
          if (!arr) continue;
          for (const ni of arr) {
            const q = nodePts[ni];
            const d = Math.max(Math.abs(q[0] - p[0]) * 96.0, Math.abs(q[1] - p[1]) * 111.0);
            if (d < bd) {
              bd = d;
              best = ni;
            }
          }
        }
      }
      if (best !== -1) return best + NBASE;
      const ni = nodePts.length;
      nodePts.push(p);
      const ck = cx * 1000000 + cy;
      if (!nodes.has(ck)) nodes.set(ck, []);
      nodes.get(ck).push(ni);
      return ni + NBASE;
    };
    for (const f of osmFc.features) {
      const coords = f.geometry.coordinates;
      if (coords.length < 2) continue;
      let seg = [coords[0]];
      let prev = nodeOf(coords[0]);
      for (let k = 1; k < coords.length; k++) {
        const cur = nodeOf(coords[k]);
        seg.push(coords[k]);
        if (cur !== prev) {
          const key = ekey(prev, cur);
          if (!edges.has(key)) {
            const s = prev < cur ? seg : seg.slice().reverse();
            edges.set(
              key,
              s.map((p) => [round(p[0], 5), round(p[1], 5)]),
            );
          }
          seg = [coords[k]];
          prev = cur;
        }
      }
    }
    console.log(
      `rail network: OSM (${osmFc.fetchedAt || 'unknown date'}), ${nodePts.length} nodes, ${edges.size} edges, t=${elapsed()} s`,
    );

    // Connected components: snap stations onto the main network rather than
    // the nearest fragment (isolated depot/siding chains break routing).
    const uf = new Map();
    const ufFind = (x) => {
      if (!uf.has(x)) uf.set(x, x);
      let r = x;
      while (uf.get(r) !== r) {
        uf.set(r, uf.get(uf.get(r)));
        r = uf.get(r);
      }
      return r;
    };
    for (const k of edges.keys()) {
      const a = Math.floor(k / MUL);
      const b = k - a * MUL;
      const ra = ufFind(a);
      const rb = ufFind(b);
      if (ra !== rb) uf.set(ra, rb);
    }
    const compEdges = new Map();
    for (const k of edges.keys()) {
      const a = Math.floor(k / MUL);
      const r = ufFind(a);
      compEdges.set(r, (compEdges.get(r) || 0) + 1);
    }
    let mainRoot = null;
    let mainCount = -1;
    for (const [r, c] of compEdges) {
      if (c > mainCount) {
        mainCount = c;
        mainRoot = r;
      }
    }
    edgeMain = new Map();
    edgeRoot = new Map();
    edgeCompSize = compEdges;
    for (const k of edges.keys()) {
      const a = Math.floor(k / MUL);
      const root = ufFind(a);
      edgeRoot.set(k, root);
      edgeMain.set(k, root === mainRoot);
    }
    console.log('main component:', mainCount, 'of', edges.size, 'edges');
  } else {
    // fallback: station-pair geometry extracted from the GTFS shapes we have
    for (const [sid, coords] of shapeSimp) {
      for (const tr of shapeTrips.get(sid)) {
        const st = tr.stops.filter((x) => sidx.has(x[0])).map((x) => sidx.get(x[0]));
        if (st.length < 2) continue;
        const idxs = [];
        let prev = 0;
        const n = coords.length;
        for (const si of st) {
          const s = stops.get(used[si]);
          let best = 1e18;
          let bi = prev;
          for (let k = prev; k < n; k++) {
            const c = coords[k];
            const dx = (c[0] - s.lon) * 96.0;
            const dy = (c[1] - s.lat) * 111.0;
            const d = dx * dx + dy * dy;
            if (d < best) {
              best = d;
              bi = k;
            }
          }
          idxs.push(bi);
          prev = bi;
        }
        for (let i = 0; i < st.length - 1; i++) {
          const a = st[i];
          const b = st[i + 1];
          if (a === b) continue;
          const ia = idxs[i];
          const ib = idxs[i + 1];
          if (ib <= ia) continue;
          const sub = coords.slice(ia, ib + 1);
          // some upstream shapes are so coarse that two consecutive stops map to
          // adjacent vertices hundreds of km apart; do not use those as track
          if (sub.length === 2 && distKm(sub[0], sub[1]) > 30.0) continue;
          const key = ekey(a, b);
          if (!edges.has(key)) {
            edges.set(key, a < b ? sub : sub.slice().reverse());
          }
        }
      }
    }
    console.log('rail network: GTFS station-pair edges,', edges.size, 'edges, t=', elapsed(), 's');
  }

  // ---------- geometric graph with station snapping ----------
  // Index every edge *segment* (not just vertices) in a coarse lat/lon grid:
  // simplified OSM edges can be tens of km long between two vertices, so a
  // vertex-only index misses stations sitting in the middle of a straight run.
  const CELL = 0.2;
  const grid = new Map(); // cell key -> [segId...]
  const gridKey = (ix, iy) => ix * 100000 + iy;
  const segEdge = [];
  const segIdx = [];
  for (const [key, coords] of edges) {
    for (let s = 0; s < coords.length - 1; s++) {
      const id = segEdge.length;
      segEdge.push(key);
      segIdx.push(s);
      const x1 = coords[s][0];
      const y1 = coords[s][1];
      const x2 = coords[s + 1][0];
      const y2 = coords[s + 1][1];
      const ix0 = Math.floor(Math.min(x1, x2) / CELL);
      const ix1 = Math.floor(Math.max(x1, x2) / CELL);
      const iy0 = Math.floor(Math.min(y1, y2) / CELL);
      const iy1 = Math.floor(Math.max(y1, y2) / CELL);
      for (let ix = ix0; ix <= ix1; ix++) {
        for (let iy = iy0; iy <= iy1; iy++) {
          const ck = gridKey(ix, iy);
          let arr = grid.get(ck);
          if (!arr) {
            arr = [];
            grid.set(ck, arr);
          }
          arr.push(id);
        }
      }
    }
  }

  const snapPoint = (lon, lat) => {
    const cx = Math.floor(lon / CELL);
    const cy = Math.floor(lat / CELL);
    let best = null; // { d2, key, seg, t, P }
    let bestMain = null;
    const visited = new Set();
    for (let r = 0; r < 9; r++) {
      for (let ix = cx - r; ix <= cx + r; ix++) {
        for (let iy = cy - r; iy <= cy + r; iy++) {
          if (Math.max(Math.abs(ix - cx), Math.abs(iy - cy)) !== r) continue;
          const arr = grid.get(gridKey(ix, iy));
          if (!arr) continue;
          for (const id of arr) {
            if (visited.has(id)) continue;
            visited.add(id);
            const key = segEdge[id];
            const s = segIdx[id];
            const coords = edges.get(key);
            const p = coords[s];
            const q = coords[s + 1];
            const ax = (p[0] - lon) * 96.0;
            const ay = (p[1] - lat) * 111.0;
            const bx = (q[0] - lon) * 96.0;
            const by = (q[1] - lat) * 111.0;
            const dx = bx - ax;
            const dy = by - ay;
            const den = dx * dx + dy * dy;
            const tt = den === 0 ? 0.0 : Math.max(0.0, Math.min(1.0, -(ax * dx + ay * dy) / den));
            const px = lon + (ax + tt * dx) / 96.0;
            const py = lat + (ay + tt * dy) / 111.0;
            const dd = ((px - lon) * 96.0) ** 2 + ((py - lat) * 111.0) ** 2;
            if (!best || dd < best.d2) {
              best = { d2: dd, key, seg: s, t: tt, P: [round(px, 5), round(py, 5)] };
            }
            if ((edgeMain === null || edgeMain.get(key)) && (!bestMain || dd < bestMain.d2)) {
              bestMain = { d2: dd, key, seg: s, t: tt, P: [round(px, 5), round(py, 5)] };
            }
          }
        }
      }
      // Every cell within r*CELL of the station has been examined once the best
      // hit is closer than that radius.
      if (best && best.d2 <= (r * CELL * 96.0) ** 2) break;
    }
    if (!best) return null;
    // Only ignore the nearest track when it belongs to a tiny isolated fragment
    // (a depot stub or siding chain) and the main network is right next door.
    // Real branch lines / island lines are small components of their own and
    // must win over a main line several km away.
    const dAny = Math.sqrt(best.d2);
    const dMain = bestMain ? Math.sqrt(bestMain.d2) : Infinity;
    const rootAny = edgeRoot ? edgeRoot.get(best.key) : null;
    const sizeAny = edgeCompSize && rootAny !== null ? edgeCompSize.get(rootAny) || 0 : Infinity;
    const useMain = bestMain !== null && sizeAny < 10 && dMain <= 2.0;
    const pick = useMain ? bestMain : best;
    return [Math.sqrt(pick.d2), pick.key, pick.seg, pick.t, pick.P, dAny, dMain];
  };

  const edgesNear = (lon, lat, maxKm) => {
    const cx = Math.floor(lon / CELL);
    const cy = Math.floor(lat / CELL);
    const R = Math.ceil(maxKm / (CELL * 96)) + 1;
    const res = new Map();
    const visited = new Set();
    for (let ix = cx - R; ix <= cx + R; ix++) {
      for (let iy = cy - R; iy <= cy + R; iy++) {
        const arr = grid.get(gridKey(ix, iy));
        if (!arr) continue;
        for (const id of arr) {
          if (visited.has(id)) continue;
          visited.add(id);
          const key = segEdge[id];
          const s = segIdx[id];
          const coords = edges.get(key);
          const p = coords[s];
          const q = coords[s + 1];
          const ax = (p[0] - lon) * 96.0;
          const ay = (p[1] - lat) * 111.0;
          const bx = (q[0] - lon) * 96.0;
          const by = (q[1] - lat) * 111.0;
          const dx = bx - ax;
          const dy = by - ay;
          const den = dx * dx + dy * dy;
          const tt = den === 0 ? 0.0 : Math.max(0.0, Math.min(1.0, -(ax * dx + ay * dy) / den));
          const px = lon + (ax + tt * dx) / 96.0;
          const py = lat + (ay + tt * dy) / 111.0;
          const dd = (ax + tt * dx) ** 2 + (ay + tt * dy) ** 2;
          if (dd <= maxKm * maxKm && dd < (res.get(key)?.d2 ?? 1e18)) {
            res.set(key, { d2: dd, seg: s, tt, P: [round(px, 5), round(py, 5)] });
          }
        }
      }
    }
    return [...res.entries()]
      .map(([k, v]) => ({ k, d: Math.sqrt(v.d2), seg: v.seg, tt: v.tt, P: v.P, main: edgeMain ? edgeMain.get(k) : true }))
      .sort((x, y) => x.d - y.d);
  };

  const SNAP_MAX = 12.0;
  // A station serves every track passing through its throat, not only the single
  // nearest way. OSM often maps the two directions of a double-track line as
  // separate parallel ways that only meet at crossovers (sometimes unmapped), so
  // attaching to just one way can leave a station on a "direction" that only
  // reaches the other station hundreds of km away. Attach each station to all
  // edges of the same connected component within ATTACH_RADIUS of its position.
  const ATTACH_RADIUS = 1.0; // km
  let nextSplit = SPLIT_BASE; // unique graph node id for each split point
  const stationSnap = new Map(); // si -> [d, key, seg, tt, P, ep|null] (primary attachment)
  const stationAttach = new Map(); // si -> [{key, seg, tt, P, node}...]
  const edgeSnaps = new Map(); // key -> [[seg, tt, node, P]...]
  const addAttachment = (i, key, seg, tt, P) => {
    const a = Math.floor(key / MUL);
    const b = key - a * MUL;
    const coords = edges.get(key);
    const cum = [0.0];
    for (let k = 0; k < coords.length - 1; k++) cum.push(cum[cum.length - 1] + distKm(coords[k], coords[k + 1]));
    const pos = cum[seg] + tt * (cum[seg + 1] - cum[seg]);
    // Treat a station within ~1 m of an edge end as attached to that end node.
    // Otherwise the leftover sub-segment rounds to a single point and is dropped
    // below, leaving the split vertex disconnected from the end node.
    let node;
    if (pos <= 1e-3 && i !== a) {
      node = a;
    } else if (pos >= cum[cum.length - 1] - 1e-3 && i !== b) {
      node = b;
    } else if (i === a || i === b) {
      node = i; // legacy GTFS edges use station indices as node ids
    } else {
      node = nextSplit++;
      if (!edgeSnaps.has(key)) edgeSnaps.set(key, []);
      edgeSnaps.get(key).push([seg, tt, node, P]);
    }
    if (!stationAttach.has(i)) stationAttach.set(i, []);
    stationAttach.get(i).push({ key, seg, tt, P, node });
    return node;
  };
  for (let i = 0; i < sc.length; i++) {
    const [lon, lat] = sc[i];
    const r = snapPoint(lon, lat);
    if (!r) continue;
    const [d, key, seg, tt, P] = r;
    if (d > SNAP_MAX) continue;
    const primaryNode = addAttachment(i, key, seg, tt, P);
    stationSnap.set(i, [d, key, seg, tt, P, primaryNode]);
    // Attach to every track within the station throat, including other connected
    // components: a station where two lines meet (or where OSM splits a line's
    // two directions into unjoined ways) must link all of them.
    for (const nb of edgesNear(lon, lat, ATTACH_RADIUS)) {
      if (nb.k === key) continue;
      addAttachment(i, nb.k, nb.seg, nb.tt, nb.P);
    }
  }
  console.log('stations snapped to network:', stationSnap.size, 'of', used.length);
  if (process.env.RAIL_DIAG_ST) {
    const want = new Set(process.env.RAIL_DIAG_ST.split(','));
    for (let i = 0; i < used.length; i++) {
      const nm = stops.get(used[i]).name;
      if (!want.has(nm)) continue;
      const rec = stationSnap.get(i);
      if (!rec) { console.log(`DIAG ${nm}: NOT SNAPPED at ${sc[i]} raw=${JSON.stringify(snapPoint(sc[i][0], sc[i][1]))}`); continue; }
      const [d, key, seg, tt, P, ep] = rec;
      const a = Math.floor(key / MUL);
      const b = key - a * MUL;
      const raw = snapPoint(sc[i][0], sc[i][1]);
      console.log(`DIAG ${nm}: d=${d.toFixed(3)}km edge=${a}-${b} main=${edgeMain ? edgeMain.get(key) : 'n/a'} seg=${seg}/${edges.get(key).length - 1} tt=${tt.toFixed(3)} ep=${ep} edgeLen=${plen(edges.get(key)).toFixed(2)}km dAny=${raw ? raw[5].toFixed(2) : '-'} dMain=${raw && Number.isFinite(raw[6]) ? raw[6].toFixed(2) : 'inf'}`);
      const near = edgesNear(sc[i][0], sc[i][1], 1.5);
      console.log(`   near<=1.5km: ${near.length} edges: ` + near.slice(0, 6).map((x) => `${x.d.toFixed(2)}km${x.main ? '' : '(minor)'}`).join(', '));
      console.log(`   attached=${(stationAttach.get(i) || []).length}: ` + (stationAttach.get(i) || []).map((x) => x.node).join(','));
    }
  }

  const adj = new Map();
  const addEdge = (u, v, coords) => {
    const L = plen(coords);
    if (!adj.has(u)) adj.set(u, []);
    if (!adj.has(v)) adj.set(v, []);
    adj.get(u).push([v, L, coords]);
    adj.get(v).push([u, L, coords.slice().reverse()]);
  };

  const cumlen = (coords) => {
    const cum = [0.0];
    for (let k = 0; k < coords.length - 1; k++) cum.push(cum[cum.length - 1] + distKm(coords[k], coords[k + 1]));
    return cum;
  };

  const pointAt = (coords, cum, pos) => {
    if (pos <= 0) return coords[0];
    if (pos >= cum[cum.length - 1]) return coords[coords.length - 1];
    let lo = 0;
    let hi = cum.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= pos) lo = mid;
      else hi = mid;
    }
    const seg = cum[lo + 1] - cum[lo];
    const tt = seg === 0 ? 0.0 : (pos - cum[lo]) / seg;
    const p = coords[lo];
    const q = coords[lo + 1];
    return [round(p[0] + (q[0] - p[0]) * tt, 5), round(p[1] + (q[1] - p[1]) * tt, 5)];
  };

  const subPoly = (coords, cum, p0, p1) => {
    const out = [pointAt(coords, cum, p0)];
    for (let k = 1; k < coords.length - 1; k++) {
      if (p0 < cum[k] && cum[k] < p1) out.push(coords[k]);
    }
    out.push(pointAt(coords, cum, p1));
    const res = [out[0]];
    for (let i = 1; i < out.length; i++) {
      if (!samePt(out[i], res[res.length - 1])) res.push(out[i]);
    }
    // Keep both ends even if rounding collapses a very short sub-segment to one
    // point: the edge still carries graph connectivity between the two nodes.
    if (res.length < 2) res.push(out[out.length - 1]);
    return res;
  };

  for (const [key, coords] of edges) {
    const a = Math.floor(key / MUL);
    const b = key - a * MUL;
    const cum = cumlen(coords);
    const items = [];
    for (const [seg, tt, node, P] of edgeSnaps.get(key) || []) {
      const pos = cum[seg] + tt * (cum[seg + 1] - cum[seg]);
      items.push({ pos, node });
    }
    items.sort((x, y) => x.pos - y.pos || x.node - y.node);
    const chain = [{ pos: 0.0, node: a }, ...items, { pos: cum[cum.length - 1], node: b }];
    for (let j = 0; j < chain.length - 1; j++) {
      const p0 = chain[j].pos;
      const n0 = chain[j].node;
      const p1 = chain[j + 1].pos;
      const n1 = chain[j + 1].node;
      if (p1 - p0 < 1e-9) {
        // two attachments at the same spot: still connect their nodes
        if (n0 !== n1) {
          const P0 = pointAt(coords, cum, p0);
          addEdge(n0, n1, [P0, P0]);
        }
        continue;
      }
      const sub = subPoly(coords, cum, p0, p1);
      if (sub.length >= 2) addEdge(n0, n1, sub);
    }
  }

  for (const [si, list] of stationAttach) {
    for (const { P, node } of list) {
      if (node === si) continue;
      addEdge(si, node, [sc[si], P]);
    }
  }

  const routeCache = new Map();

  const route = (a, b, limit) => {
    const ck = a * 100000 + b;
    if (limit < 1e8 && routeCache.has(ck)) return routeCache.get(ck);
    if (!adj.has(a) || !adj.has(b)) {
      routeCache.set(ck, null);
      return null;
    }
    let cnt = 0;
    const pq = new MinHeap();
    pq.push(0.0, cnt, a);
    const bestd = new Map([[a, 0.0]]);
    const prev = new Map();
    let found = false;
    while (pq.size) {
      const [d, u] = pq.pop();
      if (d > limit || d > (bestd.has(u) ? bestd.get(u) : 1e18)) continue;
      if (u === b) {
        found = true;
        break;
      }
      const arr = adj.get(u);
      if (!arr) continue;
      for (const [v, L, coords] of arr) {
        const nd = d + L;
        if (nd <= limit && nd < (bestd.has(v) ? bestd.get(v) : 1e18) - 1e-9) {
          bestd.set(v, nd);
          prev.set(v, [u, coords]);
          cnt++;
          pq.push(nd, cnt, v);
        }
      }
    }
    if (!found) {
      if (limit < 1e8) routeCache.set(ck, null);
      return null;
    }
    const parts = [];
    let u = b;
    while (u !== a) {
      const [pu, coords] = prev.get(u);
      parts.push(coords);
      u = pu;
    }
    parts.reverse();
    const coords = [];
    for (const seg of parts) {
      for (const p of seg) {
        if (!coords.length || !samePt(coords[coords.length - 1], p)) coords.push([p[0], p[1]]);
      }
    }
    const res = [coords, bestd.get(b)];
    if (limit < 1e8) routeCache.set(ck, res);
    return res;
  };

  if (process.env.RAIL_DIAG_PATH) {
    const nameIdx = new Map();
    for (let i = 0; i < used.length; i++) nameIdx.set(stops.get(used[i]).name, i);
    for (const pair of process.env.RAIL_DIAG_PATH.split(';')) {
      const [na, nb] = pair.split(',');
      const ia = nameIdx.get(na);
      const ib = nameIdx.get(nb);
      if (ia === undefined || ib === undefined) { console.log('DIAG_PATH', pair, 'unknown station'); continue; }
      const full = route(ia, ib, 1e9);
      if (!full) { console.log('DIAG_PATH', pair, 'NO PATH', 'adjA=' + adj.has(ia), 'adjB=' + adj.has(ib)); continue; }
      const cs = full[0];
      console.log(`DIAG_PATH ${na}→${nb}: dist=${full[1].toFixed(1)}km pts=${cs.length}`);
      let acc = 0;
      let next = 0;
      const cum = [0];
      for (let k = 0; k < cs.length - 1; k++) cum.push(cum[cum.length - 1] + distKm(cs[k], cs[k + 1]));
      const step = Math.max(20, full[1] / 25);
      for (let k = 0; k < cs.length; k++) {
        if (cum[k] >= next || k === cs.length - 1) {
          console.log(`   ${cum[k].toFixed(1)}km: ${cs[k][0].toFixed(4)},${cs[k][1].toFixed(4)}`);
          next += step;
        }
      }
    }
  }

  // ---------- synthesize shapes for trips lacking one ----------
  const estShapes = new Map(); // key -> {sid, coords, cls, nos, n}
  let nNet = 0;
  let nStraight = 0;
  let nEstTrips = 0;
  const DIAG = process.env.RAIL_DIAG === '1';
  const straightLegs = new Map(); // "A→B" -> {a, b, straight, reason, trips}
  for (const tr of trips.values()) {
    if (tr.shape || tr.stops.length < 2) continue;
    const st = tr.stops.filter((x) => sidx.has(x[0])).map((x) => sidx.get(x[0]));
    if (st.length < 2) continue;
    const coords = [];
    for (let i = 0; i < st.length - 1; i++) {
      const a = st[i];
      const b = st[i + 1];
      if (a === b) continue;
      const ca = sc[a];
      const cb = sc[b];
      const straight = distKm(ca, cb);
      // Generous detour budget: real rail trips can be 2.5x the straight-line
      // distance (e.g. Suzhou-Jiaxing has to go around via Shanghai). Anything
      // beyond this is a graph detour (missing link) and the straight fallback
      // is the better approximation.
      const lim = Math.max(straight * 2.8, straight + 120.0);
      let seg;
      const r = route(a, b, lim);
      if (r && r[1] <= lim) {
        seg = r[0];
        nNet++;
      } else {
        // OSM has no usable track for this leg. Borrow the geometry from a
        // validated shape on the same corridor before giving up to a straight line.
        const borrowed = borrowLegGeometry(a, b, lim);
        if (borrowed) {
          seg = borrowed;
          nBorrowed++;
        } else {
          seg = [[ca[0], ca[1]], [cb[0], cb[1]]];
          nStraight++;
        }
        if (DIAG && !borrowed) {
          const na = stops.get(used[a]).name;
          const nb = stops.get(used[b]).name;
          const k = na + '→' + nb;
          const hasA = adj.has(a);
          const hasB = adj.has(b);
          let reason = !hasA || !hasB ? 'unattached' : 'no-route';
          let fullDist = null;
          if (hasA && hasB) {
            const full = route(a, b, 1e9);
            if (full) { fullDist = +full[1].toFixed(1); reason = 'over-limit'; } else reason = 'disconnected';
          }
          const rec = straightLegs.get(k) || { a, b, na, nb, straight: +straight.toFixed(1), lim: +lim.toFixed(1), reason, trips: 0, sa: hasA, sb: hasB, fullDist };
          rec.trips++;
          straightLegs.set(k, rec);
        }
      }
      for (const p of seg) {
        const q = [round(p[0], 4), round(p[1], 4)];
        if (!coords.length || !samePt(coords[coords.length - 1], q)) coords.push(q);
      }
    }
    if (coords.length < 2) continue;
    let simp = rdp(coords, 0.0015);
    const coords2 = [];
    for (const p of simp) {
      const q = [round(p[0], 4), round(p[1], 4)];
      if (!coords2.length || !samePt(coords2[coords2.length - 1], q)) coords2.push(q);
    }
    let finalCoords = coords2;
    if (finalCoords.length < 2) {
      finalCoords = [
        [round(sc[st[0]][0], 4), round(sc[st[0]][1], 4)],
        [round(sc[st[st.length - 1]][0], 4), round(sc[st[st.length - 1]][1], 4)],
      ];
    }
    let gkey = '';
    for (const p of finalCoords) gkey += p[0] + ',' + p[1] + ';';
    if (estShapes.has(gkey)) {
      const e = estShapes.get(gkey);
      e.n += 1;
      if (e.nos.length < 4 && !e.nos.includes(tr.no)) e.nos.push(tr.no);
      tr.shape = e.sid;
    } else {
      const sid = `est-${estShapes.size + 1}`;
      const e = { sid, coords: finalCoords, cls: tr.cls, nos: [tr.no], n: 1 };
      estShapes.set(gkey, e);
      tr.shape = sid;
    }
    nEstTrips++;
  }

  console.log(
    `estimated shapes: ${estShapes.size} for ${nEstTrips} trips (network ${nNet} legs, borrowed ${nBorrowed} legs, straight ${nStraight} legs)`,
  );
  if (DIAG) {
    const arr = [...straightLegs.values()].sort((x, y) => y.trips - x.trips || y.straight - x.straight);
    console.log('straight legs (' + arr.length + ' unique):');
    for (const r of arr) console.log(`  ${r.na}→${r.nb} ${r.straight}km (lim ${r.lim}) ${r.reason} sa=${r.sa} sb=${r.sb} trips=${r.trips}`);
    fs.writeFileSync(path.join(RAW, 'diag_straight.json'), JSON.stringify(arr, null, 1));
  }

  // ---------- emit shape features ----------
  const shapeFeats = [];
  let keptPts = 0;
  for (const [sid, coords] of shapeSimp) {
    const trs = shapeTrips.get(sid);
    // A shape can be shared by several train classes (e.g. a conventional train
    // running over a high-speed corridor). Emit one feature per class so the map
    // can hide fast classes without losing the conventional path, and vice versa.
    const byCls = new Map();
    for (const x of trs) {
      if (!byCls.has(x.cls)) byCls.set(x.cls, []);
      byCls.get(x.cls).push(x);
    }
    for (const cls of [...byCls.keys()].sort((a, b) => CLS_ORDER[a] - CLS_ORDER[b])) {
      const group = byCls.get(cls).slice().sort((a, b) => b.stops.length - a.stops.length);
      const nos = [];
      for (const x of group) {
        if (!nos.includes(x.no)) nos.push(x.no);
        if (nos.length >= 4) break;
      }
      keptPts += coords.length;
      shapeFeats.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: coords },
        properties: {
          sid,
          cls,
          no: group[0].no,
          nos: nos.join(','),
          n: group.length,
          est: 0,
        },
      });
    }
  }
  for (const e of estShapes.values()) {
    keptPts += e.coords.length;
    shapeFeats.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: e.coords },
      properties: {
        sid: e.sid,
        cls: e.cls,
        no: e.nos[0],
        nos: e.nos.join(','),
        n: e.n,
        est: 1,
      },
    });
  }
  // ---------- emit shapes: overview + 2° detail tiles ----------
  // The overview is a heavily simplified copy of every shape, small enough to
  // load on first paint. Detail tiles are split along a 2° grid and fetched
  // only when the viewport zooms in, so the browser never parses the full 24MB.
  const TILE = 2;
  const ORIG = [-180, -90];
  const tileKeyOf = (lon, lat) => `${Math.floor((lon - ORIG[0]) / TILE)}_${Math.floor((lat - ORIG[1]) / TILE)}`;

  const liteFeats = [];
  for (const f of shapeFeats) {
    const simp = rdp(f.geometry.coordinates, 0.03).map(([lon, lat]) => [+lon.toFixed(2), +lat.toFixed(2)]);
    // drop consecutive duplicates introduced by rounding
    const coords = [];
    for (const p of simp) {
      const q = coords[coords.length - 1];
      if (!q || q[0] !== p[0] || q[1] !== p[1]) coords.push(p);
    }
    if (coords.length < 2) continue;
    liteFeats.push({ ...f, geometry: { type: 'LineString', coordinates: coords } });
  }
  fs.writeFileSync(
    path.join(OUT, 'shapes-lite.geojson'),
    JSON.stringify({ type: 'FeatureCollection', features: liteFeats }),
  );

  const detailDir = path.join(OUT, 'shapes');
  fs.rmSync(detailDir, { recursive: true, force: true });
  fs.mkdirSync(detailDir, { recursive: true });
  const cellFeats = new Map();
  const sidCells = new Map();
  const pushPiece = (key, feat, coords) => {
    let arr = cellFeats.get(key);
    if (!arr) {
      arr = [];
      cellFeats.set(key, arr);
    }
    arr.push({ ...feat, geometry: { type: 'LineString', coordinates: coords } });
  };
  for (const f of shapeFeats) {
    const coords = f.geometry.coordinates;
    const sid = f.properties.sid;
    let runKey = tileKeyOf(coords[0][0], coords[0][1]);
    let run = [coords[0]];
    const keys = [];
    const flush = () => {
      if (run.length >= 2) {
        pushPiece(runKey, f, run);
        if (!keys.includes(runKey)) keys.push(runKey);
      }
    };
    for (let i = 1; i < coords.length; i++) {
      const p = coords[i];
      const k = tileKeyOf(p[0], p[1]);
      if (k === runKey) {
        run.push(p);
      } else {
        run.push(p); // shared boundary point closes the previous piece
        flush();
        runKey = k;
        run = [coords[i - 1], p];
      }
    }
    flush();
    if (!sidCells.has(sid)) sidCells.set(sid, keys);
  }
  let tileBytes = 0;
  for (const [key, feats] of cellFeats) {
    const text = JSON.stringify({ type: 'FeatureCollection', features: feats });
    tileBytes += text.length;
    fs.writeFileSync(path.join(detailDir, `${key}.json`), text);
  }
  const index = {
    tile: TILE,
    origin: ORIG,
    detailZoom: 5.5,
    cells: [...cellFeats.keys()].sort(),
    sid: Object.fromEntries(sidCells),
  };
  fs.writeFileSync(path.join(OUT, 'shapes-index.json'), JSON.stringify(index));
  fs.rmSync(path.join(OUT, 'shapes.geojson'), { force: true });
  console.log(
    'shapes out:',
    shapeFeats.length,
    'features,',
    keptPts,
    'pts,',
    cellFeats.size,
    'tiles, detail',
    (tileBytes / 1048576).toFixed(2),
    'MB, lite',
    (fs.statSync(path.join(OUT, 'shapes-lite.geojson')).size / 1048576).toFixed(2),
    'MB, t=',
    elapsed(),
    's',
  );

  // ---------- trips timetable ----------
  const outTrips = [];
  for (const tr of trips.values()) {
    if (!tr.stops.length) continue;
    const stopsOut = [];
    for (const [sid, arr, dep] of tr.stops) {
      if (!sidx.has(sid)) continue;
      stopsOut.push([sidx.get(sid), Math.trunc(arr), Math.trunc(dep)]);
    }
    if (stopsOut.length < 2) continue;
    outTrips.push({
      id: tr.id,
      no: tr.no,
      c: tr.cls,
      h: tr.headsign,
      s: tr.shape || '',
      k: calIdx.has(tr.service) ? calIdx.get(tr.service) : -1,
      st: stopsOut,
    });
  }
  outTrips.sort((x, y) => CLS_ORDER[x.c] - CLS_ORDER[y.c] || (x.no < y.no ? -1 : x.no > y.no ? 1 : 0));
  const timetable = {
    v: feed.feed_version || '',
    start: feed.feed_start_date || '',
    end: feed.feed_end_date || '',
    stations: used.map((s) => ({
      id: stops.get(s).id,
      name: stops.get(s).name,
      lon: round(stops.get(s).lon, 5),
      lat: round(stops.get(s).lat, 5),
    })),
    cal: calList.map((sid) => calendars.get(sid)),
    trips: outTrips,
  };
  fs.writeFileSync(path.join(OUT, 'trips.json'), JSON.stringify(timetable));
  console.log('trips out:', outTrips.length, 'size', (fs.statSync(path.join(OUT, 'trips.json')).size / 1048576).toFixed(2), 'MB');

  // ---------- line catalog ----------
  fs.writeFileSync(path.join(OUT, 'lines.json'), JSON.stringify(lineCatalog));
  console.log('line catalog:', lineCatalog.length, 'size', (fs.statSync(path.join(OUT, 'lines.json')).size / 1048576).toFixed(2), 'MB');

  // ---------- meta ----------
  const clsCounter = new Map();
  for (const tr of outTrips) clsCounter.set(tr.c, (clsCounter.get(tr.c) || 0) + 1);
  const now = new Date();
  const pad2 = (v) => String(v).padStart(2, '0');
  const builtAt = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const meta = {
    feed_version: feed.feed_version ?? null,
    start: feed.feed_start_date ?? null,
    end: feed.feed_end_date ?? null,
    built_at: builtAt,
    stations: stationFeats.length,
    shapes: shapeFeats.length,
    shapes_est: estShapes.size,
    shapes_est_trips: nEstTrips,
    shapes_pts: keptPts,
    trips: outTrips.length,
    classes: Object.fromEntries(clsCounter),
    line_catalog: lineCatalog.length,
    simplify_tol: SIMPLIFY_TOL,
    fixes: {
      upstream_trips: nPatched,
      midnight_arrivals: repair.arrDayOffset,
      terminus_departures: repair.terminusDep,
      shapes_rejected: nShapeRejected,
      borrowed_legs: nBorrowed,
    },
    attribution: [
      '时刻与车站数据：wensimehrp/chinese-railway-gtfs（CC BY 4.0）',
      '车站坐标：OpenStreetMap 贡献者（ODbL）',
      '底图：OpenFreeMap / OpenMapTiles / OpenStreetMap',
    ],
  };
  fs.writeFileSync(path.join(OUT, 'meta.json'), JSON.stringify(meta, null, 1));
  console.log('META', JSON.stringify(meta));
  console.log('done in', elapsed(), 's');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

export { main };
