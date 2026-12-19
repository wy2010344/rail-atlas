import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import 'maplibre-gl/dist/maplibre-gl.css';
import maplibregl from 'maplibre-gl';
import type { CustomMarker, CustomOverlay, Dataset, MapFocus, Station, Theme, TrainClass } from '../types';
import { CLASS_KEYS } from '../lib/data';
import type { LiveTrain } from '../lib/live';

const THEME_STYLE: Record<Theme, string> = {
  dark: 'https://tiles.openfreemap.org/styles/dark',
  light: 'https://tiles.openfreemap.org/styles/positron',
};

function homeView(): { center: [number, number]; zoom: number } {
  const w = window.innerWidth;
  if (w < 700) return { center: [103.4, 36.0], zoom: 2.75 };
  const hasSidebar = !!document.querySelector('.app.has-sidebar');
  // when the sidebar is open, shift the camera west so China sits in the visible map area
  return { center: hasSidebar ? [93.2, 35.5] : [104.2, 35.6], zoom: 3.55 };
}

// 普速（绿皮）用绿色且最醒目；动车组用暖/冷色区分，作为按需叠加的补充层
const CLASS_COLOR: Record<Theme, Record<TrainClass, string>> = {
  dark: { G: '#ff6259', D: '#ffb454', C: '#3fd0ea', P: '#5fe08f' },
  light: { G: '#d9342b', D: '#e08212', C: '#0e97b5', P: '#1e9e63' },
};

interface Palette {
  dotFill: string;
  dotStroke: string;
  label: string;
  halo: string;
  focus: string;
  focusHalo: string;
  focusStationFill: string;
}

const PALETTE: Record<Theme, Palette> = {
  dark: {
    dotFill: '#f4f8ff',
    dotStroke: '#0a1120',
    label: '#eef4ff',
    halo: 'rgba(5,10,20,0.92)',
    focus: '#ffd23f',
    focusHalo: 'rgba(255,210,63,0.22)',
    focusStationFill: '#ffd23f',
  },
  light: {
    dotFill: '#111b2e',
    dotStroke: '#ffffff',
    label: '#0d1626',
    halo: 'rgba(255,255,255,0.96)',
    focus: '#d9480f',
    focusHalo: 'rgba(217,72,15,0.2)',
    focusStationFill: '#d9480f',
  },
};

const EMPTY_FC = { type: 'FeatureCollection', features: [] as any[] };
const EMPTY_LINE = { type: 'FeatureCollection', features: [] as any[] };
const EMPTY_STATIONS = { type: 'FeatureCollection', features: [] as any[] };

/** Symbol layers that carry both the station marker and its name. */
const STATION_LAYER_IDS = ['station-labels', 'station-labels-mid', 'station-labels-small'] as const;

/**
 * Canvas-drawn station marker (circle fill + ring stroke, 2x for crisp edges).
 * It is used as the `icon-image` of the station label symbol layers, so that a station
 * marker and its name are always placed — and dropped — together.
 */
function ensureStationDotImage(map: maplibregl.Map, theme: Theme): string {
  const id = `station-dot-${theme}`;
  if (map.hasImage(id)) return id;
  const pal = PALETTE[theme];
  const size = 64; // physical px; logical icon is 32px with an outer radius of 7.5px
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return id;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, 13, 0, Math.PI * 2);
  ctx.fillStyle = pal.dotFill;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = pal.dotStroke;
  ctx.stroke();
  map.addImage(id, ctx.getImageData(0, 0, size, size), { pixelRatio: 2 });
  return id;
}

/**
 * OpenFreeMap 底图默认把地名画成「name:latin + name:nonlatin」两行，在中国就是「拼音 + 汉字」，
 * 满屏双语很乱。这里统一改成只显示本地文字（优先中文），拼音只在选中车站后的详情里出现。
 */
const LOCAL_NAME_EXPR: any = ['coalesce', ['get', 'name:zh'], ['get', 'name:nonlatin'], ['get', 'name']];

function stripBasemapPinyin(map: maplibregl.Map) {
  const style = map.getStyle();
  if (!style || !style.layers) return;
  for (const layer of style.layers) {
    if (layer.type !== 'symbol') continue;
    const tf = (layer as any).layout?.['text-field'];
    if (!tf) continue;
    // 公路编号（G2、S20 等）保持原样
    if (layer.id.includes('shield') || layer.id.includes('motorway')) continue;
    try {
      map.setLayoutProperty(layer.id, 'text-field', LOCAL_NAME_EXPR);
    } catch {
      /* ignore layers whose layout cannot be changed */
    }
  }
}

export interface MapHandle {
  flyToStation: (st: Station) => void;
  flyTo: (lon: number, lat: number, zoom?: number) => void;
  fitBounds: (bounds: [number, number, number, number], maxZoom?: number) => void;
  resetView: () => void;
  /** Move the simulated-train dot; pass null to hide it. */
  setPlayhead: (lon: number | null, lat?: number) => void;
}

interface Props {
  ds: Dataset;
  theme: Theme;
  visibleClasses: Record<TrainClass, boolean>;
  layerOrder: TrainClass[]; // first = drawn on top
  minDep: number;
  focus: MapFocus;
  markers: CustomMarker[];
  overlays: CustomOverlay[];
  addMode: boolean;
  /** Dots of trains running at the selected moment; null hides the live layer. */
  liveTrains: LiveTrain[] | null;
  /** Initial camera from a shared link; falls back to the default home view. */
  initialView?: { center: [number, number]; zoom: number } | null;
  onViewChange?: (center: [number, number], zoom: number) => void;
  onSelectStation: (id: string) => void;
  onSelectTrain: (tripIdx: number) => void;
  onSelectLiveTrain: (tripIdx: number) => void;
  onAddMarker: (lon: number, lat: number) => void;
  onMoveMarker: (id: string, lon: number, lat: number) => void;
  onSelectMarker: (id: string) => void;
}

function buildStationsFC(ds: Dataset) {
  return {
    type: 'FeatureCollection',
    features: ds.stations.map((s) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
      properties: { id: s.id, name: s.name, dep: s.dep, lvl: s.lvl, g: s.g, d: s.d, c: s.c, p: s.p },
    })),
  };
}

function computeFocusFeatures(ds: Dataset, focus: MapFocus): { line: any; stations: any } {
  const line: any = { type: 'FeatureCollection', features: [] };
  const stations: any = { type: 'FeatureCollection', features: [] };
  if (!focus) return { line, stations };

  if (focus.kind === 'train') {
    const trip = ds.trips[focus.tripIdx];
    if (!trip) return { line, stations };
    let geometry: any = trip.s ? ds.shapes.shapeGeometry(trip.s) : null;
    if (!geometry) {
      const coords = trip.st
        .map((s) => {
          const st = ds.stationByIdx.get(s[0]);
          return st ? [st.lon, st.lat] : null;
        })
        .filter(Boolean);
      geometry = { type: 'LineString', coordinates: coords };
    }
    line.features.push({ type: 'Feature', geometry, properties: {} });
    for (const s of trip.st) {
      const st = ds.stationByIdx.get(s[0]);
      if (st) {
        stations.features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [st.lon, st.lat] },
          properties: { name: st.name },
        });
      }
    }
  } else if (focus.kind === 'line') {
    for (const id of focus.stationIds) {
      const st = ds.stationById.get(id);
      if (st) {
        stations.features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [st.lon, st.lat] },
          properties: { name: st.name },
        });
      }
    }
  }
  return { line, stations };
}

const RAIL_LAYER_IDS = CLASS_KEYS.flatMap((c) => [`rail-${c}`, `rail-lite-${c}`]);

const MapView = forwardRef<MapHandle, Props>(function MapView(props, ref) {
  const { ds, theme, visibleClasses, layerOrder, minDep, focus, markers, overlays, addMode, liveTrains } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerObjsRef = useRef<Map<string, maplibregl.Marker>>(new Map());
  const styleRef = useRef<string>(THEME_STYLE[theme]);
  const stationsFCRef = useRef<any>(null);

  // latest props for handlers registered once
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const visibleRef = useRef(visibleClasses);
  visibleRef.current = visibleClasses;
  const minDepRef = useRef(minDep);
  minDepRef.current = minDep;
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const overlaysRef = useRef(overlays);
  overlaysRef.current = overlays;
  const addModeRef = useRef(addMode);
  addModeRef.current = addMode;
  const liveRef = useRef(liveTrains);
  liveRef.current = liveTrains;
  const dsRef = useRef(ds);
  dsRef.current = ds;
  const layerOrderRef = useRef(layerOrder);
  layerOrderRef.current = layerOrder;
  const initialViewRef = useRef(props.initialView);
  const cbRef = useRef({
    onSelectStation: props.onSelectStation,
    onSelectTrain: props.onSelectTrain,
    onSelectLiveTrain: props.onSelectLiveTrain,
    onAddMarker: props.onAddMarker,
    onMoveMarker: props.onMoveMarker,
    onSelectMarker: props.onSelectMarker,
    onViewChange: props.onViewChange,
  });
  cbRef.current = {
    onSelectStation: props.onSelectStation,
    onSelectTrain: props.onSelectTrain,
    onSelectLiveTrain: props.onSelectLiveTrain,
    onAddMarker: props.onAddMarker,
    onMoveMarker: props.onMoveMarker,
    onSelectMarker: props.onSelectMarker,
    onViewChange: props.onViewChange,
  };

  // ---------- helpers (stable closures reading refs) ----------
  const applyOverlays = () => {
    const map = mapRef.current;
    if (!map || !map.getSource('user-overlays')) return;
    const feats: any[] = [];
    for (const ov of overlaysRef.current) {
      if (!ov.visible) continue;
      for (const f of ov.data.features || []) {
        feats.push({
          ...f,
          properties: { ...(f.properties || {}), _color: ov.color, _overlay: ov.name },
        });
      }
    }
    (map.getSource('user-overlays') as maplibregl.GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: feats,
    } as any);
  };

  const applyLive = () => {
    const map = mapRef.current;
    if (!map?.getStyle()) return;
    const src = map.getSource('live-trains') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    const trains = liveRef.current;
    if (!trains || !trains.length) {
      src.setData(EMPTY_FC as any);
      return;
    }
    src.setData({
      type: 'FeatureCollection',
      features: trains.map((t) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [t.lon, t.lat] },
        properties: { tripIdx: t.tripIdx, cls: t.cls, no: t.no },
      })),
    } as any);
  };

  const applyFilters = () => {
    const map = mapRef.current;
    if (!map) return;
    for (const c of CLASS_KEYS) {
      const filter: any = visibleRef.current[c] ? ['==', ['get', 'cls'], c] : ['==', ['get', 'cls'], '__none__'];
      for (const id of [`rail-${c}`, `rail-lite-${c}`]) {
        if (map.getLayer(id)) map.setFilter(id, filter);
      }
    }
    // Station counts follow the currently enabled classes: a station is shown only if
    // at least one enabled class actually serves it, and the dep threshold uses that count.
    const parts: any[] = [];
    for (const c of CLASS_KEYS) {
      if (visibleRef.current[c]) parts.push(['get', c.toLowerCase()]);
    }
    const vdep: any = parts.length === 0 ? 0 : parts.length === 1 ? parts[0] : ['+', ...parts];
    const md = minDepRef.current;
    const filters: Record<string, any> = {
      'station-labels': ['all', ['<=', ['get', 'lvl'], 1], ['>=', vdep, md], ['>', vdep, 0]],
      'station-labels-mid': ['all', ['==', ['get', 'lvl'], 2], ['>=', vdep, md], ['>', vdep, 0]],
      'station-labels-small': ['all', ['>=', ['get', 'lvl'], 3], ['>=', vdep, md], ['>', vdep, 0]],
    };
    const sortKey: any = ['-', ['*', ['get', 'lvl'], 100000], vdep];
    for (const [id, filter] of Object.entries(filters)) {
      if (map.getLayer(id)) {
        map.setFilter(id, filter);
        try {
          map.setLayoutProperty(id, 'symbol-sort-key', sortKey);
        } catch {
          /* ignore if the layout property is unsupported */
        }
      }
    }
  };

  const applyFocus = () => {
    const map = mapRef.current;
    if (!map) return;
    const f = focusRef.current;
    if (f?.kind === 'train') {
      const trip = dsRef.current.trips[f.tripIdx];
      if (trip?.s) dsRef.current.shapes.ensureShape(trip.s);
    }
    const { line, stations } = computeFocusFeatures(dsRef.current, f);
    const ls = map.getSource('focus-line') as maplibregl.GeoJSONSource | undefined;
    const ss = map.getSource('focus-stations') as maplibregl.GeoJSONSource | undefined;
    if (ls) ls.setData(line as any);
    if (ss) ss.setData(stations as any);
  };

  const setupLayers = () => {
    const map = mapRef.current;
    if (!map) return;
    if (map.getSource('stations')) {
      applyFilters();
      applyFocus();
      applyOverlays();
      applyLive();
      return;
    }
    // basemap labels were just (re)loaded with the style — strip the Latin/pinyin line first
    stripBasemapPinyin(map);
    const t = themeRef.current;
    const pal = PALETTE[t];
    const colors = CLASS_COLOR[t];
    const d = dsRef.current;

    if (!stationsFCRef.current) stationsFCRef.current = buildStationsFC(d);

    try {
      // ---- sources ----
      map.addSource('shapes', { type: 'geojson', data: d.shapes.detailFC() });
      map.addSource('shapes-lite', { type: 'geojson', data: d.shapes.liteFC() });
      map.addSource('stations', { type: 'geojson', data: stationsFCRef.current });
      map.addSource('user-overlays', { type: 'geojson', data: EMPTY_FC as any });
      map.addSource('focus-line', { type: 'geojson', data: EMPTY_LINE as any });
      map.addSource('focus-stations', { type: 'geojson', data: EMPTY_STATIONS as any });
      map.addSource('playhead', { type: 'geojson', data: EMPTY_FC as any });
      map.addSource('live-trains', { type: 'geojson', data: EMPTY_FC as any });
    } catch (err) {
      console.warn('addSource failed', err);
    }

    const add = (layer: any) => {
      if (!map.getLayer(layer.id)) {
        try {
          map.addLayer(layer as any);
        } catch (err) {
          console.warn('addLayer failed', layer.id, err);
        }
      }
    };

    // ---- rail lines, one layer per class ----
    // layerOrder[0] is the topmost layer, so add in reverse. Users can reorder
    // these in the filter panel; the effect below re-applies it on change.
    const lineMinZoom: Record<TrainClass, number> = { G: 2.8, D: 3.0, C: 3.4, P: 2.4 };
    // thicker line = more daily trains on that path (`n` = number of trips)
    const fw = (base: number, step: number) =>
      ['+', ['*', ['min', ['coalesce', ['get', 'n'], 1], 20], step], base];
    const detailZoom = d.shapes.detailZoom;
    for (const c of [...layerOrderRef.current].reverse()) {
      const widths = c === 'P' ? [0.85, 1.3, 2.0, 3.0, 4.2] : [0.6, 0.95, 1.6, 2.6, 3.8];
      const paint = {
        'line-color': colors[c],
        'line-width': [
          'interpolate', ['linear'], ['zoom'],
          3, fw(widths[0], 0.05),
          5, fw(widths[1], 0.08),
          8, fw(widths[2], 0.11),
          11, fw(widths[3], 0.15),
          14, fw(widths[4], 0.2),
        ],
        'line-opacity': c === 'P' ? 0.96 : c === 'G' ? 0.8 : 0.78,
      };
      // country-scale simplified overview; the detail tiles take over at detailZoom
      add({
        id: `rail-lite-${c}`,
        type: 'line',
        source: 'shapes-lite',
        minzoom: lineMinZoom[c],
        maxzoom: detailZoom,
        filter: ['==', ['get', 'cls'], c],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint,
      });
      add({
        id: `rail-${c}`,
        type: 'line',
        source: 'shapes',
        minzoom: detailZoom,
        filter: ['==', ['get', 'cls'], c],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint,
      });
    }

    // ---- user overlays ----
    add({
      id: 'user-fill',
      type: 'fill',
      source: 'user-overlays',
      filter: ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false],
      paint: {
        'fill-color': ['coalesce', ['get', '_color'], '#38bdf8'],
        'fill-opacity': 0.18,
      },
    });
    add({
      id: 'user-line',
      type: 'line',
      source: 'user-overlays',
      filter: ['match', ['geometry-type'], ['LineString', 'MultiLineString', 'Polygon', 'MultiPolygon'], true, false],
      paint: {
        'line-color': ['coalesce', ['get', '_color'], '#38bdf8'],
        'line-width': 2.2,
        'line-opacity': 0.9,
      },
    });
    add({
      id: 'user-circle',
      type: 'circle',
      source: 'user-overlays',
      filter: ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false],
      paint: {
        'circle-radius': 5.5,
        'circle-color': ['coalesce', ['get', '_color'], '#38bdf8'],
        'circle-stroke-color': ['coalesce', ['get', '_color'], '#38bdf8'],
        'circle-stroke-width': 1.4,
        'circle-opacity': 0.85,
        'circle-stroke-opacity': 0.95,
      },
    });

    // ---- station marks + labels (3 tiers) ----
    // Each station is ONE symbol (circle icon + name text) with `text-optional: false`,
    // so a dot is only drawn when its name is actually placed. Zoomed out — or in crowded
    // areas where a name cannot fit — the dot disappears with the name and the lines stay
    // solid instead of looking dashed.
    const dotImage = ensureStationDotImage(map, t);
    const labelPaint: any = {
      'text-color': pal.label,
      'text-halo-color': pal.halo,
      'text-halo-width': 1.4,
      'text-halo-blur': 0.4,
    };
    // bigger / busier stations claim placement first
    const sortKey: any = ['-', ['*', ['get', 'lvl'], 100000], ['get', 'dep']];
    add({
      id: 'station-labels',
      type: 'symbol',
      source: 'stations',
      minzoom: 4.1,
      filter: ['all', ['<=', ['get', 'lvl'], 1], ['>=', ['get', 'dep'], 0]],
      layout: {
        'icon-image': dotImage,
        'icon-allow-overlap': false,
        'icon-size': [
          'step',
          ['zoom'],
          ['match', ['get', 'lvl'], 0, 0.35, 1, 0.27, 0.27],
          6.5,
          ['match', ['get', 'lvl'], 0, 0.69, 1, 0.56, 0.5],
          8.3,
          ['match', ['get', 'lvl'], 0, 0.93, 1, 0.77, 0.7],
          11,
          ['match', ['get', 'lvl'], 0, 1.09, 1, 0.91, 0.8],
        ],
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 4.1, 10, 8, 12.5, 12, 13.5],
        'text-anchor': 'top',
        'text-offset': [0, 0.72],
        'text-allow-overlap': false,
        'text-optional': false,
        'text-padding': 4,
        'symbol-sort-key': sortKey,
      },
      paint: labelPaint,
    });
    add({
      id: 'station-labels-mid',
      type: 'symbol',
      source: 'stations',
      minzoom: 6.5,
      filter: ['all', ['==', ['get', 'lvl'], 2], ['>=', ['get', 'dep'], 0]],
      layout: {
        'icon-image': dotImage,
        'icon-allow-overlap': false,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 6.5, 0.41, 8.3, 0.61, 11, 0.69],
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 6.5, 10, 10, 12],
        'text-anchor': 'top',
        'text-offset': [0, 0.7],
        'text-allow-overlap': false,
        'text-optional': false,
        'symbol-sort-key': sortKey,
      },
      paint: labelPaint,
    });
    add({
      id: 'station-labels-small',
      type: 'symbol',
      source: 'stations',
      minzoom: 8.3,
      filter: ['all', ['>=', ['get', 'lvl'], 3], ['>=', ['get', 'dep'], 0]],
      layout: {
        'icon-image': dotImage,
        'icon-allow-overlap': false,
        'icon-size': [
          'step',
          ['zoom'],
          ['match', ['get', 'lvl'], 3, 0.48, 0.35],
          11,
          ['match', ['get', 'lvl'], 3, 0.56, 0.4],
        ],
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Regular'],
        'text-size': 10.5,
        'text-anchor': 'top',
        'text-offset': [0, 0.68],
        'text-allow-overlap': false,
        'text-optional': false,
        'symbol-sort-key': sortKey,
      },
      paint: labelPaint,
    });

    // ---- focus geometry (selected train / line) ----
    add({
      id: 'focus-glow',
      type: 'line',
      source: 'focus-line',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': pal.focus,
        'line-width': ['interpolate', ['linear'], ['zoom'], 4, 8, 9, 16],
        'line-opacity': 0.22,
        'line-blur': 5,
      },
    });
    add({
      id: 'focus-line',
      type: 'line',
      source: 'focus-line',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': pal.focus,
        'line-width': ['interpolate', ['linear'], ['zoom'], 4, 2.2, 8, 4, 12, 6],
        'line-opacity': 0.95,
      },
    });
    add({
      id: 'focus-stations',
      type: 'circle',
      source: 'focus-stations',
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 4, 10, 7],
        'circle-color': pal.focusStationFill,
        'circle-stroke-color': pal.dotStroke,
        'circle-stroke-width': 1.8,
      },
    });
    add({
      id: 'focus-station-labels',
      type: 'symbol',
      source: 'focus-stations',
      minzoom: 5.2,
      layout: {
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Regular'],
        'text-size': 11.5,
        'text-anchor': 'top',
        'text-offset': [0, 0.95],
        'text-allow-overlap': true,
        'text-optional': true,
      },
      paint: {
        'text-color': pal.focus,
        'text-halo-color': pal.halo,
        'text-halo-width': 1.5,
      },
    });

    // simulated-train marker (moved imperatively during playback)
    add({
      id: 'playhead-halo',
      type: 'circle',
      source: 'playhead',
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 9, 10, 18],
        'circle-color': pal.focus,
        'circle-opacity': 0.22,
        'circle-blur': 0.4,
      },
    });
    add({
      id: 'playhead-dot',
      type: 'circle',
      source: 'playhead',
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 4.5, 10, 7],
        'circle-color': '#ffffff',
        'circle-stroke-color': pal.focus,
        'circle-stroke-width': 2.4,
      },
    });

    // "running now" dots: one per train instance in motion at the selected moment
    add({
      id: 'live-trains',
      type: 'circle',
      source: 'live-trains',
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 2.8, 6, 4.6, 10, 7, 13, 9],
        'circle-color': [
          'match',
          ['get', 'cls'],
          'G',
          colors.G,
          'D',
          colors.D,
          'C',
          colors.C,
          'P',
          colors.P,
          '#ffffff',
        ],
        // light rim (dark rim in the light theme) so dots read as beads on top of same-coloured lines
        'circle-stroke-color': pal.dotFill,
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 3, 1, 8, 1.8],
        'circle-opacity': 1,
        'circle-stroke-opacity': 0.92,
      },
    });

    applyFilters();
    applyFocus();
    applyOverlays();
    applyLive();
  };

  // ---------- init map once ----------
  useEffect(() => {
    if (!containerRef.current) return;
    const home = initialViewRef.current ?? homeView();
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: styleRef.current,
      center: home.center,
      zoom: home.zoom,
      minZoom: 2.3,
      maxZoom: 14.5,
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      renderWorldCopies: false,
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric', maxWidth: 110 }), 'bottom-right');

    map.on('style.load', () => setupLayers());

    const store = dsRef.current.shapes;
    const refreshShapes = () => {
      const m = mapRef.current;
      if (!m?.getStyle()) return;
      (m.getSource('shapes') as maplibregl.GeoJSONSource | undefined)?.setData(store.detailFC());
      (m.getSource('shapes-lite') as maplibregl.GeoJSONSource | undefined)?.setData(store.liteFC());
      applyFocus();
    };
    const unsubShapes = store.subscribe(refreshShapes);
    const syncViewport = () => {
      if (!map.getStyle()) return;
      if (map.getZoom() < store.detailZoom - 0.5) return;
      const b = map.getBounds();
      const pad = 0.6;
      store.ensureCells(
        store.cellKeysIn({
          west: b.getWest() - pad,
          south: b.getSouth() - pad,
          east: b.getEast() + pad,
          north: b.getNorth() + pad,
        }),
      );
    };
    map.on('load', syncViewport);
    map.on('moveend', syncViewport);
    map.on('moveend', () => {
      const c = map.getCenter();
      cbRef.current.onViewChange?.([c.lng, c.lat], map.getZoom());
    });

    map.on('click', (e) => {
      if (addModeRef.current) {
        cbRef.current.onAddMarker(e.lngLat.lng, e.lngLat.lat);
        return;
      }
      const layerIds = [...STATION_LAYER_IDS, 'live-trains', 'user-circle', ...RAIL_LAYER_IDS].filter((id) => map.getLayer(id));
      if (!layerIds.length) return;
      const feats = map.queryRenderedFeatures(
        [
          [e.point.x - 4, e.point.y - 4],
          [e.point.x + 4, e.point.y + 4],
        ],
        { layers: layerIds },
      );
      const live = feats.find((f) => f.layer.id === 'live-trains');
      if (live) {
        const idx = Number(live.properties?.tripIdx);
        if (Number.isFinite(idx)) {
          cbRef.current.onSelectLiveTrain(idx);
          return;
        }
      }
      const station = feats.find((f) => (STATION_LAYER_IDS as readonly string[]).includes(f.layer.id));
      if (station) {
        cbRef.current.onSelectStation(String(station.properties?.id));
        return;
      }
      const rail = feats.find((f) => f.layer.id.startsWith('rail-'));
      if (rail) {
        const sid = String(rail.properties?.sid || '');
        const cls = String(rail.properties?.cls || '');
        const idxs = dsRef.current.tripsByShape.get(sid);
        if (idxs && idxs.length) {
          // open a train of the class whose layer was clicked (e.g. a P train on a P line)
          const pick = idxs.find((i) => dsRef.current.trips[i].c === cls) ?? idxs[0];
          cbRef.current.onSelectTrain(pick);
        }
      }
    });

    map.on('mousemove', (e) => {
      if (addModeRef.current) return;
      const canvas = map.getCanvas();
      const layerIds = [...STATION_LAYER_IDS, 'live-trains', ...RAIL_LAYER_IDS].filter((id) => map.getLayer(id));
      if (!layerIds.length) return;
      const feats = map.queryRenderedFeatures(
        [
          [e.point.x - 3, e.point.y - 3],
          [e.point.x + 3, e.point.y + 3],
        ],
        { layers: layerIds },
      );
      canvas.style.cursor = feats.length ? 'pointer' : '';
    });

    return () => {
      unsubShapes();
      markerObjsRef.current.forEach((m) => m.remove());
      markerObjsRef.current.clear();
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- user-controlled layer stacking ----------
  useEffect(() => {
    const map = mapRef.current;
    if (!map?.getStyle() || !map.getLayer('user-fill')) return;
    // Move bottom-to-top so the final order matches layerOrder[0] on top.
    for (const c of [...layerOrder].reverse()) {
      for (const id of [`rail-${c}`, `rail-lite-${c}`]) {
        if (map.getLayer(id)) map.moveLayer(id, 'user-fill');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layerOrder]);

  // ---------- theme switch ----------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const next = THEME_STYLE[theme];
    if (styleRef.current === next) return;
    styleRef.current = next;
    map.setStyle(next, { diff: false });
  }, [theme]);

  // ---------- filters ----------
  useEffect(() => {
    applyFilters();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleClasses, minDep]);

  // ---------- live trains ----------
  useEffect(() => {
    applyLive();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveTrains]);

  // ---------- focus ----- ----------
  useEffect(() => {
    applyFocus();
    const map = mapRef.current;
    if (!map || !focus) return;
    // clicking a live dot highlights the route in place without moving the camera
    if (focus.kind === 'train' && focus.noFit) return;
    const coords: [number, number][] = [];
    if (focus.kind === 'train') {
      const trip = ds.trips[focus.tripIdx];
      if (trip) {
        for (const s of trip.st) {
          const st = ds.stationByIdx.get(s[0]);
          if (st) coords.push([st.lon, st.lat]);
        }
      }
    } else if (focus.kind === 'line') {
      for (const id of focus.stationIds) {
        const st = ds.stationById.get(id);
        if (st) coords.push([st.lon, st.lat]);
      }
    }
    if (!coords.length) return;
    let minLon = 180,
      maxLon = -180,
      minLat = 90,
      maxLat = -90;
    for (const [lon, lat] of coords) {
      minLon = Math.min(minLon, lon);
      maxLon = Math.max(maxLon, lon);
      minLat = Math.min(minLat, lat);
      maxLat = Math.max(maxLat, lat);
    }
    const wide = window.innerWidth >= 1000;
    const pad = { top: 96, bottom: 80, left: wide ? 400 : 28, right: wide ? 410 : 28 };
    const run = () => {
      if (!map.getStyle()) return;
      if (maxLon - minLon < 0.01 && maxLat - minLat < 0.01) {
        map.flyTo({ center: [minLon, minLat], zoom: 10.5, speed: 1.3, essential: true });
      } else {
        map.fitBounds(
          [
            [minLon, minLat],
            [maxLon, maxLat],
          ],
          { padding: pad, maxZoom: 8.2, duration: 900 },
        );
      }
    };
    if (map.getStyle()) run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  // ---------- overlays ----------
  useEffect(() => {
    applyOverlays();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlays]);

  // ---------- custom markers (HTML) ----------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    markerObjsRef.current.forEach((m) => m.remove());
    markerObjsRef.current.clear();
    for (const mk of markers) {
      const el = document.createElement('div');
      el.className = 'rm-pin';
      el.style.color = mk.color;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('width', '28');
      svg.setAttribute('height', '28');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z');
      path.setAttribute('fill', 'currentColor');
      path.setAttribute('stroke', 'rgba(0,0,0,0.35)');
      path.setAttribute('stroke-width', '1');
      const hole = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      hole.setAttribute('cx', '12');
      hole.setAttribute('cy', '9');
      hole.setAttribute('r', '2.6');
      hole.setAttribute('fill', 'rgba(255,255,255,0.92)');
      svg.appendChild(path);
      svg.appendChild(hole);
      el.appendChild(svg);
      const label = document.createElement('span');
      label.className = 'rm-pin-label';
      label.textContent = mk.name;
      el.appendChild(label);

      const marker = new maplibregl.Marker({ element: el, anchor: 'bottom', draggable: true })
        .setLngLat([mk.lon, mk.lat])
        .addTo(map);
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        cbRef.current.onSelectMarker(mk.id);
      });
      marker.on('dragend', () => {
        const ll = marker.getLngLat();
        cbRef.current.onMoveMarker(mk.id, ll.lng, ll.lat);
      });
      markerObjsRef.current.set(mk.id, marker);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markers]);

  // ---------- add mode cursor ----------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor = addMode ? 'crosshair' : '';
  }, [addMode]);

  useImperativeHandle(ref, () => ({
    flyToStation(st: Station) {
      const map = mapRef.current;
      if (!map) return;
      map.flyTo({
        center: [st.lon, st.lat],
        zoom: Math.max(map.getZoom(), 9.2),
        speed: 1.4,
        essential: true,
      });
    },
    flyTo(lon: number, lat: number, zoom = 8) {
      mapRef.current?.flyTo({ center: [lon, lat], zoom, speed: 1.4, essential: true });
    },
    fitBounds([minLon, minLat, maxLon, maxLat], maxZoom = 10) {
      const map = mapRef.current;
      if (!map) return;
      const wide = window.innerWidth >= 1000;
      map.fitBounds(
        [
          [minLon, minLat],
          [maxLon, maxLat],
        ],
        { padding: { top: 90, bottom: 80, left: wide ? 400 : 28, right: wide ? 410 : 28 }, maxZoom, duration: 800 },
      );
    },
    resetView() {
      const home = homeView();
      mapRef.current?.flyTo({ center: home.center, zoom: home.zoom, pitch: 0, bearing: 0 });
    },
    setPlayhead(lon: number | null, lat?: number) {
      const map = mapRef.current;
      if (!map?.getStyle()) return;
      const src = map.getSource('playhead') as maplibregl.GeoJSONSource | undefined;
      if (!src) return;
      src.setData(
        lon == null || lat == null
          ? (EMPTY_FC as any)
          : ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: {} } as any),
      );
    },
  }));

  return <div ref={containerRef} className="map-root" />;
});

export default MapView;
