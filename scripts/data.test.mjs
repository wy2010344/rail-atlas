// Integrity checks for the generated dataset (public/data). Runs in CI after
// `npm run data` and locally with `npm test`; catches regressions in the build
// pipeline without needing a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.join(process.cwd(), 'public', 'data');
const readJSON = (p) => JSON.parse(fs.readFileSync(path.join(OUT, p), 'utf8'));

const meta = readJSON('meta.json');
const timetable = readJSON('trips.json');
const stations = readJSON('stations.geojson');
const index = readJSON('shapes-index.json');
const lite = readJSON('shapes-lite.geojson');

const trips = timetable.trips;
const cal = timetable.cal;
const features = stations.features;

test('meta counts match the emitted files', () => {
  assert.equal(trips.length, meta.trips);
  assert.equal(features.length, meta.stations);
  assert.equal(lite.features.length, meta.shapes);
  assert.equal(index.tile, 2);
  assert.ok(Array.isArray(index.cells) && index.cells.length > 0);
});

test('stations have valid, unique ids and plausible coordinates', () => {
  const ids = new Set();
  for (const f of features) {
    const p = f.properties;
    assert.ok(p.id && !ids.has(p.id), `duplicate station id ${p.id}`);
    ids.add(p.id);
    const [lon, lat] = f.geometry.coordinates;
    assert.ok(lon > 73 && lon < 136 && lat > 17 && lat < 54, `station ${p.name} out of range`);
  }
});

test('every trip has monotonic stop times and valid station references', () => {
  const byIdx = new Map(timetable.stations.map((s, i) => [i, s]));
  let backwards = 0;
  let negativeDwell = 0;
  for (const tr of trips) {
    assert.ok(tr.st.length >= 2, `trip ${tr.no} has fewer than 2 stops`);
    for (let i = 0; i < tr.st.length; i++) {
      const [stopIdx, arr, dep] = tr.st[i];
      assert.ok(byIdx.has(stopIdx), `trip ${tr.no} references unknown stop index ${stopIdx}`);
      if (dep < arr) negativeDwell++;
      if (i > 0 && arr < tr.st[i - 1][2]) backwards++;
    }
  }
  assert.equal(backwards, 0, 'trips with backwards times');
  assert.equal(negativeDwell, 0, 'stops where departure is before arrival');
});

test('every trip calendar index is valid and calendars are well-formed', () => {
  for (const c of cal) {
    assert.ok(c.length > 0, 'empty calendar');
    for (let i = 0; i < c.length; i++) {
      assert.match(c[i], /^\d{8}$/);
      if (i > 0) assert.ok(c[i] > c[i - 1], 'calendar dates must be sorted');
    }
  }
  for (const tr of trips) {
    assert.ok(tr.k === -1 || (tr.k >= 0 && tr.k < cal.length), `trip ${tr.no} bad calendar index ${tr.k}`);
  }
});

test('every trip shape is indexed and present in its tiles', () => {
  const tileSids = new Set();
  for (const key of index.cells) {
    const file = path.join(OUT, 'shapes', `${key}.json`);
    assert.ok(fs.existsSync(file), `missing tile ${key}`);
    const fc = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(fc.features.length > 0, `empty tile ${key}`);
    for (const f of fc.features) {
      const sid = f.properties.sid;
      tileSids.add(sid);
      assert.ok(Array.isArray(f.geometry.coordinates) && f.geometry.coordinates.length >= 2, `bad geometry in ${key}`);
      assert.ok(f.properties.cls && typeof f.properties.n === 'number');
    }
  }
  for (const f of lite.features) {
    const sid = f.properties.sid;
    assert.ok(index.sid[sid], `overview shape ${sid} missing from index`);
    assert.ok(tileSids.has(sid), `overview shape ${sid} missing from detail tiles`);
    assert.ok(f.geometry.coordinates.length >= 2, `overview shape ${sid} has bad geometry`);
  }
  let missing = 0;
  for (const tr of trips) {
    if (!tr.s) continue;
    if (!index.sid[tr.s] || !tileSids.has(tr.s)) missing++;
  }
  assert.equal(missing, 0, 'trips referencing shapes without geometry');
});

test('tile index only lists tiles that exist and every sid maps to real cells', () => {
  const cellSet = new Set(index.cells);
  for (const [sid, cells] of Object.entries(index.sid)) {
    assert.ok(cells.length > 0, `shape ${sid} has no cells`);
    for (const key of cells) assert.ok(cellSet.has(key), `shape ${sid} points at missing cell ${key}`);
  }
});
