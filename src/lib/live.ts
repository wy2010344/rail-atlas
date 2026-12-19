/**
 * "Trains running right now" engine.
 *
 * Given a local calendar day and a minute of that day (0..1439), it returns
 * one point per train instance that is between its origin departure and its
 * final arrival, positioned along the simplified overview geometry
 * (`shapes-lite.geojson`) — the same profile/interpolation logic used by the
 * train playback, so dots sit on the track instead of jumping station to
 * station. Station-to-station interpolation is the fallback when the overview
 * has not loaded yet or a trip's shape is unusable.
 */
import type { Dataset, Trip, TrainClass } from '../types';
import { addDaysKey, tripRunsOnOrigin } from './data';
import { haversine, positionAt, type PlaybackProfile } from './playback';

export interface LiveTrain {
  tripIdx: number;
  cls: TrainClass;
  no: string;
  lon: number;
  lat: number;
}

interface ShapeGeo {
  coords: number[][];
  cum: number[];
}

/** Longest trips in the feed span about three days, so look back that far. */
const MAX_DAYS_BACK = 3;
/** Vertices to scan forward from the previous stop when snapping a stop to the shape. */
const STOP_SEARCH_WINDOW = 60;

function buildProfile(ds: Dataset, trip: Trip, geo: ShapeGeo): PlaybackProfile | null {
  const n = geo.coords.length;
  if (n < 2) return null;
  let coords = geo.coords;
  let cum = geo.cum;
  const total = cum[n - 1];

  // Some upstream shapes are digitised opposite to the trip direction; walking
  // them backwards keeps stop distances increasing, which playback relies on.
  const firstSt = ds.stationByIdx.get(trip.st[0][0]);
  const lastSt = ds.stationByIdx.get(trip.st[trip.st.length - 1][0]);
  if (firstSt && lastSt) {
    const head = [firstSt.lon, firstSt.lat];
    const tail = [lastSt.lon, lastSt.lat];
    const forward = haversine(coords[0], head) + haversine(coords[n - 1], tail);
    const backward = haversine(coords[0], tail) + haversine(coords[n - 1], head);
    if (backward + 1 < forward) {
      coords = coords.slice().reverse();
      cum = new Array<number>(n);
      for (let i = 0; i < n; i++) cum[i] = total - geo.cum[n - 1 - i];
    }
  }

  // Snap stops to the nearest vertex, walking forward with a bounded window
  // (stops and shape vertices are both ordered along the route). If a stop is
  // far from that window, fall back to a full scan for it.
  const stopPos: number[] = [];
  let ptr = 0;
  for (const [idx] of trip.st) {
    const st = ds.stationByIdx.get(idx);
    if (!st) {
      stopPos.push(stopPos.length ? stopPos[stopPos.length - 1] : 0);
      continue;
    }
    const target = [st.lon, st.lat];
    let best = ptr;
    let bestD = Infinity;
    const end = Math.min(n - 1, ptr + STOP_SEARCH_WINDOW);
    for (let i = ptr; i <= end; i++) {
      const d = haversine(coords[i], target);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (bestD > 25) {
      for (let i = 0; i < n; i++) {
        const d = haversine(coords[i], target);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
    }
    ptr = best;
    stopPos.push(cum[best]);
  }

  return { coords, cum, stopPos, total };
}

export class LiveEngine {
  private readonly ds: Dataset;
  private liteRef: any = null;
  private sidGeo: Map<string, ShapeGeo> | null = null;
  private readonly profiles = new Map<number, PlaybackProfile | null>();

  constructor(ds: Dataset) {
    this.ds = ds;
  }

  /** Rebuild the geometry lookup when the overview layer (re)arrives. */
  private syncLite() {
    const lite = this.ds.shapes.liteFC();
    if (lite === this.liteRef) return;
    this.liteRef = lite;
    this.sidGeo = null;
    this.profiles.clear();
    const feats = lite?.features as any[] | undefined;
    if (!feats?.length) return;
    const map = new Map<string, ShapeGeo>();
    for (const f of feats) {
      const sid = f?.properties?.sid;
      const coords = f?.geometry?.type === 'LineString' ? (f.geometry.coordinates as number[][]) : null;
      if (!sid || !coords || coords.length < 2 || map.has(sid)) continue;
      const cum = [0];
      for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversine(coords[i - 1], coords[i]));
      map.set(sid, { coords, cum });
    }
    this.sidGeo = map;
  }

  private profileFor(tripIdx: number): PlaybackProfile | null {
    if (this.profiles.has(tripIdx)) return this.profiles.get(tripIdx) ?? null;
    const trip = this.ds.trips[tripIdx];
    const geo = trip?.s && this.sidGeo ? this.sidGeo.get(trip.s) : null;
    const prof = geo && trip ? buildProfile(this.ds, trip, geo) : null;
    this.profiles.set(tripIdx, prof);
    return prof;
  }

  /**
   * Every train instance in motion at `minuteOfDay` (local time) on the
   * calendar day `dayKey` (YYYYMMDD). Trains that started on earlier days and
   * are still running (overnight / multi-day services) are included.
   */
  positions(dayKey: string, minuteOfDay: number): LiveTrain[] {
    this.syncLite();
    const ds = this.ds;
    const T = Math.max(0, Math.min(1439, Math.floor(minuteOfDay)));
    const originKeys = [dayKey];
    for (let d = 1; d <= MAX_DAYS_BACK; d++) originKeys.push(addDaysKey(dayKey, -d));

    const out: LiveTrain[] = [];
    for (let i = 0; i < ds.trips.length; i++) {
      const trip = ds.trips[i];
      const stops = trip.st;
      if (!stops.length) continue;
      const firstDep = stops[0][2];
      const lastArr = stops[stops.length - 1][1];
      for (let d = 0; d <= MAX_DAYS_BACK; d++) {
        const tm = T + d * 1440;
        if (tm < firstDep || tm > lastArr) continue;
        if (!tripRunsOnOrigin(ds, trip, originKeys[d])) continue;
        const pos = positionAt(ds, trip, this.profileFor(i), tm);
        if (pos) out.push({ tripIdx: i, cls: trip.c, no: trip.no, lon: pos.lon, lat: pos.lat });
      }
    }
    return out;
  }
}
