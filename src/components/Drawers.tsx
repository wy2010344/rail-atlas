import { useMemo, useState } from 'react';
import type { Dataset, RailLine, Station, Trip } from '../types';
import {
  CLASS_META,
  fmtDuration,
  fmtTime,
  lineStationIds,
  lineSummary,
  stationClasses,
  tripCalendarText,
  tripDuration,
} from '../lib/data';
import { ArrowRightIcon, CloseIcon, CompassIcon, PinIcon, TrainIcon } from './Icons';

/* ------------------------------------------------------------------ */
/* Station drawer                                                      */
/* ------------------------------------------------------------------ */

export function StationDrawer({
  ds,
  station,
  onClose,
  onOpenTrain,
  onOpenLine,
  onSetFrom,
  onSetTo,
  onAddPin,
}: {
  ds: Dataset;
  station: Station;
  onClose: () => void;
  onOpenTrain: (tripIdx: number) => void;
  onOpenLine: (name: string) => void;
  onSetFrom: (st: Station) => void;
  onSetTo: (st: Station) => void;
  onAddPin: (st: Station) => void;
}) {
  const [limit, setLimit] = useState(40);
  const entries = useMemo(() => {
    const list = (ds.departuresByStop.get(station.idx) || []).slice();
    list.sort((a, b) => a.dep - b.dep || ds.trips[a.t].no.localeCompare(ds.trips[b.t].no));
    return list;
  }, [ds, station.idx]);

  const clsCounts = stationClasses(station);

  return (
    <aside className="drawer" key="station-drawer">
      <div className="drawer-head">
        <div className="drawer-kicker">车站 · {station.id}</div>
        <button className="icon-btn" onClick={onClose} aria-label="关闭">
          <CloseIcon size={16} />
        </button>
      </div>
      <h2 className="drawer-title">{station.name}</h2>
      <div className="drawer-sub">
        {station.py ? (
          <>
            <span className="pinyin-tag">拼音</span>
            <span className="pinyin-text">{station.py}</span>
          </>
        ) : (
          '暂无拼音'
        )}
      </div>
      <div className="drawer-tags">
        <span className="pill pill-strong">{station.dep} 班 / 日 图定</span>
        {clsCounts.map((x) => (
          <span className="pill" key={x.c}>
            <i className="pill-dot" style={{ background: CLASS_META[x.c].color }} />
            {CLASS_META[x.c].label} {x.n}
          </span>
        ))}
      </div>

      <div className="action-row">
        <button className="action-btn" onClick={() => onSetFrom(station)} disabled={station.idx < 0}>
          <CompassIcon size={14} /> 设为起点
        </button>
        <button className="action-btn" onClick={() => onSetTo(station)} disabled={station.idx < 0}>
          <CompassIcon size={14} /> 设为终点
        </button>
        <button className="action-btn" onClick={() => onAddPin(station)}>
          <PinIcon size={14} /> 图钉
        </button>
      </div>

      {station.lines.length > 0 && (
        <div className="drawer-block">
          <div className="block-head">所属线路</div>
          <div className="tag-wrap">
            {station.lines.map((ln) => (
              <button className="line-chip" key={ln} onClick={() => onOpenLine(ln)}>
                {ln}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="drawer-block">
        <div className="block-head">
          <span>发车时刻表</span>
          <span className="block-sub">{entries.length} 班图定列车</span>
        </div>
        <div className="dep-list">
          {entries.slice(0, limit).map((e) => {
            const trip = ds.trips[e.t];
            const lastStop = trip.st[trip.st.length - 1];
            const dest = ds.stationByIdx.get(lastStop[0])?.name || trip.h;
            return (
              <button className="dep-row" key={`${e.t}-${e.pos}`} onClick={() => onOpenTrain(e.t)}>
                <span className="dep-time">{fmtTime(e.dep)}</span>
                <span className="badge" style={{ background: CLASS_META[trip.c].color }}>
                  {trip.no}
                </span>
                <span className="dep-dest">开往 {dest}</span>
                <ArrowRightIcon size={12} className="dep-arrow" />
              </button>
            );
          })}
          {entries.length === 0 && <div className="empty-hint">该站暂无时刻表数据</div>}
          {entries.length > limit && (
            <button className="ghost-btn" onClick={() => setLimit((n) => n + 60)}>
              显示更多（还有 {entries.length - limit} 班）
            </button>
          )}
        </div>
      </div>
      <div className="drawer-foot">时刻表为 {ds.meta.feed_version} 快照的图定计划，不区分开行日期。</div>
    </aside>
  );
}

/* ------------------------------------------------------------------ */
/* Train drawer                                                        */
/* ------------------------------------------------------------------ */

export function TrainDrawer({
  ds,
  tripIdx,
  onClose,
  onOpenStation,
}: {
  ds: Dataset;
  tripIdx: number;
  onClose: () => void;
  onOpenStation: (id: string) => void;
}) {
  const trip: Trip | undefined = ds.trips[tripIdx];
  if (!trip) return null;
  const first = trip.st[0];
  const last = trip.st[trip.st.length - 1];
  const origin = ds.stationByIdx.get(first[0]);
  const dest = ds.stationByIdx.get(last[0]);
  const cal = trip.k >= 0 ? ds.calendars[trip.k] : [];

  return (
    <aside className="drawer" key="train-drawer">
      <div className="drawer-head">
        <div className="drawer-kicker">车次 · {CLASS_META[trip.c].long}</div>
        <button className="icon-btn" onClick={onClose} aria-label="关闭">
          <CloseIcon size={16} />
        </button>
      </div>
      <div className="train-title-row">
        <span className="train-no" style={{ background: CLASS_META[trip.c].color }}>
          {trip.no}
        </span>
        <div className="train-route">
          <div className="train-route-main">
            {origin?.name || '—'} <ArrowRightIcon size={14} /> {dest?.name || trip.h || '—'}
          </div>
          <div className="train-route-sub">
            {trip.s ? (trip.s.startsWith('est-') ? '推算径路 · 依据既有径路网还原' : `图定径路 · ${trip.s}`) : '无几何'}
          </div>
        </div>
      </div>
      <div className="drawer-tags">
        <span className="pill pill-strong">停站 {trip.st.length} 站</span>
        <span className="pill">全程 {fmtDuration(tripDuration(trip))}</span>
        <span className="pill">开行 {cal.length} 天</span>
      </div>
      <div className="cal-line">
        开行日期：{tripCalendarText(ds, trip)}（快照 {ds.meta.feed_version}）
      </div>

      <div className="drawer-block">
        <div className="block-head stop-head">
          <span>停站时刻</span>
          <span className="stop-cols">
            <span>到达</span>
            <span>出发</span>
          </span>
        </div>
        <div className="stop-list">
          {trip.st.map((s, i) => {
            const st = ds.stationByIdx.get(s[0]);
            const [arr, dep] = [s[1], s[2]];
            const isFirst = i === 0;
            const isLast = i === trip.st.length - 1;
            return (
              <button
                key={`${s[0]}-${i}`}
                className={`stop-row ${isFirst || isLast ? 'is-end' : ''}`}
                onClick={() => st && onOpenStation(st.id)}
                disabled={!st}
              >
                <span className="stop-rail">
                  <span className="stop-dot" />
                  {!isLast && <span className="stop-line" />}
                </span>
                <span className="stop-seq">{i + 1}</span>
                <span className="stop-name">{st?.name || s[0]}</span>
                <span className="stop-times">
                  <span className="st-arr">{isFirst ? '—' : fmtTime(arr)}</span>
                  <span className="st-dep">{isLast ? '—' : fmtTime(dep)}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="drawer-foot">
        点击任意停站可查看该站详情与发车时刻。本车次图定时刻仅供参考，请以 12306 实际开行为准。
      </div>
    </aside>
  );
}

/* ------------------------------------------------------------------ */
/* Line drawer                                                         */
/* ------------------------------------------------------------------ */

export function LineDrawer({
  ds,
  line,
  onClose,
  onOpenStation,
  onOpenLine,
}: {
  ds: Dataset;
  line: RailLine;
  onClose: () => void;
  onOpenStation: (id: string) => void;
  onOpenLine: (name: string) => void;
}) {
  const sum = lineSummary(line);
  const matched = useMemo(() => new Set(lineStationIds(ds, line)), [ds, line]);
  const connLines = useMemo(() => {
    const counter = new Map<string, number>();
    for (const s of line.stations) for (const c of s.conn || []) counter.set(c, (counter.get(c) || 0) + 1);
    return Array.from(counter.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([n]) => n)
      .filter((n) => ds.lines.some((l) => l.name === n));
  }, [ds, line]);

  return (
    <aside className="drawer" key="line-drawer">
      <div className="drawer-head">
        <div className="drawer-kicker">铁路线路</div>
        <button className="icon-btn" onClick={onClose} aria-label="关闭">
          <CloseIcon size={16} />
        </button>
      </div>
      <h2 className="drawer-title">{line.name}</h2>
      <div className="drawer-sub">
        {sum.first} → {sum.last} · 共 {line.stations.length} 站
        {sum.km ? ` · ${sum.km}` : ''}
      </div>
      <div className="drawer-tags">
        {(line.provs || []).map((p) => (
          <span className="pill" key={p}>
            {p}
          </span>
        ))}
        <span className="pill pill-strong">地图已高亮 {matched.size} 站</span>
      </div>

      {connLines.length > 0 && (
        <div className="drawer-block">
          <div className="block-head">
            <span>交汇 / 连接线路</span>
          </div>
          <div className="tag-wrap">
            {connLines.map((n) => (
              <button className="line-chip" key={n} onClick={() => onOpenLine(n)}>
                {n}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="drawer-block">
        <div className="block-head">
          <span>沿线车站</span>
          <span className="block-sub">里程</span>
        </div>
        <div className="line-station-list">
          {line.stations.map((s, i) => {
            const st = ds.stationByName.get(s.name);
            const clickable = st && matched.has(st.id);
            return (
              <button
                key={`${s.name}-${i}`}
                className={`ls-row ${clickable ? '' : 'is-static'}`}
                onClick={() => clickable && st && onOpenStation(st.id)}
                disabled={!clickable}
              >
                <span className="ls-idx">{i + 1}</span>
                <span className="ls-main">
                  <span className="ls-name">{s.name}</span>
                  <span className="ls-sub">
                    {[s.city, s.prov].filter(Boolean).join(' · ') || s.code}
                  </span>
                </span>
                <span className="ls-km">{s.km || '—'}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="drawer-foot">线路目录来自开源铁路线路资料；地图高亮仅包含能在时刻表中匹配到坐标的车站。</div>
    </aside>
  );
}
