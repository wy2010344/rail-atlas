import type { Dataset, DepEntry, LineStation, Meta, RailLine, Station, Timetable, TrainClass, Trip } from '../types';
import { ShapeStore, type ShapesIndex } from './shapes';

export const CLASS_KEYS: TrainClass[] = ['G', 'D', 'C', 'P'];

/** UI order: cheapest / conventional first, high-speed last. */
export const CLASS_UI_ORDER: TrainClass[] = ['P', 'C', 'D', 'G'];

/** Rough fare proxy used when the feed has no ticket price: P < C < D < G. */
export const CLASS_RANK: Record<TrainClass, number> = { P: 0, C: 1, D: 2, G: 3 };

export const CLASS_META: Record<TrainClass, { label: string; long: string; color: string }> = {
  G: { label: '高铁', long: '高速动车 G', color: '#ff5d5d' },
  D: { label: '动车', long: '动车组 D', color: '#ffa53b' },
  C: { label: '城际', long: '城际动车 C', color: '#35c5e8' },
  P: { label: '普速', long: '普速 Z/N/V（绿皮）', color: '#3bb273' },
};

export const DATA_BASE = `${import.meta.env.BASE_URL}data/`;

async function getJSON<T>(name: string): Promise<T> {
  const r = await fetch(DATA_BASE + name);
  if (!r.ok) throw new Error(`加载 ${name} 失败 (${r.status})`);
  return (await r.json()) as T;
}

export async function loadDataset(onProgress?: (msg: string, pct: number) => void): Promise<Dataset> {
  // Core data (~4MB) is enough for the first render. Shape geometry is tiled:
  // a small index ships with the core, the simplified overview is fetched in
  // the background, and detail tiles are loaded on demand by the map.
  onProgress?.('读取站点与时刻表…', 8);
  const [meta, stationsRaw, linesRaw, timetable, shapesIndex] = await Promise.all([
    getJSON<Meta>('meta.json'),
    getJSON<any>('stations.geojson'),
    getJSON<RailLine[]>('lines.json'),
    getJSON<Timetable>('trips.json'),
    getJSON<ShapesIndex>('shapes-index.json'),
  ]);
  onProgress?.('建立站点与车次索引…', 70);

  const trips: Trip[] = timetable.trips;
  const stations: Station[] = [];
  const stationById = new Map<string, Station>();
  const stationByIdx = new Map<number, Station>();
  const stationByName = new Map<string, Station>();

  const ttById = new Map(timetable.stations.map((s, i) => [s.id, { ...s, idx: i }]));

  for (const f of stationsRaw.features as any[]) {
    const p = f.properties;
    const [lon, lat] = f.geometry.coordinates as [number, number];
    const tt = ttById.get(p.id);
    const st: Station = {
      id: p.id,
      idx: tt ? tt.idx : -1,
      name: p.name,
      en: p.en || '',
      py: p.py || '',
      lon,
      lat,
      dep: p.dep,
      g: p.g,
      d: p.d,
      c: p.c,
      p: p.p,
      lvl: p.lvl,
      lines: p.lines || [],
    };
    stations.push(st);
    stationById.set(st.id, st);
    if (st.idx >= 0) stationByIdx.set(st.idx, st);
    if (!stationByName.has(st.name)) stationByName.set(st.name, st);
  }
  stations.sort((a, b) => b.dep - a.dep);

  const tripsByNo = new Map<string, number[]>();
  const tripsByShape = new Map<string, number[]>();
  const departuresByStop = new Map<number, DepEntry[]>();

  trips.forEach((t, ti) => {
    const noList = tripsByNo.get(t.no);
    if (noList) noList.push(ti);
    else tripsByNo.set(t.no, [ti]);
    if (t.s) {
      const shList = tripsByShape.get(t.s);
      if (shList) shList.push(ti);
      else tripsByShape.set(t.s, [ti]);
    }
    t.st.forEach(([stopIdx, arr, dep], pos) => {
      let list = departuresByStop.get(stopIdx);
      if (!list) {
        list = [];
        departuresByStop.set(stopIdx, list);
      }
      list.push({ t: ti, pos, arr, dep });
    });
  });

  const provinces = new Set<string>();
  for (const l of linesRaw) for (const p of l.provs) if (p) provinces.add(p);

  onProgress?.('完成', 100);

  const dataset: Dataset = {
    meta,
    stations,
    stationById,
    stationByIdx,
    stationByName,
    trips,
    tripsByNo,
    tripsByShape,
    departuresByStop,
    lines: linesRaw,
    provinces: Array.from(provinces).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')),
    calendars: timetable.cal,
    calSets: timetable.cal.map((c) => new Set(c)),
    shapes: new ShapeStore(shapesIndex),
  };

  // Fetch the simplified national overview once the browser is idle. The map
  // subscribes to the store, so lines appear without a reload.
  dataset.shapes.start();

  return dataset;
}

export function fmtTime(min: number): string {
  if (min == null || isNaN(min)) return '--:--';
  const d = Math.floor(min / 1440);
  const m = ((min % 1440) + 1440) % 1440;
  const hh = String(Math.floor(m / 60)).padStart(2, '0');
  const mm = String(m % 60).padStart(2, '0');
  if (d <= 0) return `${hh}:${mm}`;
  return `+${d} ${hh}:${mm}`;
}

export function fmtDuration(mins: number): string {
  if (mins == null || mins < 0) return '—';
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  if (h <= 0) return `${m} 分`;
  return `${h} 小时 ${m} 分`;
}

export function dateKeyOf(d: Date): string {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

/** Shift a YYYYMMDD key by whole days (local calendar). */
export function addDaysKey(key: string, days: number): string {
  const d = new Date(+key.slice(0, 4), +key.slice(4, 6) - 1, +key.slice(6, 8));
  d.setDate(d.getDate() + days);
  return dateKeyOf(d);
}

/**
 * Whether a trip operates on its own origin date. Trips without a calendar
 * entry (k < 0) are treated as running every day.
 */
export function tripRunsOnOrigin(ds: Dataset, trip: Trip, originKey: string): boolean {
  if (trip.k < 0) return true;
  return ds.calSets[trip.k]?.has(originKey) ?? false;
}

/** Whether a trip serves a stop at `minute` (trip clock) on calendar date `dayKey`. */
export function tripServesOn(ds: Dataset, trip: Trip, dayKey: string, minute: number): boolean {
  return tripRunsOnOrigin(ds, trip, addDaysKey(dayKey, -Math.floor(minute / 1440)));
}

export function fmtDate(d: string): string {
  if (!d || d.length !== 8) return d;
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
}

export function stationSearch(ds: Dataset, q: string, limit = 8): Station[] {
  const query = q.trim().toLowerCase();
  if (!query) return [];
  const scored: { s: Station; score: number }[] = [];
  for (const s of ds.stations) {
    let score = -1;
    const name = s.name.toLowerCase();
    if (name === query || s.id.toLowerCase() === query) score = 100;
    else if (name.startsWith(query)) score = 80;
    else if (name.includes(query)) score = 60;
    else if (s.py && s.py.toLowerCase().startsWith(query)) score = 50;
    else if (s.py && s.py.toLowerCase().includes(query)) score = 35;
    else if (s.en && s.en.toLowerCase().includes(query)) score = 30;
    if (score >= 0) scored.push({ s, score: score + Math.min(10, Math.log2(s.dep + 1)) });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((x) => x.s);
}

export function searchTrains(ds: Dataset, q: string, limit = 6): { no: string; tripIdx: number }[] {
  const query = q.trim().toUpperCase();
  if (!query) return [];
  const out: { no: string; tripIdx: number; score: number }[] = [];
  for (const [no, idxs] of ds.tripsByNo) {
    let score = -1;
    const up = no.toUpperCase();
    if (up === query) score = 100;
    else if (up.startsWith(query)) score = 70;
    else if (up.includes(query)) score = 40;
    if (score >= 0) out.push({ no, tripIdx: idxs[0], score });
  }
  out.sort((a, b) => b.score - a.score || a.no.localeCompare(b.no, 'zh-Hans-CN', { numeric: true }));
  return out.slice(0, limit).map(({ no, tripIdx }) => ({ no, tripIdx }));
}

export function searchLines(ds: Dataset, q: string, limit = 6): RailLine[] {
  const query = q.trim().toLowerCase();
  if (!query) return [];
  const scored: { l: RailLine; score: number }[] = [];
  for (const l of ds.lines) {
    const name = l.name.toLowerCase();
    let score = -1;
    if (name === query) score = 100;
    else if (name.startsWith(query)) score = 75;
    else if (name.includes(query)) score = 55;
    else if ((l.provs || []).some((p) => p.includes(query))) score = 25;
    if (score >= 0) scored.push({ l, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((x) => x.l);
}

export function lineStationIds(ds: Dataset, line: RailLine): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const s of line.stations) {
    const st = ds.stationByName.get(s.name);
    if (st && !seen.has(st.id)) {
      seen.add(st.id);
      ids.push(st.id);
    }
  }
  return ids;
}

export function tripDuration(trip: Trip): number {
  if (!trip.st.length) return 0;
  return trip.st[trip.st.length - 1][1] - trip.st[0][2];
}

export function tripCalendarText(ds: Dataset, trip: Trip): string {
  const cal = trip.k >= 0 ? ds.calendars[trip.k] : null;
  if (!cal || !cal.length) return '开行日期待定';
  return `${fmtDate(cal[0])} 至 ${fmtDate(cal[cal.length - 1])}（共 ${cal.length} 天）`;
}

export function stationCoord(ds: Dataset, stopIdx: number): [number, number] | null {
  const st = ds.stationByIdx.get(stopIdx);
  return st ? [st.lon, st.lat] : null;
}

export function lineSummary(line: RailLine): { km: string; first: string; last: string } {
  const first = line.stations[0];
  const last = line.stations[line.stations.length - 1];
  return {
    km: last?.km || '',
    first: first?.name || '',
    last: last?.name || '',
  };
}

export function stationClasses(st: Station): { c: TrainClass; n: number }[] {
  return [
    { c: 'G' as TrainClass, n: st.g },
    { c: 'D' as TrainClass, n: st.d },
    { c: 'C' as TrainClass, n: st.c },
    { c: 'P' as TrainClass, n: st.p },
  ].filter((x) => x.n > 0);
}

export function lineStationsForDisplay(line: RailLine): LineStation[] {
  return line.stations;
}
