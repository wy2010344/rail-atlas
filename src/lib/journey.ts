import type { Dataset, TrainClass } from '../types';
import { CLASS_RANK, addDaysKey, tripRunsOnOrigin, tripServesOn } from './data';
import { changeBetween, cityNeighbors, type StationChange } from './city';

export type JourneyPref = 'cheap' | 'fast';

/** Price proxy weight: one extra "expensive" leg outweighs any plausible duration saving. */
const CLASS_PENALTY = 100000;

function legCost(c: TrainClass): number {
  return CLASS_RANK[c];
}

export interface Leg {
  tripIdx: number;
  no: string;
  c: TrainClass;
  fromIdx: number;
  toIdx: number;
  fromPos: number;
  toPos: number;
  dep: number;
  arr: number;
  dur: number;
}

export interface TransferPlan {
  leg1: Leg;
  leg2: Leg;
  hubIdx: number;
  /** Set when the second leg leaves from another station in the same city. */
  change: StationChange | null;
  wait: number;
  total: number;
}

export interface JourneyResult {
  direct: Leg[];
  transfers: TransferPlan[];
}

const MIN_WAIT = 12; // minutes, shortest plausible same-station transfer
const MAX_WAIT = 360; // minutes, cap transfer waiting

function findAfter(ds: Dataset, depIdx: number, targetIdx: number, dayKey?: string): Leg[] {
  const out: Leg[] = [];
  const entries = ds.departuresByStop.get(depIdx) || [];
  for (const e of entries) {
    const trip = ds.trips[e.t];
    if (dayKey && !tripServesOn(ds, trip, dayKey, e.dep)) continue;
    for (let pos = e.pos + 1; pos < trip.st.length; pos++) {
      const s = trip.st[pos];
      if (s[0] === targetIdx) {
        const dep = e.dep;
        const arr = s[1];
        out.push({
          tripIdx: e.t,
          no: trip.no,
          c: trip.c,
          fromIdx: depIdx,
          toIdx: targetIdx,
          fromPos: e.pos,
          toPos: pos,
          dep,
          arr,
          dur: arr - dep,
        });
        break;
      }
    }
  }
  return out;
}

export function planJourney(
  ds: Dataset,
  fromIdx: number,
  toIdx: number,
  pref: JourneyPref = 'cheap',
  dayKey?: string,
): JourneyResult {
  if (fromIdx === toIdx || fromIdx == null || toIdx == null) return { direct: [], transfers: [] };

  // ---------- direct ----------
  const directAll = findAfter(ds, fromIdx, toIdx, dayKey);
  if (pref === 'cheap') {
    // cheapest class first (P → C → D → G), then by departure time
    directAll.sort((a, b) => legCost(a.c) - legCost(b.c) || a.dep - b.dep || a.dur - b.dur);
  } else {
    directAll.sort((a, b) => a.dep - b.dep || a.dur - b.dur);
  }
  const seenDirect = new Set<string>();
  const direct: Leg[] = [];
  for (const l of directAll) {
    const key = `${l.no}|${l.dep}|${l.arr}`;
    if (seenDirect.has(key)) continue;
    seenDirect.add(key);
    direct.push(l);
  }

  // ---------- one transfer ----------
  // Destinations heading to toIdx: for every trip calling at toIdx, record
  // each earlier stop as a boarding candidate. The first leg may arrive at a
  // different station of the same city (北京西 → 北京南, 成都东 → 成都龙泉驿…).
  interface Cand {
    t: number;
    fromPos: number;
    dep: number;
    arr: number; // arrival at destination
    toPos: number;
  }
  const destByBoard = new Map<number, Cand[]>();
  const toEntries = ds.departuresByStop.get(toIdx) || [];
  for (const eB of toEntries) {
    const trip = ds.trips[eB.t];
    for (let i = 0; i < eB.pos; i++) {
      const board = trip.st[i][0];
      if (board === fromIdx || board === toIdx) continue;
      let arr = destByBoard.get(board);
      if (!arr) {
        arr = [];
        destByBoard.set(board, arr);
      }
      arr.push({ t: eB.t, fromPos: i, dep: trip.st[i][2], arr: eB.arr, toPos: eB.pos });
    }
  }
  // keep only a spread of departures per boarding station to bound the search
  for (const [board, arr] of destByBoard) {
    if (arr.length > 14) {
      arr.sort((a, b) => a.dep - b.dep);
      const step = arr.length / 14;
      const thinned: Cand[] = [];
      for (let i = 0; i < 14; i++) thinned.push(arr[Math.floor(i * step)]);
      destByBoard.set(board, thinned);
    }
  }

  const bestByHub = new Map<number, TransferPlan>();
  const hubScore = new Map<number, number>();
  const scoreOf = (plan: TransferPlan) =>
    pref === 'cheap' ? (legCost(plan.leg1.c) + legCost(plan.leg2.c)) * CLASS_PENALTY + plan.total : plan.total;
  const entriesA = ds.departuresByStop.get(fromIdx) || [];
  for (const eA of entriesA) {
    const tripA = ds.trips[eA.t];
    if (dayKey && !tripServesOn(ds, tripA, dayKey, eA.dep)) continue;
    for (let j = eA.pos + 1; j < tripA.st.length; j++) {
      const hub = tripA.st[j][0];
      if (hub === toIdx) continue;
      const arrHub = tripA.st[j][1];
      const depA = eA.dep;
      if (arrHub < depA) continue;
      for (const board of cityNeighbors(ds, hub)) {
        if (board === fromIdx || board === toIdx) continue;
        const change = changeBetween(ds, hub, board);
        const ready = arrHub + (change?.minutes ?? 0);
        const cands = destByBoard.get(board);
        if (!cands) continue;
        for (const c2 of cands) {
          if (c2.t === eA.t) continue;
          const tripB = ds.trips[c2.t];
          if (tripB.no === tripA.no) continue;
          let shift = 0;
          if (c2.dep < ready) shift = 1440;
          const wait = c2.dep + shift - ready;
          if (wait < MIN_WAIT || wait > MAX_WAIT) continue;
          if (dayKey) {
            // tripB's origin date = query date - day offset of A at fromIdx + day shift
            const originB = addDaysKey(dayKey, -Math.floor(eA.dep / 1440) + Math.floor(shift / 1440));
            if (!tripRunsOnOrigin(ds, tripB, originB)) continue;
          }
          const arrB = c2.arr + shift;
          if (arrB <= ready) continue;
          const total = arrB - depA;
          const plan: TransferPlan = {
            leg1: {
              tripIdx: eA.t,
              no: tripA.no,
              c: tripA.c,
              fromIdx,
              toIdx: hub,
              fromPos: eA.pos,
              toPos: j,
              dep: depA,
              arr: arrHub,
              dur: arrHub - depA,
            },
            leg2: {
              tripIdx: c2.t,
              no: tripB.no,
              c: tripB.c,
              fromIdx: board,
              toIdx,
              fromPos: c2.fromPos,
              toPos: c2.toPos,
              dep: c2.dep,
              arr: c2.arr,
              dur: c2.arr - c2.dep,
            },
            hubIdx: hub,
            change,
            wait,
            total,
          };
          const score = scoreOf(plan);
          const prev = hubScore.get(hub);
          if (prev != null && prev <= score) continue;
          hubScore.set(hub, score);
          bestByHub.set(hub, plan);
        }
      }
    }
  }

  const transfers = Array.from(bestByHub.values());
  if (pref === 'cheap') {
    transfers.sort(
      (a, b) =>
        legCost(a.leg1.c) + legCost(a.leg2.c) - (legCost(b.leg1.c) + legCost(b.leg2.c)) || a.total - b.total,
    );
  } else {
    transfers.sort((a, b) => a.total - b.total);
  }
  return { direct, transfers: transfers.slice(0, 8) };
}
