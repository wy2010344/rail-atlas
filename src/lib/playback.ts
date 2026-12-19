import type { Dataset, Trip } from '../types';

/** Great-circle distance in km between two [lon, lat] points. */
export function haversine(a: number[], b: number[]): number {
  const R = 6371;
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
}

export interface PlaybackProfile {
  coords: number[][];
  /** cumulative distance (km) at each vertex */
  cum: number[];
  /** distance along the line for each stop */
  stopPos: number[];
  total: number;
}

/**
 * Map each stop of the trip to the nearest vertex on its shape so the train
 * can be animated along the track rather than straight between stations.
 */
export function buildProfile(ds: Dataset, trip: Trip, geometry: any): PlaybackProfile | null {
  const coords: number[][] = geometry?.coordinates;
  if (!coords || coords.length < 2) return null;
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversine(coords[i - 1], coords[i]));
  const stopPos: number[] = [];
  for (const [idx] of trip.st) {
    const st = ds.stationByIdx.get(idx);
    if (!st) {
      stopPos.push(stopPos.length ? stopPos[stopPos.length - 1] : 0);
      continue;
    }
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < coords.length; i++) {
      const d = haversine(coords[i], [st.lon, st.lat]);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    stopPos.push(cum[best]);
  }
  return { coords, cum, stopPos, total: cum[cum.length - 1] };
}

export interface PlaybackPosition {
  lon: number;
  lat: number;
  /** index of the next stop (or last stop when finished) */
  nextStop: number;
  /** 'waiting' = before departure, 'run' = moving, 'done' = arrived */
  phase: 'waiting' | 'run' | 'done';
}

function pointAtDistance(p: PlaybackProfile, d: number): [number, number] {
  const { coords, cum, total } = p;
  if (d <= 0) return [coords[0][0], coords[0][1]];
  if (d >= total) {
    const last = coords[coords.length - 1];
    return [last[0], last[1]];
  }
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= d) lo = mid;
    else hi = mid;
  }
  const span = cum[hi] - cum[lo];
  const f = span > 0 ? (d - cum[lo]) / span : 0;
  const a = coords[lo];
  const b = coords[hi];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

/**
 * Position of the train at `minute` (minutes on the trip clock, same units as
 * `trip.st`). Uses the profile when the stop order follows the shape; otherwise
 * (e.g. a shape drawn in the opposite direction) interpolates station to station.
 */
export function positionAt(ds: Dataset, trip: Trip, profile: PlaybackProfile | null, minute: number): PlaybackPosition | null {
  const stops = trip.st;
  if (!stops.length) return null;
  const firstDep = stops[0][2];
  const lastArr = stops[stops.length - 1][1];
  if (minute <= firstDep) {
    const p = profile ? pointAtDistance(profile, 0) : null;
    if (p) return { lon: p[0], lat: p[1], nextStop: 1, phase: 'waiting' };
    const st = ds.stationByIdx.get(stops[0][0]);
    return st ? { lon: st.lon, lat: st.lat, nextStop: 1, phase: 'waiting' } : null;
  }
  if (minute >= lastArr) {
    const p = profile ? pointAtDistance(profile, profile.total) : null;
    if (p) return { lon: p[0], lat: p[1], nextStop: stops.length - 1, phase: 'done' };
    const st = ds.stationByIdx.get(stops[stops.length - 1][0]);
    return st ? { lon: st.lon, lat: st.lat, nextStop: stops.length - 1, phase: 'done' } : null;
  }

  // locate the leg we are on
  let leg = 0;
  for (let i = 0; i < stops.length - 1; i++) {
    if (minute >= stops[i][2] && minute <= stops[i + 1][1]) {
      leg = i;
      break;
    }
  }
  const dep = stops[leg][2];
  const arr = stops[leg + 1][1];
  const nextStop = leg + 1;
  if (minute <= dep || arr <= dep) {
    // dwelling at station `leg`
    const st = ds.stationByIdx.get(stops[leg][0]);
    if (profile) {
      const p = pointAtDistance(profile, profile.stopPos[leg]);
      return { lon: p[0], lat: p[1], nextStop, phase: 'waiting' };
    }
    return st ? { lon: st.lon, lat: st.lat, nextStop, phase: 'waiting' } : null;
  }

  const f = (minute - dep) / (arr - dep);
  if (profile && profile.stopPos[nextStop] > profile.stopPos[leg]) {
    const d = profile.stopPos[leg] + f * (profile.stopPos[nextStop] - profile.stopPos[leg]);
    const p = pointAtDistance(profile, d);
    return { lon: p[0], lat: p[1], nextStop, phase: 'run' };
  }
  const a = ds.stationByIdx.get(stops[leg][0]);
  const b = ds.stationByIdx.get(stops[nextStop][0]);
  if (!a || !b) return null;
  return { lon: a.lon + (b.lon - a.lon) * f, lat: a.lat + (b.lat - a.lat) * f, nextStop, phase: 'run' };
}
