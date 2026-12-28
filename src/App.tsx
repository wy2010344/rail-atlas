import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MapHandle } from './components/MapView';
import SearchBox from './components/SearchBox';
import LiveBar from './components/LiveBar';
import NoticeDialog from './components/NoticeDialog';
import {
  CompassIcon,
  FilterIcon,
  InstallIcon,
  InfoIcon,
  LayersIcon,
  MoonIcon,
  PanelIcon,
  SunIcon,
  TrainIcon,
} from './components/Icons';
import { CLASS_KEYS, CLASS_META, dateKeyOf, loadDataset, lineStationIds } from './lib/data';
import { LiveEngine, type LiveTrain } from './lib/live';
import type {
  CustomMarker,
  CustomOverlay,
  Dataset,
  DrawerState,
  MapFocus,
  RailLine,
  Station,
  TabKey,
  Theme,
  TrainClass,
} from './types';

// Heavy view code is split out of the startup bundle and loaded on demand.
const MapView = lazy(() => import('./components/MapView'));
const ExplorePanel = lazy(() => import('./components/ExplorePanel'));
const FilterPanel = lazy(() => import('./components/FilterPanel'));
const JourneyPanel = lazy(() => import('./components/JourneyPanel'));
const CustomPanel = lazy(() => import('./components/CustomPanel'));
const StationDrawer = lazy(() => import('./components/Drawers').then((m) => ({ default: m.StationDrawer })));
const TrainDrawer = lazy(() => import('./components/Drawers').then((m) => ({ default: m.TrainDrawer })));
const LineDrawer = lazy(() => import('./components/Drawers').then((m) => ({ default: m.LineDrawer })));

const DEFAULT_LAYER_ORDER: TrainClass[] = ['P', 'C', 'D', 'G']; // first = drawn on top

function minuteOfNow(): number {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}

function normalizeLayerOrder(v: unknown): TrainClass[] {
  if (Array.isArray(v) && v.length === 4 && CLASS_KEYS.every((c) => v.includes(c))) return v as TrainClass[];
  return DEFAULT_LAYER_ORDER;
}

const PIN_COLORS = ['#ff6b6b', '#ffd43b', '#51cf66', '#38bdf8', '#b197fc', '#ff922b', '#f783ac'];
const OVERLAY_COLORS = ['#38bdf8', '#f472b6', '#facc15', '#4ade80', '#fb923c', '#a78bfa'];

function lsRead<T>(key: string, fallback: T): T {
  try {
    const s = localStorage.getItem(key);
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
}

function lsWrite(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* quota or private mode: ignore */
  }
}

function newId(prefix: string) {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function eachCoord(geom: any, cb: (lon: number, lat: number) => void) {
  if (!geom) return;
  if (geom.type === 'Point') cb(geom.coordinates[0], geom.coordinates[1]);
  else if (geom.type === 'MultiPoint' || geom.type === 'LineString') for (const c of geom.coordinates) cb(c[0], c[1]);
  else if (geom.type === 'MultiLineString' || geom.type === 'Polygon')
    for (const ring of geom.coordinates) for (const c of ring) cb(c[0], c[1]);
  else if (geom.type === 'MultiPolygon')
    for (const poly of geom.coordinates) for (const ring of poly) for (const c of ring) cb(c[0], c[1]);
  else if (geom.type === 'GeometryCollection') for (const g of geom.geometries) eachCoord(g, cb);
}

const TABS: { key: TabKey; label: string; Icon: (p: { size?: number }) => JSX.Element }[] = [
  { key: 'explore', label: '探索', Icon: CompassIcon },
  { key: 'filter', label: '筛选', Icon: FilterIcon },
  { key: 'journey', label: '行程', Icon: TrainIcon },
  { key: 'custom', label: '自定义', Icon: LayersIcon },
];

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

function initialTab(): TabKey {
  const t = new URLSearchParams(window.location.search).get('tab');
  return t === 'explore' || t === 'filter' || t === 'journey' || t === 'custom' ? t : 'explore';
}

/** Shareable state encoded in the URL hash: view, tab, filters, selection. */
interface HashState {
  v?: [number, number, number];
  tab?: TabKey;
  cls?: Record<TrainClass, boolean>;
  ord?: TrainClass[];
  dep?: number;
  st?: string;
  tr?: string; // "<train no>,<origin departure minute>"
  ln?: string;
  f?: string; // journey origin station id
  t?: string; // journey destination station id
  d?: string; // journey date YYYYMMDD ('' = no date filter)
  jp?: 'cheap' | 'fast';
}

function parseHash(): HashState {
  const p = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const out: HashState = {};
  const v = (p.get('v') || '').split(',').map(Number);
  if (v.length === 3 && v.every((n) => Number.isFinite(n))) out.v = [v[0], v[1], v[2]];
  const t = p.get('tab');
  if (t === 'explore' || t === 'filter' || t === 'journey' || t === 'custom') out.tab = t;
  const cls = p.get('cls');
  if (cls != null) {
    const on = new Set(cls.split(',').filter(Boolean));
    out.cls = { G: on.has('G'), D: on.has('D'), C: on.has('C'), P: on.has('P') };
  }
  const ord = p.get('ord')?.split(',');
  if (ord && ord.length === 4 && CLASS_KEYS.every((c) => ord.includes(c))) out.ord = ord as TrainClass[];
  const dep = Number(p.get('dep'));
  if (Number.isFinite(dep) && dep > 0) out.dep = dep;
  out.st = p.get('st') || undefined;
  out.tr = p.get('tr') || undefined;
  out.ln = p.get('ln') || undefined;
  const f = p.get('f');
  if (f) out.f = f;
  const tId = p.get('t');
  if (tId) out.t = tId;
  const d = p.get('d');
  if (d != null && (d === '' || /^\d{8}$/.test(d))) out.d = d;
  if (p.get('jp') === 'fast') out.jp = 'fast';
  return out;
}

const HASH = parseHash();

function selectionFromHash(ds: Dataset, h: HashState): { drawer: DrawerState; focus: MapFocus } | null {
  if (h.st) {
    const st = ds.stationById.get(h.st);
    if (st) return { drawer: { kind: 'station', id: st.id }, focus: null };
  }
  if (h.tr) {
    const [no, depStr] = h.tr.split(',');
    const idxs = ds.tripsByNo.get(no) || [];
    const dep = Number(depStr);
    const idx = idxs.find((i) => ds.trips[i].st[0][2] === dep) ?? idxs[0];
    if (idx != null) return { drawer: { kind: 'train', tripIdx: idx }, focus: { kind: 'train', tripIdx: idx } };
  }
  if (h.ln) {
    const line = ds.lines.find((l) => l.name === h.ln);
    if (line) {
      return {
        drawer: { kind: 'line', name: line.name },
        focus: { kind: 'line', name: line.name, stationIds: lineStationIds(ds, line) },
      };
    }
  }
  return null;
}

export default function App() {
  const [ds, setDs] = useState<Dataset | null>(null);
  const [load, setLoad] = useState({ msg: '正在准备数据…', pct: 4 });
  const [loadErr, setLoadErr] = useState('');

  const [theme, setTheme] = useState<Theme>(() => lsRead<Theme>('railmap.theme', 'dark'));
  const [tab, setTab] = useState<TabKey>(() => HASH.tab ?? initialTab());
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    const shortcut = new URLSearchParams(window.location.search).has('tab') || Boolean(HASH.st || HASH.tr || HASH.ln);
    return window.innerWidth >= 900 || shortcut;
  });
  const [drawer, setDrawer] = useState<DrawerState>(null);
  const [focus, setFocus] = useState<MapFocus>(null);

  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null);
  const [standalone, setStandalone] = useState<boolean>(() => {
    const iosStandalone = Boolean((navigator as any).standalone);
    return window.matchMedia('(display-mode: standalone)').matches || iosStandalone;
  });
  const isIOS = useMemo(
    () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
    [],
  );
  const canInstall = !standalone && (Boolean(installPrompt) || isIOS);

  // 普速优先：默认只展示最便宜的普速（绿皮）连通网，高铁/动车/城际按需叠加
  const [visibleClasses, setVisibleClasses] = useState<Record<TrainClass, boolean>>(
    () => HASH.cls ?? { G: false, D: false, C: false, P: true },
  );
  const [layerOrder, setLayerOrder] = useState<TrainClass[]>(() =>
    normalizeLayerOrder(HASH.ord ?? lsRead<unknown>('railmap.layerOrder', DEFAULT_LAYER_ORDER)),
  );
  const [minDep, setMinDep] = useState(() => HASH.dep ?? 0);

  const [fromIdx, setFromIdx] = useState<number | null>(null);
  const [toIdx, setToIdx] = useState<number | null>(null);
  const [journeyDay, setJourneyDay] = useState<string>(() => HASH.d ?? dateKeyOf(new Date()));
  const [journeyPref, setJourneyPref] = useState<'cheap' | 'fast'>(() => HASH.jp ?? 'cheap');

  const [markers, setMarkers] = useState<CustomMarker[]>(() => lsRead<CustomMarker[]>('railmap.markers', []));
  const [overlays, setOverlays] = useState<CustomOverlay[]>(() => lsRead<CustomOverlay[]>('railmap.overlays', []));
  const [addMode, setAddMode] = useState(false);
  const [toast, setToast] = useState('');
  const [searchFocusKey, setSearchFocusKey] = useState(0);
  const [noticeOpen, setNoticeOpen] = useState(false);

  // Experimental / demo views (live trains, motion playback, station board).
  // Hidden behind a deep entry: the app is a visualization + planning tool, not a real-time tracker.
  const [labMode, setLabMode] = useState<boolean>(() => lsRead('railmap.lab', false));

  // "running now" mode: dots of trains in motion at the chosen minute of today
  const [liveOn, setLiveOn] = useState(false);
  const [liveMin, setLiveMin] = useState<number>(() => minuteOfNow());
  const [liveDay, setLiveDay] = useState<string>(() => dateKeyOf(new Date()));
  const [liveFollow, setLiveFollow] = useState(true);
  const [shapesRev, setShapesRev] = useState(0);

  useEffect(() => {
    lsWrite('railmap.lab', labMode);
    if (!labMode) setLiveOn(false);
  }, [labMode]);

  const mapRef = useRef<MapHandle>(null);
  const tabContentRef = useRef<HTMLDivElement>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const initialViewRef = useRef<{ center: [number, number]; zoom: number } | null>(
    HASH.v ? { center: [HASH.v[0], HASH.v[1]], zoom: HASH.v[2] } : null,
  );
  const viewRef = useRef<[number, number, number] | null>(HASH.v ?? null);
  const hashTimer = useRef<number | undefined>(undefined);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 2800);
  }, []);

  // ---------- load data ----------
  useEffect(() => {
    let alive = true;
    loadDataset((msg, pct) => {
      if (alive) setLoad({ msg, pct });
    })
      .then((data) => {
        if (alive) setDs(data);
      })
      .catch((e) => {
        if (alive) setLoadErr(String(e?.message || e));
      });
    return () => {
      alive = false;
    };
  }, []);

  // Apply the selection encoded in a shared link once data is ready.
  const pendingSelRef = useRef<{ st?: string; tr?: string; ln?: string; f?: string; t?: string } | null>(
    HASH.st || HASH.tr || HASH.ln || HASH.f || HASH.t
      ? { st: HASH.st, tr: HASH.tr, ln: HASH.ln, f: HASH.f, t: HASH.t }
      : null,
  );
  useEffect(() => {
    if (!ds || !pendingSelRef.current) return;
    const sel = selectionFromHash(ds, pendingSelRef.current);
    if (pendingSelRef.current.f) {
      const st = ds.stationById.get(pendingSelRef.current.f);
      if (st && st.idx >= 0) setFromIdx(st.idx);
    }
    if (pendingSelRef.current.t) {
      const st = ds.stationById.get(pendingSelRef.current.t);
      if (st && st.idx >= 0) setToIdx(st.idx);
    }
    pendingSelRef.current = null;
    if (sel) {
      setDrawer(sel.drawer);
      setFocus(sel.focus);
    }
  }, [ds]);

  // Keep the URL hash in sync so the current view / filters / selection can be shared.
  const writeHash = useCallback(() => {
    const p = new URLSearchParams();
    const v = viewRef.current;
    if (v) p.set('v', `${v[0].toFixed(3)},${v[1].toFixed(3)},${v[2].toFixed(2)}`);
    p.set('tab', tab);
    p.set('cls', CLASS_KEYS.filter((c) => visibleClasses[c]).join(','));
    p.set('ord', layerOrder.join(','));
    if (minDep > 0) p.set('dep', String(minDep));
    if (drawer?.kind === 'station') p.set('st', drawer.id);
    else if (drawer?.kind === 'train') {
      const tr = ds?.trips[drawer.tripIdx];
      if (tr) p.set('tr', `${tr.no},${tr.st[0][2]}`);
    } else if (drawer?.kind === 'line') p.set('ln', drawer.name);
    if (fromIdx != null) {
      const st = ds?.stationByIdx.get(fromIdx);
      if (st) p.set('f', st.id);
    }
    if (toIdx != null) {
      const st = ds?.stationByIdx.get(toIdx);
      if (st) p.set('t', st.id);
    }
    if (journeyDay !== dateKeyOf(new Date())) p.set('d', journeyDay);
    if (journeyPref === 'fast') p.set('jp', 'fast');
    const next = '#' + p.toString();
    if (window.location.hash !== next) window.history.replaceState(null, '', next);
  }, [tab, visibleClasses, layerOrder, minDep, drawer, ds, fromIdx, toIdx, journeyDay, journeyPref]);

  useEffect(() => {
    window.clearTimeout(hashTimer.current);
    hashTimer.current = window.setTimeout(writeHash, 250);
  }, [writeHash]);

  const handleViewChange = useCallback(
    (center: [number, number], zoom: number) => {
      viewRef.current = [center[0], center[1], zoom];
      window.clearTimeout(hashTimer.current);
      hashTimer.current = window.setTimeout(writeHash, 400);
    },
    [writeHash],
  );

  // Pasting another shared link into the same tab applies it live.
  useEffect(() => {
    const onHash = () => {
      const h = parseHash();
      if (h.tab) setTab(h.tab);
      if (h.cls) setVisibleClasses(h.cls);
      if (h.ord) setLayerOrder(h.ord);
      if (h.dep != null) setMinDep(h.dep);
      if (h.d != null) setJourneyDay(h.d);
      if (h.jp) setJourneyPref(h.jp);
      if (h.v) {
        viewRef.current = h.v;
        mapRef.current?.flyTo(h.v[0], h.v[1], h.v[2]);
      }
      if (!ds) return;
      if (h.f) {
        const st = ds.stationById.get(h.f);
        setFromIdx(st && st.idx >= 0 ? st.idx : null);
      }
      if (h.t) {
        const st = ds.stationById.get(h.t);
        setToIdx(st && st.idx >= 0 ? st.idx : null);
      }
      const sel = selectionFromHash(ds, h);
      if (sel) {
        setDrawer(sel.drawer);
        setFocus(sel.focus);
      } else if (h.st || h.tr || h.ln) {
        setDrawer(null);
        setFocus(null);
      }
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [ds]);

  const handlePlayhead = useCallback((pos: { lon: number; lat: number } | null) => {
    mapRef.current?.setPlayhead(pos ? pos.lon : null, pos?.lat);
  }, []);

  // ---------- live trains ----------
  const liveEngine = useMemo(() => (ds ? new LiveEngine(ds) : null), [ds]);

  // Follow the real clock while the live bar is active; 5s is smooth enough at map scale.
  useEffect(() => {
    if (!liveOn || !liveFollow) return;
    const tick = () => {
      const d = new Date();
      setLiveMin(d.getHours() * 60 + d.getMinutes());
      setLiveDay(dateKeyOf(d));
    };
    tick();
    const id = window.setInterval(tick, 5000);
    return () => window.clearInterval(id);
  }, [liveOn, liveFollow]);

  // Recompute when shape tiles arrive so dots move from straight lines onto real tracks.
  useEffect(() => {
    if (!ds || !liveOn) return;
    const unsub = ds.shapes.subscribe(() => setShapesRev((v) => v + 1));
    return () => {
      unsub();
    };
  }, [ds, liveOn]);

  const liveAll = useMemo<LiveTrain[]>(() => {
    if (!ds || !liveOn || !liveEngine) return [];
    return liveEngine.positions(liveDay, liveMin);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ds, liveEngine, liveOn, liveDay, liveMin, shapesRev]);

  const liveTrains = useMemo(() => liveAll.filter((t) => visibleClasses[t.cls]), [liveAll, visibleClasses]);

  const liveCounts = useMemo<Record<TrainClass, number>>(() => {
    const c: Record<TrainClass, number> = { G: 0, D: 0, C: 0, P: 0 };
    for (const t of liveAll) c[t.cls]++;
    return c;
  }, [liveAll]);

  const toggleLive = useCallback(() => {
    if (!liveOn) {
      const d = new Date();
      setLiveMin(d.getHours() * 60 + d.getMinutes());
      setLiveDay(dateKeyOf(d));
      setLiveFollow(true);
    }
    setLiveOn((v) => !v);
  }, [liveOn]);

  const scrubLive = useCallback((m: number) => {
    setLiveFollow(false);
    setLiveMin(m);
  }, []);

  const liveNow = useCallback(() => {
    const d = new Date();
    setLiveMin(d.getHours() * 60 + d.getMinutes());
    setLiveDay(dateKeyOf(d));
    setLiveFollow(true);
  }, []);

  // ---------- persistence / theme ----------
  useEffect(() => {
    lsWrite('railmap.layerOrder', layerOrder);
  }, [layerOrder]);

  useEffect(() => {
    lsWrite('railmap.theme', theme);
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#0b1220' : '#edf0f5');
  }, [theme]);

  // ---------- PWA install ----------
  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as InstallPromptEvent);
    };
    const onInstalled = () => {
      setInstallPrompt(null);
      setStandalone(true);
      showToast('已添加到主屏幕，可从桌面图标直接打开');
    };
    const mq = window.matchMedia('(display-mode: standalone)');
    const onModeChange = () => {
      setStandalone(mq.matches || Boolean((navigator as any).standalone));
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    mq.addEventListener?.('change', onModeChange);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
      mq.removeEventListener?.('change', onModeChange);
    };
  }, [showToast]);

  const installApp = useCallback(async () => {
    if (standalone) {
      showToast('已在主屏幕应用中运行');
      return;
    }
    if (installPrompt) {
      await installPrompt.prompt();
      try {
        const choice = await installPrompt.userChoice;
        if (choice.outcome === 'accepted') showToast('正在安装到主屏幕…');
      } catch {
        /* ignore prompt errors */
      }
      setInstallPrompt(null);
      return;
    }
    if (isIOS) {
      showToast('在浏览器菜单中选「分享」→「添加到主屏幕」');
    } else {
      showToast('请在浏览器菜单中选「安装应用」或「添加到主屏幕」');
    }
  }, [installPrompt, standalone, isIOS, showToast]);

  useEffect(() => {
    lsWrite('railmap.markers', markers);
  }, [markers]);

  useEffect(() => {
    lsWrite('railmap.overlays', overlays);
  }, [overlays]);

  // reset tab scroll position when switching tabs
  useEffect(() => {
    tabContentRef.current?.scrollTo({ top: 0 });
  }, [tab]);

  // ---------- keyboard ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (noticeOpen) return;
      const target = e.target as HTMLElement | null;
      const typing =
        Boolean(target) &&
        (target!.tagName === 'INPUT' || target!.tagName === 'TEXTAREA' || target!.tagName === 'SELECT' || target!.isContentEditable);
      if ((e.key === '/' && !typing) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        setSearchFocusKey((n) => n + 1);
        return;
      }
      if (e.key !== 'Escape') return;
      if (typing) return;
      if (drawer) {
        setDrawer(null);
        setFocus(null);
      } else if (addMode) {
        setAddMode(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer, addMode, noticeOpen]);

  // ---------- navigation handlers ----------
  const openStation = useCallback(
    (stOrId: string | Station, opts?: { fly?: boolean }) => {
      if (!ds) return;
      const st = typeof stOrId === 'string' ? ds.stationById.get(stOrId) : stOrId;
      if (!st) return;
      setDrawer({ kind: 'station', id: st.id });
      setFocus(null);
      setAddMode(false);
      if (window.innerWidth < 900) setSidebarOpen(false);
      if (opts?.fly !== false) mapRef.current?.flyToStation(st);
    },
    [ds],
  );

  const openTrain = useCallback(
    (tripIdx: number, opts?: { fit?: boolean }) => {
      if (!ds || !ds.trips[tripIdx]) return;
      setDrawer({ kind: 'train', tripIdx });
      setFocus({ kind: 'train', tripIdx, noFit: opts?.fit === false });
      setAddMode(false);
      if (window.innerWidth < 900) setSidebarOpen(false);
    },
    [ds],
  );

  // Clicking a live dot opens the train without moving the camera away from the live view.
  const handleSelectLiveTrain = useCallback((tripIdx: number) => openTrain(tripIdx, { fit: false }), [openTrain]);

  const openLine = useCallback(
    (name: string) => {
      if (!ds) return;
      const line: RailLine | undefined = ds.lines.find((l) => l.name === name);
      if (!line) return;
      setDrawer({ kind: 'line', name });
      setFocus({ kind: 'line', name, stationIds: lineStationIds(ds, line) });
      setAddMode(false);
      if (window.innerWidth < 900) setSidebarOpen(false);
    },
    [ds],
  );

  const closeDrawer = useCallback(() => {
    setDrawer(null);
    setFocus(null);
  }, []);

  // ---------- custom markers ----------
  const addMarkerAt = useCallback(
    (lon: number, lat: number, name?: string) => {
      const id = newId('m');
      setMarkers((prev) => [
        ...prev,
        {
          id,
          name: name || `标记 ${prev.length + 1}`,
          note: '',
          lon: Number(lon.toFixed(5)),
          lat: Number(lat.toFixed(5)),
          color: PIN_COLORS[prev.length % PIN_COLORS.length],
        },
      ]);
      setAddMode(false);
      showToast(name ? `已把「${name}」加入图钉标记` : '已添加图钉，可在「自定义」中改名或改色');
    },
    [showToast],
  );

  const handleMapAddMarker = useCallback(
    (lon: number, lat: number) => addMarkerAt(lon, lat),
    [addMarkerAt],
  );

  const updateMarker = useCallback((id: string, patch: Partial<CustomMarker>) => {
    setMarkers((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  }, []);

  const removeMarker = useCallback((id: string) => {
    setMarkers((prev) => prev.filter((m) => m.id !== id));
  }, []);

  const moveMarker = useCallback((id: string, lon: number, lat: number) => {
    setMarkers((prev) => prev.map((m) => (m.id === id ? { ...m, lon: Number(lon.toFixed(5)), lat: Number(lat.toFixed(5)) } : m)));
  }, []);

  const focusMarker = useCallback((mk: CustomMarker) => {
    mapRef.current?.flyTo(mk.lon, mk.lat, 10.5);
  }, []);

  const handleSelectMarker = useCallback(
    (id: string) => {
      setSidebarOpen(true);
      setTab('custom');
      setAddMode(false);
      const mk = markers.find((m) => m.id === id);
      if (mk) mapRef.current?.flyTo(mk.lon, mk.lat, 10.5);
    },
    [markers],
  );

  // ---------- custom overlays ----------
  const addOverlay = useCallback(
    (input: { name: string; data: GeoJSON.FeatureCollection; features: number }) => {
      const id = newId('o');
      setOverlays((prev) => [
        ...prev,
        {
          id,
          name: input.name,
          color: OVERLAY_COLORS[prev.length % OVERLAY_COLORS.length],
          visible: true,
          features: input.features,
          data: input.data,
          createdAt: Date.now(),
        },
      ]);
      showToast(`已导入图层「${input.name}」（${input.features} 个要素）`);
    },
    [showToast],
  );

  const updateOverlay = useCallback((id: string, patch: Partial<CustomOverlay>) => {
    setOverlays((prev) => prev.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  }, []);

  const removeOverlay = useCallback((id: string) => {
    setOverlays((prev) => prev.filter((o) => o.id !== id));
  }, []);

  const focusOverlay = useCallback((ov: CustomOverlay) => {
    let minLon = 180,
      maxLon = -180,
      minLat = 90,
      maxLat = -90,
      n = 0;
    for (const f of ov.data.features || []) {
      eachCoord((f as any).geometry, (lon, lat) => {
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
        minLon = Math.min(minLon, lon);
        maxLon = Math.max(maxLon, lon);
        minLat = Math.min(minLat, lat);
        maxLat = Math.max(maxLat, lat);
        n++;
      });
    }
    if (!n) {
      showToast('该图层没有可定位的坐标');
      return;
    }
    if (maxLon - minLon < 0.01 && maxLat - minLat < 0.01) {
      mapRef.current?.flyTo(minLon, minLat, 11);
    } else {
      mapRef.current?.fitBounds([minLon, minLat, maxLon, maxLat]);
    }
  }, [showToast]);

  // ---------- journey shortcuts ----------
  const shareJourney = useCallback(async () => {
    writeHash();
    const url = window.location.href;
    try {
      await navigator.clipboard.writeText(url);
      showToast('行程链接已复制，可直接分享');
    } catch {
      showToast('复制失败，请手动复制地址栏链接');
    }
  }, [writeHash, showToast]);

  const setStationAsEndpoint = useCallback(
    (st: Station, which: 'from' | 'to') => {
      if (st.idx < 0) {
        showToast('该站不在时刻表索引中');
        return;
      }
      if (which === 'from') setFromIdx(st.idx);
      else setToIdx(st.idx);
      setTab('journey');
      setSidebarOpen(true);
      setDrawer(null);
      setFocus(null);
      setAddMode(false);
      showToast(`${which === 'from' ? '起点' : '终点'}已设为 ${st.name}`);
    },
    [showToast],
  );

  const toggleClass = (c: TrainClass) => setVisibleClasses((prev) => ({ ...prev, [c]: !prev[c] }));

  const moveLayer = (c: TrainClass, dir: -1 | 1) => {
    setLayerOrder((prev) => {
      const i = prev.indexOf(c);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  };

  const reorderLayers = (next: TrainClass[]) => {
    setLayerOrder(normalizeLayerOrder(next));
  };

  const applyPreset = (kind: 'cheap' | 'fast' | 'all') => {
    if (kind === 'cheap') {
      setVisibleClasses({ G: false, D: false, C: false, P: true });
      setLayerOrder(['P', 'C', 'D', 'G']);
    } else if (kind === 'fast') {
      setVisibleClasses({ G: true, D: true, C: true, P: true });
      setLayerOrder(['G', 'D', 'C', 'P']);
    } else {
      setVisibleClasses({ G: true, D: true, C: true, P: true });
    }
  };

  const resetFilters = () => {
    setVisibleClasses({ G: false, D: false, C: false, P: true });
    setLayerOrder(DEFAULT_LAYER_ORDER);
    setMinDep(0);
  };

  const drawerEl = useMemo(() => {
    if (!ds || !drawer) return null;
    if (drawer.kind === 'station') {
      const st = ds.stationById.get(drawer.id);
      if (!st) return null;
      return (
        <StationDrawer
          key={`station-${st.id}`}
          ds={ds}
          station={st}
          onClose={closeDrawer}
          onOpenTrain={openTrain}
          onOpenLine={openLine}
          onSetFrom={(s) => setStationAsEndpoint(s, 'from')}
          onSetTo={(s) => setStationAsEndpoint(s, 'to')}
          onAddPin={(s) => addMarkerAt(s.lon, s.lat, s.name)}
          labMode={labMode}
        />
      );
    }
    if (drawer.kind === 'train') {
      return (
        <TrainDrawer
          key={`train-${drawer.tripIdx}`}
          ds={ds}
          tripIdx={drawer.tripIdx}
          onClose={closeDrawer}
          onOpenStation={(id) => openStation(id)}
          onPlayhead={handlePlayhead}
          labMode={labMode}
        />
      );
    }
    const line = ds.lines.find((l) => l.name === drawer.name);
    if (!line) return null;
    return (
      <LineDrawer
        key={`line-${line.name}`}
        ds={ds}
        line={line}
        onClose={closeDrawer}
        onOpenStation={(id) => openStation(id)}
        onOpenLine={openLine}
      />
    );
  }, [ds, drawer, closeDrawer, openTrain, openLine, openStation, addMarkerAt, setStationAsEndpoint, handlePlayhead, labMode]);

  // ---------- loading screen ----------
  if (!ds) {
    return (
      <div className={`app theme-${theme} loading-screen`}>
        <div className="loading-inner">
          <div className="brand-mark big">
            <TrainIcon size={26} />
          </div>
          <h1>铁道图志</h1>
          <p className="loading-msg">{loadErr ? '数据加载失败' : load.msg}</p>
          <div className={`loading-bar ${loadErr ? 'is-error' : ''}`}>
            <i style={{ width: `${load.pct}%` }} />
          </div>
          {loadErr ? (
            <p className="loading-err">{loadErr}。请确认通过本地服务（npm run dev 或 npm run preview）访问本站。</p>
          ) : (
            <p className="loading-note">先加载站点与时刻表，线路几何会在后台补齐…</p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`app theme-${theme} ${drawerEl ? 'has-drawer' : ''} ${sidebarOpen ? 'has-sidebar' : ''}`}>
      <Suspense fallback={<div className="map-loading">地图加载中…</div>}>
        <MapView
          ref={mapRef}
          ds={ds}
          theme={theme}
          visibleClasses={visibleClasses}
          layerOrder={layerOrder}
          minDep={minDep}
          focus={focus}
          markers={markers}
          overlays={overlays}
          addMode={addMode}
          liveTrains={labMode && liveOn ? liveTrains : null}
          initialView={initialViewRef.current}
          onViewChange={handleViewChange}
          onSelectStation={(id) => openStation(id, { fly: false })}
          onSelectTrain={openTrain}
          onSelectLiveTrain={handleSelectLiveTrain}
          onAddMarker={handleMapAddMarker}
          onMoveMarker={moveMarker}
          onSelectMarker={handleSelectMarker}
        />
      </Suspense>

      <div className="class-bar" role="group" aria-label="地图显示的车次类型（顺序与筛选面板的叠放顺序一致）">
        {layerOrder.map((c) => {
          const on = visibleClasses[c];
          return (
            <button
              key={c}
              className={`class-chip ${on ? 'is-on' : ''}`}
              onClick={() => toggleClass(c)}
              aria-pressed={on}
              title={`${on ? '隐藏' : '显示'}${CLASS_META[c].long}`}
            >
              <i className="class-dot" style={{ background: CLASS_META[c].color }} />
              <span>{CLASS_META[c].label}</span>
            </button>
          );
        })}
      </div>

      {labMode && (
        <LiveBar
          on={liveOn}
          minute={liveMin}
          following={liveFollow}
          counts={liveCounts}
          visibleClasses={visibleClasses}
          onToggle={toggleLive}
          onScrub={scrubLive}
          onNow={liveNow}
        />
      )}

      <header className="topbar">
        <button
          className="brand"
          onClick={() => {
            setDrawer(null);
            setFocus(null);
            mapRef.current?.resetView();
          }}
          title="回到全国视图"
        >
          <span className="brand-mark">
            <TrainIcon size={18} />
          </span>
          <span className="brand-text">
            <strong>铁道图志</strong>
            <span>RAIL ATLAS</span>
          </span>
        </button>

        <SearchBox
          ds={ds}
          onPickStation={(st) => openStation(st)}
          onPickTrain={openTrain}
          onPickLine={(line) => openLine(line.name)}
          focusKey={searchFocusKey}
        />

        <div className="topbar-actions">
          <button
            className="top-btn notice-btn"
            onClick={() => setNoticeOpen(true)}
            title="查看使用边界、数据来源与隐私说明"
            aria-label="使用须知"
            aria-haspopup="dialog"
          >
            <InfoIcon size={16} />
            <span className="top-btn-label">使用须知</span>
          </button>
          {canInstall && (
            <button
              className="top-btn install-btn"
              onClick={installApp}
              title={isIOS ? '安装到主屏幕：分享 → 添加到主屏幕' : '安装到主屏幕（PWA）'}
              aria-label="安装到主屏幕"
            >
              <InstallIcon size={16} />
              <span className="top-btn-label">安装</span>
            </button>
          )}
          <button
            className="top-btn"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          >
            {theme === 'dark' ? <SunIcon size={16} /> : <MoonIcon size={16} />}
            <span className="top-btn-label">{theme === 'dark' ? '浅色' : '深色'}</span>
          </button>
          <button
            className={`top-btn ${sidebarOpen ? 'is-on' : ''}`}
            onClick={() => setSidebarOpen((v) => !v)}
            title={sidebarOpen ? '收起侧栏' : '展开侧栏'}
          >
            <PanelIcon size={16} />
            <span className="top-btn-label">面板</span>
          </button>
        </div>
      </header>

      {sidebarOpen && (
        <>
          <button className="sidebar-scrim" aria-label="收起面板" onClick={() => setSidebarOpen(false)} />
          <aside className="sidebar">
          <nav className="tabs">
            {TABS.map(({ key, label, Icon }) => (
              <button
                key={key}
                className={`tab ${tab === key ? 'is-active' : ''}`}
                onClick={() => setTab(key)}
              >
                <Icon size={15} />
                <span>{label}</span>
                {key === 'custom' && markers.length + overlays.length > 0 && (
                  <i className="tab-count">{markers.length + overlays.length}</i>
                )}
              </button>
            ))}
          </nav>
          <div className="tab-content" ref={tabContentRef}>
            <Suspense fallback={<div className="panel-loading">面板加载中…</div>}>
            {tab === 'explore' && (
              <ExplorePanel
                ds={ds}
                onOpenStation={(st) => openStation(st)}
                onOpenLine={openLine}
                onResetView={() => mapRef.current?.resetView()}
                labMode={labMode}
                onToggleLab={() => setLabMode((v) => !v)}
                liveOn={liveOn}
                onToggleLive={toggleLive}
                onOpenNotice={() => setNoticeOpen(true)}
              />
            )}
            {tab === 'filter' && (
              <FilterPanel
                ds={ds}
                visibleClasses={visibleClasses}
                layerOrder={layerOrder}
                onToggleClass={toggleClass}
                onMoveLayer={moveLayer}
                onReorderLayers={reorderLayers}
                onPreset={applyPreset}
                minDep={minDep}
                onMinDep={setMinDep}
                onReset={resetFilters}
              />
            )}
            {tab === 'journey' && (
              <JourneyPanel
                ds={ds}
                fromIdx={fromIdx}
                toIdx={toIdx}
                day={journeyDay}
                pref={journeyPref}
                onSetFrom={setFromIdx}
                onSetTo={setToIdx}
                onSetDay={setJourneyDay}
                onSetPref={setJourneyPref}
                onOpenTrain={openTrain}
                onShare={shareJourney}
              />
            )}
            {tab === 'custom' && (
              <CustomPanel
                ds={ds}
                markers={markers}
                overlays={overlays}
                addMode={addMode}
                onToggleAddMode={() => setAddMode((v) => !v)}
                onRemoveMarker={removeMarker}
                onUpdateMarker={updateMarker}
                onFocusMarker={focusMarker}
                onAddOverlay={addOverlay}
                onRemoveOverlay={removeOverlay}
                onUpdateOverlay={updateOverlay}
                onFocusOverlay={focusOverlay}
                onToast={showToast}
              />
            )}
            </Suspense>
          </div>
          </aside>
        </>
      )}

      <Suspense fallback={null}>{drawerEl}</Suspense>

      {addMode && (
        <div className="addmode-banner">
          <span className="addmode-dot" /> 点击地图放置图钉 · Esc 退出
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}

      {ds && (
        <NoticeDialog
          open={noticeOpen}
          onClose={() => setNoticeOpen(false)}
          feedVersion={ds.meta.feed_version}
          attribution={ds.meta.attribution}
        />
      )}
    </div>
  );
}
