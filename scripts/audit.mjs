#!/usr/bin/env node
/**
 * Read-only audit of the raw upstream GTFS feed (data/raw/output_gtfs.zip).
 * Detects upstream data errors that the build repairs or that local fixes target:
 *   - stop_times midnight arrivals shifted by +24h (arrival after departure)
 *   - terminus/origin arrival/departure inconsistencies
 *   - implausible inter-station speeds (> 350 km/h)
 *   - headsign != final stop
 *   - shape_id pairings that don't match the trip's first/last station / length
 *     (upstream shape_id collisions across routes)
 *   - shape_ids shared by trips in different parts of the country
 *   - local overlay coverage (scripts/upstream_fixes.json, station_coords.json)
 *
 * Usage: npm run audit  [-- --json]
 * Writes data/raw/audit_report.json. Exit code 1 only with --strict and errors.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readZipDirectory,
  readCsvObjects,
  iterShapes,
  toMinutes,
  distKm,
} from './build_data.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const RAW = path.join(ROOT, 'data', 'raw');
const ZIP = path.join(RAW, 'output_gtfs.zip');
const JSON_OUT = process.argv.includes('--json');
const STRICT = process.argv.includes('--strict');

const zipBuf = fs.readFileSync(ZIP);
const entries = readZipDirectory(zipBuf);
const t0 = Date.now();

// ---------- load ----------
const feed = readCsvObjects(zipBuf, entries, 'feed_info.txt')[0] || {};
const stops = new Map();
let badStopRows = 0;
for (const r of readCsvObjects(zipBuf, entries, 'stops.txt')) {
  const lat = parseFloat(r.stop_lat);
  const lon = parseFloat(r.stop_lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    badStopRows++;
    continue;
  }
  stops.set(r.stop_id, { id: r.stop_id, name: (r.stop_name || '').trim(), lat, lon, loc: r.location_type || '0' });
}

// apply the same local coordinate overrides as the build, so coordinate-caused
// speed anomalies are not reported as upstream errors
const coordOverrides = new Set();
const coordPath = path.join(ROOT, 'scripts', 'station_coords.json');
if (fs.existsSync(coordPath)) {
  const fixes = JSON.parse(fs.readFileSync(coordPath, 'utf8')).stations || {};
  for (const s of stops.values()) {
    const f = fixes[s.name];
    if (f) {
      s.lon = parseFloat(f.lon);
      s.lat = parseFloat(f.lat);
      coordOverrides.add(s.name);
    }
  }
}

const trips = new Map();
for (const r of readCsvObjects(zipBuf, entries, 'trips.txt')) {
  const no = ((r.trip_short_name || '') || '').trim();
  trips.set(r.trip_id, {
    id: r.trip_id,
    no,
    headsign: (r.trip_headsign || '').trim(),
    shape: r.shape_id || null,
    stops: [],
  });
}
for (const r of readCsvObjects(zipBuf, entries, 'stop_times.txt')) {
  const tr = trips.get(r.trip_id);
  if (!tr) continue;
  let seq = parseInt(r.stop_sequence, 10);
  if (!Number.isFinite(seq)) seq = 0;
  tr.stops.push([seq, r.stop_id, toMinutes(r.arrival_time), toMinutes(r.departure_time)]);
}
for (const tr of trips.values()) tr.stops.sort((a, b) => a[0] - b[0]);
console.log(`feed ${feed.feed_version} (${feed.feed_start_date}–${feed.feed_end_date}): ${trips.size} trips, ${stops.size} stops`);

// shape geometry: endpoints + polyline length only
const shapes = new Map();
console.log('reading shapes ...');
for (const [sid, pts] of iterShapes(zipBuf, entries)) {
  if (pts.length < 2) continue;
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += distKm(pts[i - 1], pts[i]);
  shapes.set(sid, { a: pts[0], b: pts[pts.length - 1], len, n: pts.length });
}

// ---------- checks ----------
const findings = {
  stopsWithoutValidCoords: badStopRows,
  times: { midnightArrival: [], terminusDepBeforeArr: 0, originArrNeDep: 0, remainingBackwards: [], headsignMismatch: [] },
  speed: [],
  shapes: { noShape: 0, missingGeometry: 0, endpointMismatch: [], lengthRatio: [], collisions: [] },
  fixes: { trips: [], stationCoords: coordOverrides.size },
};

const round1 = (x) => Math.round(x * 10) / 10;
const speedKmh = (a, b, departA, arriveB) => {
  const dt = arriveB - departA;
  if (!(dt > 0)) return null;
  return (distKm(a, b) / dt) * 60;
};

for (const tr of trips.values()) {
  // clean rows (matches build stage 1: drop stops not in stops.txt)
  const rows = [];
  for (const [, sid, arr, dep] of tr.stops) {
    const s = stops.get(sid);
    if (!s) continue;
    rows.push({ s, arr: arr !== null ? arr : dep, dep: dep !== null ? dep : arr });
  }
  if (!rows.length) continue;

  if (tr.headsign && rows[rows.length - 1].s.name !== tr.headsign) {
    if (findings.times.headsignMismatch.length < 30) {
      findings.times.headsignMismatch.push(`${tr.no}: headsign ${tr.headsign} != last stop ${rows[rows.length - 1].s.name}`);
    }
  }

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.arr == null || r.dep == null) continue;
    if (i === 0 && r.arr !== r.dep) findings.times.originArrNeDep++;
    if (i === rows.length - 1 && r.dep < r.arr) findings.times.terminusDepBeforeArr++;
    if (i > 0 && i < rows.length - 1 && r.arr > r.dep) {
      const days = Math.floor((r.arr - r.dep) / 1440) + 1;
      if (findings.times.midnightArrival.length < 30) {
        findings.times.midnightArrival.push(`${tr.no} ${r.s.name}: arr ${fmt(r.arr)} > dep ${fmt(r.dep)} (+${days}d?)`);
      }
      let a = r.arr;
      while (a > r.dep) a -= 1440;
      r.arr = a;
    }
    if (i > 0) {
      const p = rows[i - 1];
      if (p.dep != null && r.arr != null && r.arr < p.dep - 1e-6) {
        if (findings.times.remainingBackwards.length < 30) {
          findings.times.remainingBackwards.push(`${tr.no} ${p.s.name}→${r.s.name}: ${fmt(p.dep)}→${fmt(r.arr)}`);
        }
      }
    }
  }
  for (let i = 1; i < rows.length; i++) {
    const p = rows[i - 1];
    const r = rows[i];
    const v = speedKmh(p.s, r.s, p.dep, r.arr);
    if (v !== null && v > 350) {
      findings.speed.push({
        v: round1(v),
        no: tr.no,
        from: p.s.name,
        to: r.s.name,
        km: round1(distKm(p.s, r.s)),
        min: round1(r.arr - p.dep),
      });
    }
  }
}
findings.times.midnightArrivalCount = 0; // filled below with exact counts
findings.times.midnightArrivalCount = countMidnight(trips);
findings.speed.sort((a, b) => b.v - a.v);
findings.speed = findings.speed.slice(0, 60);

// shape checks
const shapeStartPlaces = new Map(); // sid -> [{no, first}]
for (const tr of trips.values()) {
  if (!tr.shape) {
    findings.shapes.noShape++;
    continue;
  }
  const sh = shapes.get(tr.shape);
  if (!sh) {
    findings.shapes.missingGeometry++;
    continue;
  }
  const rows = tr.stops.map(([, sid]) => stops.get(sid)).filter(Boolean);
  if (rows.length < 2) continue;
  const first = rows[0];
  const last = rows[rows.length - 1];
  const p0 = [first.lon, first.lat];
  const p1 = [last.lon, last.lat];
  const d0 = Math.min(distKm(p0, sh.a), distKm(p0, sh.b));
  const d1 = Math.min(distKm(p1, sh.a), distKm(p1, sh.b));
  let via = 0;
  for (let i = 1; i < rows.length; i++) via += distKm([rows[i - 1].lon, rows[i - 1].lat], [rows[i].lon, rows[i].lat]);
  let bad = false;
  if (Math.max(d0, d1) > 25) {
    bad = true;
    findings.shapes.endpointMismatch.push({ no: tr.no, shape: tr.shape, first: first.name, last: last.name, km: round1(Math.max(d0, d1)) });
  } else if (via > 50 && (sh.len / via > 3 || sh.len / via < 0.5)) {
    bad = true;
    findings.shapes.lengthRatio.push({ no: tr.no, shape: tr.shape, ratio: round1(sh.len / via), km: round1(sh.len) });
  }
  if (bad) {
    tr.shapeBad = true;
  }
  if (!shapeStartPlaces.has(tr.shape)) shapeStartPlaces.set(tr.shape, []);
  shapeStartPlaces.get(tr.shape).push({ no: tr.no, p: p0 });
}
findings.shapes.endpointMismatch.sort((a, b) => b.km - a.km);
findings.shapes.lengthRatio.sort((a, b) => Math.max(b.ratio, 1 / b.ratio) - Math.max(a.ratio, 1 / a.ratio));
{
  const cols = [];
  for (const [sid, arr] of shapeStartPlaces) {
    if (arr.length < 2) continue;
    let md = 0;
    for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) md = Math.max(md, distKm(arr[i].p, arr[j].p));
    if (md > 200) cols.push({ shape: sid, trips: arr.length, maxKm: round1(md), sample: arr.slice(0, 4).map((x) => x.no) });
  }
  cols.sort((a, b) => b.maxKm - a.maxKm);
  findings.shapes.collisions = cols;
}

// local overlays
const fixesPath = path.join(ROOT, 'scripts', 'upstream_fixes.json');
if (fs.existsSync(fixesPath)) {
  const fixes = JSON.parse(fs.readFileSync(fixesPath, 'utf8')).trips || {};
  const byNo = new Map();
  for (const tr of trips.values()) if (!byNo.has(tr.no)) byNo.set(tr.no, tr);
  for (const [no, fix] of Object.entries(fixes)) {
    const tr = byNo.get(no);
    const last = tr ? tr.stops.map(([, sid]) => stops.get(sid)).filter(Boolean).pop() : null;
    findings.fixes.trips.push({
      no,
      present: !!tr,
      upstreamHeadsign: tr ? tr.headsign : null,
      upstreamLastStop: last ? last.name : null,
      patchedHeadsign: fix.headsign || (fix.stops && fix.stops[fix.stops.length - 1][0]) || null,
      upstreamLooksWrong: !!tr && !!last && last.name !== (fix.headsign || fix.stops?.[fix.stops.length - 1]?.[0] || last.name),
    });
  }
}

function countMidnight(trs) {
  let n = 0;
  for (const tr of trs.values()) {
    const rs = tr.stops;
    for (let i = 1; i < rs.length - 1; i++) {
      const arr = rs[i][2];
      const dep = rs[i][3];
      if (arr != null && dep != null && arr > dep) n++;
    }
  }
  return n;
}
function fmt(m) {
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

// ---------- report ----------
const r = findings;
const summary = {
  at: new Date().toISOString(),
  feed: { version: feed.feed_version, start: feed.feed_start_date, end: feed.feed_end_date },
  trips: trips.size,
  stops: stops.size,
  stopsWithoutValidCoords: r.stopsWithoutValidCoords,
  time: {
    midnightArrivalOffsets: r.times.midnightArrivalCount,
    terminusDepBeforeArr: r.times.terminusDepBeforeArr,
    originArrNeDep: r.times.originArrNeDep,
    remainingBackwards: r.times.remainingBackwards.length,
    headsignMismatch: r.times.headsignMismatch.length,
  },
  speedOver350: r.speed.length,
  shapes: {
    tripsWithoutShape: r.shapes.noShape,
    missingGeometry: r.shapes.missingGeometry,
    endpointMismatch: r.shapes.endpointMismatch.length,
    lengthRatio: r.shapes.lengthRatio.length,
    sharedShapeCollisions: r.shapes.collisions.length,
  },
  localFixes: { trips: r.fixes.trips.length, stationCoords: r.fixes.stationCoords },
};
const report = { summary, findings };
fs.writeFileSync(path.join(RAW, 'audit_report.json'), JSON.stringify(report, null, 1));

if (JSON_OUT) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log('\n=== upstream audit summary ===');
  console.log(`time: +24h midnight arrivals ${summary.time.midnightArrivalOffsets}, terminus dep<arr ${summary.time.terminusDepBeforeArr}, origin arr!=dep ${summary.time.originArrNeDep}, remaining backwards ${summary.time.remainingBackwards}, headsign mismatch ${summary.time.headsignMismatch}`);
  console.log(`speed > 350 km/h: ${summary.speedOver350}`);
  console.log(`shapes: no shape ${summary.shapes.tripsWithoutShape}, missing geometry ${summary.shapes.missingGeometry}, endpoint mismatch ${summary.shapes.endpointMismatch}, length ratio ${summary.shapes.lengthRatio}, shared collisions ${summary.shapes.sharedShapeCollisions}`);
  console.log(`local fixes: trips ${summary.localFixes.trips}, station coords ${summary.localFixes.stationCoords}`);
  const show = (title, arr) => {
    if (!arr.length) return;
    console.log(`\n-- ${title} (${arr.length}) --`);
    for (const x of arr.slice(0, 8)) console.log('  ' + (typeof x === 'string' ? x : JSON.stringify(x)));
  };
  show('speed > 350 km/h', r.speed.slice(0, 8).map((x) => `${x.v} km/h ${x.no} ${x.from}→${x.to} ${x.km}km/${x.min}min`));
  show('shape endpoint mismatch', r.shapes.endpointMismatch.slice(0, 8));
  show('shape length ratio', r.shapes.lengthRatio.slice(0, 8));
  show('shared shape collisions', r.shapes.collisions.slice(0, 8));
  show('remaining backwards', r.times.remainingBackwards);
  show('headsign mismatch', r.times.headsignMismatch);
  console.log('\nlocal trip fixes:');
  for (const f of r.fixes.trips) {
    console.log(`  ${f.no}: upstream ${f.upstreamHeadsign || '?'} (last ${f.upstreamLastStop || '?'}) -> ${f.patchedHeadsign}${f.upstreamLooksWrong ? '  [needs fix]' : '  [upstream ok]'}`);
  }
  console.log(`\nreport: data/raw/audit_report.json  (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}

const errors =
  summary.time.remainingBackwards + summary.speedOver350 + summary.time.headsignMismatch;
if (STRICT && errors > 0) process.exit(1);
