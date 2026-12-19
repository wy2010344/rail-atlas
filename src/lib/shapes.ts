/**
 * Lazy shape geometry store.
 *
 * `shapes-index.json` maps every shape id to the 2° tiles it passes through.
 * A simplified overview (`shapes-lite.geojson`) is fetched once in the
 * background and drawn at country scale; detail tiles (`shapes/<key>.json`)
 * are fetched only for the cells inside the current viewport, and individual
 * shapes can be requested on demand (train highlight).
 */

export interface ShapesIndex {
  tile: number;
  origin: [number, number];
  detailZoom: number;
  cells: string[];
  sid: Record<string, string[]>;
}

export interface Bounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

const BASE = `${import.meta.env.BASE_URL}data/`;
const EMPTY_FC = { type: 'FeatureCollection', features: [] as any[] };

async function getJSON<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`加载 ${url} 失败 (${r.status})`);
  return (await r.json()) as T;
}

export class ShapeStore {
  readonly index: ShapesIndex;
  readonly detailZoom: number;
  private readonly cellSet: Set<string>;
  private readonly cellFeats = new Map<string, any[]>();
  private readonly pending = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly detail: { type: 'FeatureCollection'; features: any[] } = {
    type: 'FeatureCollection',
    features: [],
  };
  private lite: any = EMPTY_FC;
  private liteStarted = false;

  constructor(index: ShapesIndex) {
    this.index = index;
    this.detailZoom = index.detailZoom || 5.5;
    this.cellSet = new Set(index.cells);
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit() {
    for (const cb of this.listeners) {
      try {
        cb();
      } catch (err) {
        console.warn('shape store listener failed', err);
      }
    }
  }

  /** Fetch the simplified national overview once the browser is idle. */
  start() {
    if (this.liteStarted) return;
    this.liteStarted = true;
    const run = () => {
      getJSON<any>(`${BASE}shapes-lite.geojson`)
        .then((fc) => {
          this.lite = fc;
          this.emit();
        })
        .catch((e) => console.warn('线路径路概览加载失败:', e));
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 1200 });
    else setTimeout(run, 0);
  }

  liteFC(): any {
    return this.lite;
  }

  detailFC(): any {
    return this.detail;
  }

  /** Tile keys covering a lon/lat box, limited to tiles that exist. */
  cellKeysIn(b: Bounds): string[] {
    const { tile, origin } = this.index;
    const cx0 = Math.floor((b.west - origin[0]) / tile);
    const cx1 = Math.floor((b.east - origin[0]) / tile);
    const cy0 = Math.floor((b.south - origin[1]) / tile);
    const cy1 = Math.floor((b.north - origin[1]) / tile);
    const out: string[] = [];
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const key = `${cx}_${cy}`;
        if (this.cellSet.has(key)) out.push(key);
      }
    }
    return out;
  }

  ensureCells(keys: Iterable<string>) {
    const todo: string[] = [];
    for (const key of keys) {
      if (!this.cellSet.has(key) || this.cellFeats.has(key) || this.pending.has(key)) continue;
      this.pending.add(key);
      todo.push(key);
    }
    if (!todo.length) return;
    Promise.all(
      todo.map((key) =>
        getJSON<any>(`${BASE}shapes/${key}.json`)
          .then((fc) => {
            const feats = (fc.features || []) as any[];
            this.cellFeats.set(key, feats);
            for (const f of feats) this.detail.features.push(f);
          })
          .catch((e) => console.warn(`径路分片 ${key} 加载失败:`, e))
          .finally(() => this.pending.delete(key)),
      ),
    ).then(() => this.emit());
  }

  /** Make sure every tile of `sid` is requested (used by train highlight). */
  ensureShape(sid: string) {
    const cells = this.index.sid[sid];
    if (cells) this.ensureCells(cells);
  }

  /**
   * Full geometry for a shape, stitched from its tiles in path order, or null
   * if any tile has not arrived yet.
   */
  shapeGeometry(sid: string): any | null {
    const cells = this.index.sid[sid];
    if (!cells || !cells.length) return null;
    let coords: number[][] | null = null;
    for (const key of cells) {
      const feats = this.cellFeats.get(key);
      if (!feats) return null;
      const f = feats.find((x) => x.properties?.sid === sid);
      if (!f) return null;
      const c = f.geometry.coordinates as number[][];
      if (!coords) {
        coords = c.slice();
      } else {
        const last = coords[coords.length - 1];
        const first = c[0];
        const shared = Math.abs(last[0] - first[0]) < 1e-9 && Math.abs(last[1] - first[1]) < 1e-9;
        coords.push(...c.slice(shared ? 1 : 0));
      }
    }
    return coords && coords.length >= 2 ? { type: 'LineString', coordinates: coords } : null;
  }
}
