import type { ShapeStore } from './lib/shapes';

export type TrainClass = 'G' | 'D' | 'C' | 'P';
export type Theme = 'dark' | 'light';

export interface Station {
  id: string;
  idx: number; // stop index used by timetable
  name: string;
  en: string;
  py: string;
  lon: number;
  lat: number;
  dep: number; // scheduled trips calling here
  g: number;
  d: number;
  c: number;
  p: number;
  lvl: number; // 0 hub .. 4 small
  lines: string[];
}

export interface Trip {
  id: string;
  no: string;
  c: TrainClass;
  h: string; // headsign
  s: string; // shape id
  k: number; // calendar index
  st: [number, number, number][]; // [stopIdx, arrivalMin, departureMin]
}

export interface Timetable {
  v: string;
  start: string;
  end: string;
  stations: { id: string; name: string; lon: number; lat: number }[];
  cal: string[][];
  trips: Trip[];
}

export interface LineStation {
  name: string;
  code: string;
  city: string;
  prov: string;
  km: string;
  seg: string;
  conn: string[];
}

export interface RailLine {
  name: string;
  stations: LineStation[];
  provs: string[];
}

export interface Meta {
  feed_version: string;
  start: string;
  end: string;
  built_at: string;
  stations: number;
  shapes: number;
  shapes_est?: number;
  shapes_est_trips?: number;
  shapes_pts: number;
  trips: number;
  classes: Record<TrainClass, number>;
  line_catalog: number;
  simplify_tol: number;
  attribution: string[];
}

export interface DepEntry {
  t: number; // trip index
  pos: number; // position inside trip stops
  arr: number;
  dep: number;
}

export interface Dataset {
  meta: Meta;
  stations: Station[];
  stationById: Map<string, Station>;
  stationByIdx: Map<number, Station>;
  stationByName: Map<string, Station>;
  trips: Trip[];
  tripsByNo: Map<string, number[]>;
  tripsByShape: Map<string, number[]>;
  departuresByStop: Map<number, DepEntry[]>;
  lines: RailLine[];
  provinces: string[];
  calendars: string[][];
  /** Same calendars as Sets for O(1) operating-date checks. */
  calSets: Set<string>[];
  shapes: ShapeStore;
}

export interface CustomMarker {
  id: string;
  name: string;
  note: string;
  lon: number;
  lat: number;
  color: string;
}

export interface CustomOverlay {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  features: number;
  data: GeoJSON.FeatureCollection;
  createdAt: number;
}

export type MapFocus =
  /** `noFit` highlights the route in place without moving the camera (live-train click). */
  | { kind: 'train'; tripIdx: number; noFit?: boolean }
  | { kind: 'line'; name: string; stationIds: string[] }
  | null;

export type DrawerState =
  | { kind: 'station'; id: string }
  | { kind: 'train'; tripIdx: number }
  | { kind: 'line'; name: string }
  | null;

export type TabKey = 'explore' | 'filter' | 'journey' | 'custom';
