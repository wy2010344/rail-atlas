import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dataset, RailLine, Station, Trip } from '../types';
import {
  CLASS_META,
  dateKeyOf,
  fmtDuration,
  fmtTime,
  lineStationIds,
  lineSummary,
  stationClasses,
  tripCalendarText,
  tripDuration,
  tripRunsOnOrigin,
  tripServesOn,
} from '../lib/data';
import { buildProfile, haversine, positionAt } from '../lib/playback';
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
  labMode,
}: {
  ds: Dataset;
  station: Station;
  onClose: () => void;
  onOpenTrain: (tripIdx: number) => void;
  onOpenLine: (name: string) => void;
  onSetFrom: (st: Station) => void;
  onSetTo: (st: Station) => void;
  onAddPin: (st: Station) => void;
  labMode: boolean;
}) {
  const [limit, setLimit] = useState(40);
  const [view, setView] = useState<'list' | 'board'>('list');
  const [nowMin, setNowMin] = useState(() => new Date().getHours() * 60 + new Date().getMinutes());
  const todayKey = useMemo(() => dateKeyOf(new Date()), []);
  const [day, setDay] = useState(todayKey);
  const dayInput = day ? `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}` : '';
  const toInput = (k: string) => (k && k.length === 8 ? `${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6, 8)}` : '');
  const allEntries = useMemo(() => {
    const list = (ds.departuresByStop.get(station.idx) || []).slice();
    list.sort((a, b) => a.dep - b.dep || ds.trips[a.t].no.localeCompare(ds.trips[b.t].no));
    return list;
  }, [ds, station.idx]);
  const entries = useMemo(
    () => (day ? allEntries.filter((e) => tripServesOn(ds, ds.trips[e.t], day, e.dep)) : allEntries),
    [allEntries, ds, day],
  );

  useEffect(() => {
    if (!labMode && view === 'board') setView('list');
  }, [labMode, view]);

  useEffect(() => {
    if (view !== 'board') return;
    const tick = () => setNowMin(new Date().getHours() * 60 + new Date().getMinutes());
    tick();
    const id = window.setInterval(tick, 20000);
    return () => window.clearInterval(id);
  }, [view]);

  const boardRows = useMemo(() => {
    const now = ((nowMin % 1440) + 1440) % 1440;
    return entries
      .map((e) => {
        const depMin = ((e.dep % 1440) + 1440) % 1440;
        return { e, depMin, delta: (depMin - now + 1440) % 1440 };
      })
      .filter((x) => x.delta <= 180 || x.delta >= 1430)
      .sort((a, b) => a.delta - b.delta)
      .slice(0, 14);
  }, [entries, nowMin]);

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
          <span className="block-sub">
            {day ? `${entries.length} 班开行 · 图定 ${allEntries.length}` : `${entries.length} 班图定列车`}
          </span>
        </div>
        {labMode && (
          <div className="view-seg" role="group" aria-label="时刻表视图">
            <button className={view === 'list' ? 'is-on' : ''} onClick={() => setView('list')} aria-pressed={view === 'list'}>
              列表
            </button>
            <button className={view === 'board' ? 'is-on' : ''} onClick={() => setView('board')} aria-pressed={view === 'board'}>
              车站大屏
            </button>
          </div>
        )}
        <div className="dep-date-row">
          <input
            className="date-input"
            type="date"
            value={dayInput}
            min={toInput(ds.meta.start)}
            max={toInput(ds.meta.end)}
            onChange={(e) => {
              setDay(e.target.value.replace(/-/g, ''));
              setLimit(40);
            }}
            aria-label="发车日期"
          />
          <button className="mini-btn" onClick={() => setDay(todayKey)} disabled={day === todayKey}>
            今天
          </button>
          {day && (
            <button className="mini-btn" onClick={() => setDay('')} title="显示图定全部车次">
              不限
            </button>
          )}
        </div>
        {entries.length === 0 && <div className="empty-hint">所选日期该站没有图定列车开行。</div>}
        {labMode && view === 'board' ? (
          <div className="board-screen">
            <div className="board-head">
              <span>车次</span>
              <span>开往</span>
              <span>发车 / 状态</span>
            </div>
            {boardRows.length === 0 && <div className="board-empty">当前时段无发车信息</div>}
            {boardRows.map(({ e, depMin, delta }) => {
              const trip = ds.trips[e.t];
              const lastStop = trip.st[trip.st.length - 1];
              const dest = ds.stationByIdx.get(lastStop[0])?.name || trip.h;
              const status = delta >= 1430 ? '已发车' : delta <= 10 ? '即将发车' : delta <= 30 ? '候车中' : '预告';
              return (
                <button className={`board-row is-${status === '已发车' ? 'gone' : status === '即将发车' ? 'soon' : 'normal'}`} key={`${e.t}-${e.pos}`} onClick={() => onOpenTrain(e.t)}>
                  <span className="board-no" style={{ color: CLASS_META[trip.c].color }}>
                    {trip.no}
                  </span>
                  <span className="board-dest">{dest}</span>
                  <span className="board-time">
                    <strong>{fmtTime(depMin)}</strong>
                    <small>{status === '已发车' ? '已发车' : delta === 0 ? '此刻' : `${delta} 分`}</small>
                  </span>
                </button>
              );
            })}
            <div className="board-foot">按图定时刻滚动 · {fmtTime(nowMin)} 更新 · 非实时状态</div>
          </div>
        ) : (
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
        )}
      </div>
      <div className="drawer-foot">
        时刻表为 {ds.meta.feed_version} 快照的图定计划{day ? '，已按所选日期过滤' : '，当前显示图定全部车次'}；不含余票与晚点，实际开行请以 12306 为准。
      </div>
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
  onPlayhead,
  labMode,
}: {
  ds: Dataset;
  tripIdx: number;
  onClose: () => void;
  onOpenStation: (id: string) => void;
  onPlayhead?: (pos: { lon: number; lat: number } | null) => void;
  labMode: boolean;
}) {
  const trip: Trip | undefined = ds.trips[tripIdx];
  const [simTick, setSimTick] = useState(0);
  const [minute, setMinute] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [stopView, setStopView] = useState<'list' | 'profile'>('list');

  // geometry may arrive from a detail tile after the drawer opens
  useEffect(() => {
    const unsub = ds.shapes.subscribe(() => setSimTick((t) => t + 1));
    if (trip?.s) ds.shapes.ensureShape(trip.s);
    return unsub;
  }, [ds, trip?.s]);

  const profile = useMemo(() => {
    if (!trip?.s) return null;
    const g = ds.shapes.shapeGeometry(trip.s);
    return g ? buildProfile(ds, trip, g) : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ds, trip, simTick]);

  // Cumulative km per stop: use the mapped shape when available, otherwise
  // accumulate great-circle distances between consecutive stations.
  const stopKm = useMemo(() => {
    if (!trip) return [] as number[];
    let acc = 0;
    return trip.st.map((s, i) => {
      if (i > 0) {
        const a = ds.stationByIdx.get(trip.st[i - 1][0]);
        const b = ds.stationByIdx.get(s[0]);
        if (a && b) acc += haversine([a.lon, a.lat], [b.lon, b.lat]);
      }
      return profile?.stopPos?.[i] ?? acc;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ds, trip, profile]);

  const firstDep = trip?.st[0]?.[2] ?? 0;
  const lastArr = trip?.st.length ? trip.st[trip.st.length - 1][1] : 0;
  const simMin = minute ?? firstDep;
  // Speed is expressed as "whole trip in N seconds" so both short and long
  // trains stay watchable; `speed` is minutes of timetable per second.
  const duration = Math.max(1, lastArr - firstDep);
  const speedChoices = [30, 12, 4].map((sec) => ({ label: `全程 ${sec} 秒`, rate: duration / sec }));
  const speed = speedChoices[speedIdx]?.rate ?? duration / 12;

  useEffect(() => {
    if (!playing || !trip || !labMode) return;
    let last = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const dt = Math.min(0.25, (now - last) / 1000);
      last = now;
      setMinute((m) => {
        const cur = (m ?? firstDep) + dt * speed;
        if (cur >= lastArr) {
          setPlaying(false);
          return lastArr;
        }
        return cur;
      });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, trip, firstDep, lastArr, labMode]);

  useEffect(() => {
    if (!trip || !onPlayhead) return;
    if (!labMode || minute == null) {
      onPlayhead(null);
      return;
    }
    const pos = positionAt(ds, trip, profile, minute);
    onPlayhead(pos ? { lon: pos.lon, lat: pos.lat } : null);
  }, [ds, trip, profile, minute, onPlayhead, labMode]);

  useEffect(
    () => () => {
      onPlayhead?.(null);
    },
    [onPlayhead],
  );

  if (!trip) return null;
  const first = trip.st[0];
  const last = trip.st[trip.st.length - 1];
  const origin = ds.stationByIdx.get(first[0]);
  const dest = ds.stationByIdx.get(last[0]);
  const cal = trip.k >= 0 ? ds.calendars[trip.k] : [];
  const runsToday = trip.k < 0 ? null : tripRunsOnOrigin(ds, trip, dateKeyOf(new Date()));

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
        {runsToday === true && <span className="pill pill-strong">今日开行</span>}
        {runsToday === false && <span className="pill">今日停运</span>}
      </div>
      <div className="cal-line">
        开行日期：{tripCalendarText(ds, trip)}（快照 {ds.meta.feed_version}）
      </div>

      {labMode && <div className="drawer-block sim-block">
        <div className="block-head">
          <span>运行模拟</span>
          <span className="block-sub">
            {fmtTime(simMin)} · {simMin >= lastArr ? '已到达' : simMin <= firstDep ? '待发' : '运行中'}
            {profile ? '' : ' · 径路加载中'}
          </span>
        </div>
        <div className="sim-controls">
          <button
            className="primary-btn sim-play"
            onClick={() => {
              if (playing) {
                setPlaying(false);
                return;
              }
              if (minute == null || minute >= lastArr) setMinute(firstDep);
              setPlaying(true);
            }}
          >
            {playing ? '暂停' : '播放'}
          </button>
          <div className="pref-seg sim-speed" role="group" aria-label="模拟速度">
            {speedChoices.map((s, i) => (
              <button
                key={s.label}
                className={`pref-btn ${speedIdx === i ? 'is-on' : ''}`}
                onClick={() => setSpeedIdx(i)}
                aria-pressed={speedIdx === i}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
        <input
          className="sim-slider"
          type="range"
          min={firstDep}
          max={lastArr}
          step={1}
          value={Math.round(simMin)}
          onChange={(e) => {
            setPlaying(false);
            setMinute(Number(e.target.value));
          }}
          aria-label="模拟时刻"
        />
        <div className="sim-info">
          {simMin >= lastArr ? (
            <>已到达 {dest?.name || '终点'}</>
          ) : (
            (() => {
              let nextIdx = trip.st.length - 1;
              for (let i = 0; i < trip.st.length - 1; i++) {
                if (simMin <= trip.st[i + 1][1]) {
                  nextIdx = i + 1;
                  break;
                }
              }
              const nextSt = ds.stationByIdx.get(trip.st[nextIdx][0]);
              const arr = trip.st[nextIdx][1];
              return (
                <>
                  下一站 <strong>{nextSt?.name || '—'}</strong> · {fmtTime(arr)} 到达（还有{' '}
                  {fmtDuration(Math.max(0, arr - simMin))}）
                </>
              );
            })()
          )}
        </div>
      </div>}

      <div className="drawer-block">
        <div className="block-head stop-head">
          <span>停站时刻</span>
          <span className="stop-cols">
            <span>到达</span>
            <span>出发</span>
          </span>
        </div>
        <div className="view-seg" role="group" aria-label="停站视图">
          <button className={stopView === 'list' ? 'is-on' : ''} onClick={() => setStopView('list')} aria-pressed={stopView === 'list'}>
            时刻表
          </button>
          <button className={stopView === 'profile' ? 'is-on' : ''} onClick={() => setStopView('profile')} aria-pressed={stopView === 'profile'}>
            运行剖面
          </button>
        </div>
        {stopView === 'profile' ? (
          <div className="profile-list">
            {trip.st.map((s, i) => {
              const st = ds.stationByIdx.get(s[0]);
              const isFirst = i === 0;
              const isLast = i === trip.st.length - 1;
              const dwell = isFirst || isLast ? 0 : Math.max(0, s[2] - s[1]);
              const pct = duration > 0 ? Math.max(0, Math.min(100, ((s[1] - firstDep) / duration) * 100)) : 0;
              return (
                <button className="profile-row" key={`${s[0]}-${i}`} onClick={() => st && onOpenStation(st.id)} disabled={!st}>
                  <span className="profile-rail">
                    <i />
                    {!isLast && <b />}
                  </span>
                  <span className="profile-seq">{i + 1}</span>
                  <span className="profile-body">
                    <span className="profile-line1">
                      <strong>{st?.name || s[0]}</strong>
                      <span className="profile-km">{stopKm[i] != null ? `${Math.round(stopKm[i])} km` : '—'}</span>
                    </span>
                    <span className="profile-line2">
                      {isFirst ? '始发' : `${fmtTime(s[1])} 到`} · {isLast ? '终到' : `${fmtTime(s[2])} 发`} · 停 {dwell} 分
                    </span>
                    <span className="profile-bar"><i style={{ width: `${pct}%` }} /></span>
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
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
        )}
      </div>
      <div className="drawer-foot">
        点击任意停站可查看该站详情与发车时刻。本车次图定时刻与径路仅供规划参考（部分径路可能为推算），请以 12306 实际开行为准。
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
