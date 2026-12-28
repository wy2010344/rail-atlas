import { useEffect, useMemo, useState } from 'react';
import type { Dataset, Station } from '../types';
import {
  CLASS_KEYS,
  CLASS_META,
  CLASS_UI_ORDER,
  dateKeyOf,
  fmtDate,
  fmtTime,
  lineSummary,
  tripServesOn,
} from '../lib/data';
import { haversine } from '../lib/playback';
import { ArrowRightIcon, SearchIcon, TargetIcon } from './Icons';

interface Props {
  ds: Dataset;
  onOpenStation: (st: Station) => void;
  onOpenLine: (name: string) => void;
  onResetView: () => void;
  labMode: boolean;
  onToggleLab: () => void;
  liveOn: boolean;
  onToggleLive: () => void;
  onOpenNotice: () => void;
}

export default function ExplorePanel({ ds, onOpenStation, onOpenLine, onResetView, labMode, onToggleLab, liveOn, onToggleLive, onOpenNotice }: Props) {
  const [lineQ, setLineQ] = useState('');
  const [prov, setProv] = useState('');
  const [labOpen, setLabOpen] = useState(false);

  const hubs = useMemo(() => [...ds.stations].sort((a, b) => b.dep - a.dep).slice(0, 12), [ds]);

  // ---------- nearby stations (geolocation stays on the device) ----------
  const [loc, setLoc] = useState<{ lon: number; lat: number } | null>(null);
  const [locStatus, setLocStatus] = useState<'idle' | 'loading' | 'denied' | 'error'>('idle');
  const [nowMinute, setNowMinute] = useState(() => new Date().getHours() * 60 + new Date().getMinutes());
  const day = useMemo(() => dateKeyOf(new Date()), []);

  useEffect(() => {
    if (!loc) return;
    setNowMinute(new Date().getHours() * 60 + new Date().getMinutes());
    const id = window.setInterval(() => {
      setNowMinute(new Date().getHours() * 60 + new Date().getMinutes());
    }, 60000);
    return () => window.clearInterval(id);
  }, [loc]);

  const nearby = useMemo(() => {
    if (!loc) return [] as { st: Station; km: number; next: { no: string; dep: number; wait: number } | null }[];
    const nextOf = (st: Station) => {
      const entries = ds.departuresByStop.get(st.idx) || [];
      let best: { no: string; dep: number; wait: number } | null = null;
      let tomorrow: { no: string; dep: number; wait: number } | null = null;
      for (const e of entries) {
        const trip = ds.trips[e.t];
        if (!tripServesOn(ds, trip, day, e.dep)) continue;
        const dep = ((e.dep % 1440) + 1440) % 1440;
        const wait = (dep - nowMinute + 1440) % 1440;
        const cand = { no: trip.no, dep, wait };
        if (dep >= nowMinute) {
          if (!best || cand.wait < best.wait) best = cand;
        } else if (!tomorrow || cand.wait < tomorrow.wait) tomorrow = cand;
      }
      return best ?? tomorrow;
    };
    return ds.stations
      .filter((st) => st.idx >= 0)
      .map((st) => ({ st, km: haversine([loc.lon, loc.lat], [st.lon, st.lat]) }))
      .sort((a, b) => a.km - b.km)
      .slice(0, 8)
      .map(({ st, km }) => ({ st, km, next: nextOf(st) }));
  }, [ds, loc, day, nowMinute]);

  const locate = () => {
    if (!navigator.geolocation) {
      setLocStatus('error');
      return;
    }
    setLocStatus('loading');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLoc({ lon: pos.coords.longitude, lat: pos.coords.latitude });
        setLocStatus('idle');
      },
      (err) => setLocStatus(err.code === 1 ? 'denied' : 'error'),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 },
    );
  };

  const filteredLines = useMemo(() => {
    const q = lineQ.trim().toLowerCase();
    return ds.lines.filter((l) => {
      if (prov && !(l.provs || []).includes(prov)) return false;
      if (q && !l.name.toLowerCase().includes(q) && !(l.stations || []).some((s) => s.name.toLowerCase().includes(q)))
        return false;
      return true;
    });
  }, [ds.lines, lineQ, prov]);

  const shownLines = filteredLines.slice(0, 160);

  return (
    <div className="panel-body">
      <div className="hero-card">
        <div className="hero-kicker">CHINA RAILWAY ATLAS</div>
        <div className="hero-title">自己的铁路地图</div>
        <p className="hero-desc">
          全国铁路线路、车站与图定时刻表，叠加可自定义的标记与图层。点击地图上的线路或车站查看详情。
        </p>
        <div className="hero-meta">
          <span>数据快照 {ds.meta.feed_version}</span>
          <span>
            票期 {fmtDate(ds.meta.start)} — {fmtDate(ds.meta.end)}
          </span>
        </div>
      </div>

      <div className="stat-grid">
        <div className="stat">
          <div className="stat-num">{ds.meta.stations.toLocaleString()}</div>
          <div className="stat-lbl">时刻表车站</div>
        </div>
        <div className="stat">
          <div className="stat-num">{ds.meta.trips.toLocaleString()}</div>
          <div className="stat-lbl">图定车次</div>
        </div>
        <div className="stat">
          <div className="stat-num">{ds.meta.line_catalog.toLocaleString()}</div>
          <div className="stat-lbl">线路目录</div>
        </div>
        <div className="stat">
          <div className="stat-num">{ds.meta.shapes.toLocaleString()}</div>
          <div className="stat-lbl">运行径路</div>
        </div>
      </div>

      <div className="section-head">
        <span>附近车站</span>
        <button className="mini-btn" onClick={locate} disabled={locStatus === 'loading'} title="用浏览器定位查找最近车站">
          <TargetIcon size={13} /> {loc ? '重新定位' : locStatus === 'loading' ? '定位中…' : '定位'}
        </button>
      </div>
      {locStatus === 'denied' && (
        <div className="empty-hint">定位权限被拒绝。可在浏览器地址栏的站点设置中允许位置访问后重试。</div>
      )}
      {locStatus === 'error' && <div className="empty-hint">定位失败或浏览器不支持定位，请稍后重试。</div>}
      {!loc && locStatus === 'idle' && (
        <div className="note-card compact">
          <p>开启定位后，按直线距离列出最近的 8 座车站及图定下一班车（非实时到站信息）。位置只在你的设备上计算，不会上传。</p>
        </div>
      )}
      {loc && (
        <div className="nearby-list">
          {nearby.map(({ st, km, next }, i) => (
            <button className="nearby-row" key={st.id} onClick={() => onOpenStation(st)}>
              <span className="nearby-rank">{i + 1}</span>
              <span className="nearby-main">
                <span className="nearby-name">{st.name}</span>
                <span className="nearby-sub">
                  {next ? (
                    <>
                      图定下一班 <strong>{next.no}</strong> {fmtTime(next.dep)} · {next.wait < 60 ? `${next.wait} 分钟后` : `${Math.floor(next.wait / 60)} 小时后`}
                    </>
                  ) : (
                    '今日无图定车次'
                  )}
                </span>
              </span>
              <span className="nearby-km">{km < 10 ? km.toFixed(1) : Math.round(km)}<small> km</small></span>
              <ArrowRightIcon size={12} className="nearby-arrow" />
            </button>
          ))}
        </div>
      )}

      <div className="section-head">
        <span>图例与车次类型</span>
        <button className="mini-btn" onClick={onResetView} title="回到全国视图">
          <TargetIcon size={13} /> 全图
        </button>
      </div>
      <div className="legend-card">
        {CLASS_UI_ORDER.map((c) => (
          <div className="legend-row" key={c}>
            <span className="legend-line" style={{ background: CLASS_META[c].color }} />
            <span className="legend-name">{CLASS_META[c].long}</span>
            <span className="legend-count">{ds.meta.classes[c] ?? 0} 班</span>
          </div>
        ))}
        <div className="legend-row">
          <span className="legend-dot" />
          <span className="legend-name">车站（圆点越大越繁忙）</span>
          <span className="legend-count">缩放可显示更多</span>
        </div>
        <p className="legend-hint">
          线越粗表示该径路每日车次越多；默认只显示最便宜的普速（绿皮）连通网，地图左下角可随时叠加城际、动车、高铁线路，车站与站名也会跟随所开车次类型变化。
          {ds.meta.shapes_est ? `其中 ${ds.meta.shapes_est_trips} 个车次上游未提供径路，已按 OSM 铁路线网推算补全。` : ''}
        </p>
      </div>

      <div className="section-head">
        <span>繁忙枢纽</span>
        <span className="section-sub">按图定班次</span>
      </div>
      <div className="hub-list">
        {hubs.map((st, i) => (
          <button className="hub-row" key={st.id} onClick={() => onOpenStation(st)}>
            <span className={`hub-rank ${i < 3 ? 'is-top' : ''}`}>{i + 1}</span>
            <span className="hub-main">
              <span className="hub-name">{st.name}</span>
              <span className="hub-sub">
                {CLASS_KEYS.filter((c) => st[c.toLowerCase() as 'g' | 'd' | 'c' | 'p'] > 0)
                  .map((c) => `${CLASS_META[c].label} ${st[c.toLowerCase() as 'g' | 'd' | 'c' | 'p']}`)
                  .join(' · ') || '—'}
              </span>
            </span>
            <span className="hub-dep">
              {st.dep}
              <small> 班</small>
            </span>
            <ArrowRightIcon size={13} className="hub-arrow" />
          </button>
        ))}
      </div>

      <div className="section-head">
        <span>线路目录</span>
        <span className="section-sub">{ds.meta.line_catalog} 条命名线路</span>
      </div>
      <div className="line-tools">
        <div className="mini-search">
          <SearchIcon size={14} />
          <input
            value={lineQ}
            onChange={(e) => setLineQ(e.target.value)}
            placeholder="按线路名或途经车站筛选"
            spellCheck={false}
          />
        </div>
        <select value={prov} onChange={(e) => setProv(e.target.value)} aria-label="按省份筛选线路">
          <option value="">全部省份</option>
          {ds.provinces.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </div>
      <div className="line-list">
        {shownLines.map((l) => {
          const sum = lineSummary(l);
          return (
            <button className="line-row" key={l.name} onClick={() => onOpenLine(l.name)}>
              <span className="line-main">
                <span className="line-name">{l.name}</span>
                <span className="line-sub">
                  {sum.first} → {sum.last} · {l.stations.length} 站
                  {sum.km ? ` · ${sum.km}` : ''}
                </span>
              </span>
              <span className="line-prov">{(l.provs || []).slice(0, 2).join(' ')}</span>
            </button>
          );
        })}
        {filteredLines.length === 0 && <div className="empty-hint">没有匹配的线路</div>}
        {filteredLines.length > shownLines.length && (
          <div className="empty-hint">
            还有 {filteredLines.length - shownLines.length} 条，输入关键词或选择省份继续缩小范围
          </div>
        )}
      </div>

      <div className="attribution">
        {ds.meta.attribution.map((a) => (
          <div key={a}>· {a}</div>
        ))}
        <div>· 本工具仅供个人学习与出行参考，不保证数据时效与准确，请以 12306 为准。</div>
        <button className="lab-entry" onClick={() => setLabOpen((v) => !v)} aria-expanded={labOpen}>
          · 关于本工具
        </button>
        {labOpen && (
          <div className="lab-panel">
            <p>
              这是一个<strong>铁路可视化与出行规划</strong>工具：用图定时刻表展示线路、车站与径路，帮你比较车次与换乘方案。
              数据为静态快照，不含余票、实时票价与晚点，也不能代为购票；实际出行请以 12306 为准。
            </p>
            <button className="lab-link" onClick={onOpenNotice}>查看完整使用须知与数据说明</button>
            <button className={`lab-toggle ${labMode ? 'is-on' : ''}`} onClick={onToggleLab} aria-pressed={labMode}>
              <span className="lab-switch" />
              开发者模式
            </button>
            {labMode && (
              <button className={`lab-toggle ${liveOn ? 'is-on' : ''}`} onClick={onToggleLive} aria-pressed={liveOn}>
                <span className="lab-switch" />
                在途推演（按图定时刻推算的在途列车，非实时定位）
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
