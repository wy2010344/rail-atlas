import { useRef, useState } from 'react';
import type { CustomMarker, CustomOverlay, Dataset } from '../types';
import { DownloadIcon, LayersIcon, PinIcon, TargetIcon, TrashIcon, UploadIcon } from './Icons';

interface Props {
  ds: Dataset;
  markers: CustomMarker[];
  overlays: CustomOverlay[];
  addMode: boolean;
  onToggleAddMode: () => void;
  onRemoveMarker: (id: string) => void;
  onUpdateMarker: (id: string, patch: Partial<CustomMarker>) => void;
  onFocusMarker: (mk: CustomMarker) => void;
  onAddOverlay: (input: { name: string; data: GeoJSON.FeatureCollection; features: number }) => void;
  onRemoveOverlay: (id: string) => void;
  onUpdateOverlay: (id: string, patch: Partial<CustomOverlay>) => void;
  onFocusOverlay: (ov: CustomOverlay) => void;
  onToast: (msg: string) => void;
}

const OVERLAY_COLORS = ['#38bdf8', '#f472b6', '#facc15', '#4ade80', '#fb923c', '#a78bfa'];

function normalizeGeoJSON(obj: any): GeoJSON.FeatureCollection {
  if (!obj || typeof obj !== 'object') throw new Error('不是合法的 JSON 对象');
  const isGeom = (t: string) =>
    ['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon'].includes(t);
  if (obj.type === 'FeatureCollection' && Array.isArray(obj.features)) {
    const features = obj.features.filter((f: any) => f && f.type === 'Feature' && f.geometry && isGeom(f.geometry.type));
    if (!features.length) throw new Error('没有可显示的几何要素（仅支持点、线、面）');
    return { type: 'FeatureCollection', features };
  }
  if (obj.type === 'Feature' && obj.geometry && isGeom(obj.geometry.type)) {
    return { type: 'FeatureCollection', features: [obj] };
  }
  if (isGeom(obj.type)) {
    return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: obj }] };
  }
  throw new Error('仅支持 GeoJSON：FeatureCollection / Feature / Geometry');
}

export default function CustomPanel({
  ds,
  markers,
  overlays,
  addMode,
  onToggleAddMode,
  onRemoveMarker,
  onUpdateMarker,
  onFocusMarker,
  onAddOverlay,
  onRemoveOverlay,
  onUpdateOverlay,
  onFocusOverlay,
  onToast,
}: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  const handleFile = async (file: File) => {
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error('文件超过 2MB，请先裁剪后再导入');
      const text = await file.text();
      let obj: any;
      try {
        obj = JSON.parse(text);
      } catch {
        throw new Error('文件不是合法 JSON');
      }
      const fc = normalizeGeoJSON(obj);
      const count = (fc as any).features.filter((f: any) => f.geometry?.type !== 'GeometryCollection').length;
      const name = file.name.replace(/\.(geo)?json$/i, '') || '自定义图层';
      onAddOverlay({ name, data: fc, features: count });
    } catch (e: any) {
      onToast(`导入失败：${e?.message || e}`);
    }
  };

  const exportAll = () => {
    const blob = new Blob(
      [JSON.stringify({ app: 'railmap', exportedAt: new Date().toISOString(), markers, overlays }, null, 2)],
      { type: 'application/json' },
    );
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'railmap-custom.json';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    onToast('已导出标记与图层（JSON）');
  };

  return (
    <div className="panel-body">
      <div className="panel-title-row">
        <h2 className="panel-title">自定义</h2>
        <button className="mini-btn" onClick={exportAll} disabled={!markers.length && !overlays.length}>
          <DownloadIcon size={13} /> 导出
        </button>
      </div>

      <div className="section-head">
        <span>图钉标记</span>
        <span className="section-sub">{markers.length} 个</span>
      </div>
      <button className={`add-pin-btn ${addMode ? 'is-active' : ''}`} onClick={onToggleAddMode}>
        <PinIcon size={15} />
        {addMode ? '点击地图放置标记…（再点此按钮退出）' : '在地图上取点添加标记'}
      </button>
      {addMode && <p className="inline-tip">在地图上任意位置点击即可落下一枚图钉，标记会保存在本机浏览器中。</p>}

      <div className="marker-list">
        {markers.length === 0 && <div className="empty-hint">还没有标记。点击上方按钮，在地图上点选你的第一个地点。</div>}
        {markers.map((mk) => (
          <div className="marker-item" key={mk.id}>
            <div className="marker-row">
              <input
                type="color"
                className="color-input"
                value={mk.color}
                onChange={(e) => onUpdateMarker(mk.id, { color: e.target.value })}
                title="标记颜色"
                aria-label="标记颜色"
              />
              <input
                className="marker-name"
                value={mk.name}
                onChange={(e) => onUpdateMarker(mk.id, { name: e.target.value })}
                placeholder="标记名称"
                aria-label="标记名称"
              />
              <button className="icon-btn" onClick={() => onFocusMarker(mk)} title="定位" aria-label="定位标记">
                <TargetIcon size={14} />
              </button>
              <button className="icon-btn danger" onClick={() => onRemoveMarker(mk.id)} title="删除" aria-label="删除标记">
                <TrashIcon size={14} />
              </button>
            </div>
            <div className="marker-sub">
              <input
                className="marker-note"
                value={mk.note}
                onChange={(e) => onUpdateMarker(mk.id, { note: e.target.value })}
                placeholder="备注（可选）"
                aria-label="标记备注"
              />
              <span className="marker-coord">
                {mk.lat.toFixed(4)}, {mk.lon.toFixed(4)}
              </span>
            </div>
          </div>
        ))}
      </div>

      <div className="section-head">
        <span>自定义图层</span>
        <span className="section-sub">{overlays.length} 个</span>
      </div>
      <div
        className={`dropzone ${dragOver ? 'is-drag' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const f = e.dataTransfer.files?.[0];
          if (f) void handleFile(f);
        }}
      >
        <LayersIcon size={16} />
        <span>拖入 GeoJSON 文件，或</span>
        <label className="link-btn">
          <UploadIcon size={13} /> 选择文件
          <input
            ref={fileRef}
            type="file"
            accept=".geojson,.json,application/geo+json,application/json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFile(f);
              e.target.value = '';
            }}
          />
        </label>
      </div>
      <p className="inline-tip">支持点、线、面（Point / LineString / Polygon），坐标须为 WGS84（与 OpenStreetMap 一致），最大 2MB。</p>

      <div className="overlay-list">
        {overlays.length === 0 && <div className="empty-hint">你导入的 GeoJSON 图层会显示在这里，并可随时开关或改色。</div>}
        {overlays.map((ov) => (
          <div className={`overlay-item ${ov.visible ? '' : 'is-off'}`} key={ov.id}>
            <div className="overlay-row">
              <input
                type="checkbox"
                checked={ov.visible}
                onChange={(e) => onUpdateOverlay(ov.id, { visible: e.target.checked })}
                title="显示 / 隐藏"
                aria-label="显示或隐藏图层"
              />
              <input
                type="color"
                className="color-input"
                value={ov.color}
                onChange={(e) => onUpdateOverlay(ov.id, { color: e.target.value })}
                title="图层颜色"
                aria-label="图层颜色"
              />
              <span className="overlay-name" title={ov.name}>
                {ov.name}
              </span>
              <button className="icon-btn" onClick={() => onFocusOverlay(ov)} title="缩放到图层" aria-label="缩放到图层">
                <TargetIcon size={14} />
              </button>
              <button
                className="icon-btn danger"
                onClick={() => onRemoveOverlay(ov.id)}
                title="删除图层"
                aria-label="删除图层"
              >
                <TrashIcon size={14} />
              </button>
            </div>
            <div className="overlay-sub">
              {ov.features} 个要素 · {new Date(ov.createdAt).toLocaleDateString('zh-CN')}
            </div>
          </div>
        ))}
      </div>

      <div className="note-card">
        <strong>本地持久化</strong>
        <p>
          标记与图层保存在当前浏览器的 localStorage 中，不会上传到任何服务器；清除站点数据或更换浏览器前请先点击右上角「导出」备份。
          {overlays.length > 0 && ' 共已载入 ' + overlays.reduce((n, o) => n + o.features, 0) + ' 个自定义要素。'}
        </p>
      </div>
    </div>
  );
}
