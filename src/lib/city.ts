/**
 * Same-city station groups used for cross-station transfers.
 *
 * The feed has no reliable city field on stations (the `city` value in the
 * line catalogue is the managing railway bureau, e.g. 重庆北 → 成都), so we
 * derive groups from station names plus geography: stations sharing the first
 * two characters of their name and lying within CITY_RADIUS_KM are treated as
 * one city. This covers 北京西/北京南/北京丰台, 上海虹桥/上海, 成都东/成都龙泉驿,
 * 广州南/广州东, etc. without merging neighbouring cities with different names.
 */
import type { Dataset } from '../types';
import { haversine } from './playback';

const CITY_RADIUS_KM = 50;
/** Cross-station transfer reserve: 12 min baseline + ~1.5 min per km, capped. */
const MAX_CHANGE_MIN = 90;

interface CityGroups {
  groups: Map<number, number[]>;
  rootOf: Map<number, number>;
}
const groupCache = new WeakMap<Dataset, CityGroups>();

export interface StationChange {
  fromIdx: number;
  toIdx: number;
  km: number;
  minutes: number;
}

/** Minutes needed to move between two stations; 0 for the same station. */
export function changeBetween(ds: Dataset, fromIdx: number, toIdx: number): StationChange | null {
  if (fromIdx === toIdx) return null;
  const a = ds.stationByIdx.get(fromIdx);
  const b = ds.stationByIdx.get(toIdx);
  if (!a || !b) return null;
  const km = haversine([a.lon, a.lat], [b.lon, b.lat]);
  if (km > CITY_RADIUS_KM) return null;
  return { fromIdx, toIdx, km, minutes: Math.min(MAX_CHANGE_MIN, Math.round(12 + km / 0.7)) };
}

function buildGroups(ds: Dataset): CityGroups {
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r) ?? r;
    while (parent.get(x) !== r) {
      const next = parent.get(x) ?? r;
      parent.set(x, r);
      x = next;
    }
    return r;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  const byPrefix = new Map<string, { idx: number; lon: number; lat: number }[]>();
  for (const st of ds.stations) {
    if (st.idx < 0 || st.name.length < 2) continue;
    parent.set(st.idx, st.idx);
    const key = st.name.slice(0, 2);
    const list = byPrefix.get(key);
    const item = { idx: st.idx, lon: st.lon, lat: st.lat };
    if (list) list.push(item);
    else byPrefix.set(key, [item]);
  }
  for (const list of byPrefix.values()) {
    if (list.length < 2 || list.length > 120) continue;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        if (haversine([a.lon, a.lat], [b.lon, b.lat]) <= CITY_RADIUS_KM) union(a.idx, b.idx);
      }
    }
  }

  const groups = new Map<number, number[]>();
  const rootOf = new Map<number, number>();
  for (const idx of parent.keys()) {
    const root = find(idx);
    rootOf.set(idx, root);
    const list = groups.get(root);
    if (list) list.push(idx);
    else groups.set(root, [idx]);
  }
  return { groups, rootOf };
}

/** All stations of the same city as `idx`, including `idx` itself. */
export function cityNeighbors(ds: Dataset, idx: number): number[] {
  let city = groupCache.get(ds);
  if (!city) {
    city = buildGroups(ds);
    groupCache.set(ds, city);
  }
  const root = city.rootOf.get(idx);
  return root != null ? city.groups.get(root) ?? [idx] : [idx];
}
