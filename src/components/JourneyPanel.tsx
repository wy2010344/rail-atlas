import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dataset, Station } from '../types';
import { CLASS_META, dateKeyOf, fmtDuration, fmtTime, stationSearch } from '../lib/data';
import { planJourney, type JourneyPref, type JourneyResult, type Leg, type TransferPlan } from '../lib/journey';
import { ArrowRightIcon, CloseIcon, CompassIcon, InfoIcon, SearchIcon, SwapIcon } from './Icons';

interface Props {
  ds: Dataset;
  fromIdx: number | null;
  toIdx: number | null;
  day: string;
  pref: JourneyPref;
  onSetFrom: (idx: number | null) => void;
  onSetTo: (idx: number | null) => void;
  onSetDay: (day: string) => void;
  onSetPref: (pref: JourneyPref) => void;
  onOpenTrain: (tripIdx: number) => void;
  onShare: () => void;
}

function StationPicker({
  ds,
  value,
  onChange,
  placeholder,
}: {
  ds: Dataset;
  value: number | null;
  onChange: (idx: number | null) => void;
  placeholder: string;
}) {
  const selected = value != null ? ds.stationByIdx.get(value) : null;
  const [text, setText] = useState(selected?.name || '');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setText(selected?.name || '');
  }, [selected?.name]);

  useEffect(() => {
    setActive(0);
  }, [text, open]);

  const options = useMemo(() => {
    const q = text.trim();
    if (q && q !== selected?.name) return stationSearch(ds, q, 14);
    return ds.stations.slice(0, 14);
  }, [ds, text, selected?.name]);

  const pick = (st: Station) => {
    onChange(st.idx);
    setText(st.name);
    setOpen(false);
    inputRef.current?.blur();
  };

  return (
    <div className="picker">
      <SearchIcon size={14} className="picker-icon" />
      <input
        ref={inputRef}
        value={text}
        placeholder={placeholder}
        spellCheck={false}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 140)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setActive((a) => Math.min(options.length - 1, a + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === 'Enter') {
            if (open && options[active]) {
              e.preventDefault();
              pick(options[active]);
            }
          } else if (e.key === 'Escape') {
            setOpen(false);
            inputRef.current?.blur();
          }
        }}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          if (selected && e.target.value !== selected.name) onChange(null);
        }}
      />
      {text && (
        <button
          className="picker-clear"
          aria-label="清空"
          onMouseDown={(e) => {
            e.preventDefault();
            setText('');
            onChange(null);
            setOpen(true);
            inputRef.current?.focus();
          }}
        >
          <CloseIcon size={12} />
        </button>
      )}
      {open && (
        <div className="picker-dropdown" onMouseDown={(e) => e.preventDefault()}>
          {options.length === 0 && <div className="search-empty">没有匹配的车站</div>}
          {options.map((st, i) => (
            <button
              className={`picker-option ${i === active ? 'is-active' : ''}`}
              key={st.id}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(st)}
            >
              <span className="picker-name">{st.name}</span>
              <span className="picker-meta">{st.dep} 班/日</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function LegRow({ ds, leg, onClick }: { ds: Dataset; leg: Leg; onClick: () => void }) {
  const from = ds.stationByIdx.get(leg.fromIdx)?.name || '';
  const to = ds.stationByIdx.get(leg.toIdx)?.name || '';
  return (
    <button className="leg-row" onClick={onClick}>
      <span className="leg-times">
        <span className="leg-time">{fmtTime(leg.dep)}</span>
        <span className="leg-arrow">
          <ArrowRightIcon size={12} />
          <small>{fmtDuration(leg.dur)}</small>
        </span>
        <span className="leg-time">{fmtTime(leg.arr)}</span>
      </span>
      <span className="leg-meta">
        <span className="badge" style={{ background: CLASS_META[leg.c].color }} title={CLASS_META[leg.c].long}>
          {leg.no}
        </span>
        <span className="leg-cls">{CLASS_META[leg.c].label}</span>
        <span className="leg-stations">
          {from} → {to}
        </span>
      </span>
    </button>
  );
}

function TransferCard({ ds, plan, onOpenTrain }: { ds: Dataset; plan: TransferPlan; onOpenTrain: (i: number) => void }) {
  const hub = ds.stationByIdx.get(plan.hubIdx)?.name || '';
  const board = ds.stationByIdx.get(plan.leg2.fromIdx)?.name || '';
  return (
    <div className="transfer-card">
      <div className="transfer-head">
        <span>
          在 <strong>{hub}</strong> 换乘
        </span>
        <span className="transfer-total">全程 {fmtDuration(plan.total)}</span>
      </div>
      <LegRow ds={ds} leg={plan.leg1} onClick={() => onOpenTrain(plan.leg1.tripIdx)} />
      {plan.change ? (
        <div className="transfer-change">
          同城换站：{hub} → <strong>{board}</strong> · 约 {plan.change.km.toFixed(0)} km，预留 {plan.change.minutes} 分钟
        </div>
      ) : (
        <div className="transfer-wait">停留 {fmtDuration(plan.wait)}</div>
      )}
      <LegRow ds={ds} leg={plan.leg2} onClick={() => onOpenTrain(plan.leg2.tripIdx)} />
    </div>
  );
}

export default function JourneyPanel({
  ds,
  fromIdx,
  toIdx,
  day,
  pref,
  onSetFrom,
  onSetTo,
  onSetDay,
  onSetPref,
  onOpenTrain,
  onShare,
}: Props) {
  const [pair, setPair] = useState<{ a: number; b: number } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [err, setErr] = useState('');
  const todayKey = useMemo(() => dateKeyOf(new Date()), []);
  const autoRef = useRef(false);

  // A shared link (or two endpoints set from the map) runs the query straight away.
  useEffect(() => {
    if (autoRef.current || fromIdx == null || toIdx == null || fromIdx === toIdx) return;
    autoRef.current = true;
    setPair({ a: fromIdx, b: toIdx });
  }, [fromIdx, toIdx]);

  const dayInput = day ? `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}` : '';
  const toInput = (k: string) => (k && k.length === 8 ? `${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6, 8)}` : '');

  const result: JourneyResult | null = useMemo(
    () => (pair ? planJourney(ds, pair.a, pair.b, pref, day || undefined) : null),
    [ds, pair, pref, day],
  );

  const fromSt = fromIdx != null ? ds.stationByIdx.get(fromIdx) : null;
  const toSt = toIdx != null ? ds.stationByIdx.get(toIdx) : null;

  const swap = () => {
    const a = fromIdx;
    onSetFrom(toIdx);
    onSetTo(a);
    setPair(null);
  };

  const submit = () => {
    if (fromIdx == null || toIdx == null) {
      setErr('请先选择出发站和到达站');
      return;
    }
    if (fromIdx === toIdx) {
      setErr('出发站和到达站不能相同');
      return;
    }
    setErr('');
    setShowAll(false);
    setPair({ a: fromIdx, b: toIdx });
  };

  const directShown = result ? (showAll ? result.direct : result.direct.slice(0, 10)) : [];

  return (
    <div className="panel-body">
      <div className="panel-title-row">
        <h2 className="panel-title">行程查询</h2>
        <span className="section-sub">直达 · 一次换乘</span>
      </div>

      <div className="context-notice" role="note">
        <InfoIcon size={15} />
        <p>
          <strong>图定计划，非实时信息。</strong>结果不含余票、实时票价或晚点；同城换站时间为估算。实际开行与购票请以 12306 为准。
        </p>
      </div>

      <div className="journey-form">
        <div className="journey-field">
          <span className="journey-tag tag-from">起</span>
          <StationPicker ds={ds} value={fromIdx} onChange={(v) => { onSetFrom(v); setPair(null); }} placeholder="出发车站" />
        </div>
        <button className="swap-btn" onClick={swap} title="交换起终点" aria-label="交换起终点">
          <SwapIcon size={15} />
        </button>
        <div className="journey-field">
          <span className="journey-tag tag-to">终</span>
          <StationPicker ds={ds} value={toIdx} onChange={(v) => { onSetTo(v); setPair(null); }} placeholder="到达车站" />
        </div>
        <div className="pref-row">
          <span className="pref-label">出发日期</span>
          <input
            className="date-input"
            type="date"
            value={dayInput}
            min={toInput(ds.meta.start)}
            max={toInput(ds.meta.end)}
            onChange={(e) => onSetDay(e.target.value.replace(/-/g, ''))}
            aria-label="出发日期"
          />
          <button className="mini-btn" onClick={() => onSetDay(todayKey)} disabled={day === todayKey}>
            今天
          </button>
          {day && (
            <button className="mini-btn" onClick={() => onSetDay('')} title="不限定日期，显示图定全部车次">
              不限
            </button>
          )}
        </div>

        <div className="pref-row">
          <span className="pref-label">排序</span>
          <div className="pref-seg" role="group" aria-label="方案排序偏好">
            <button
              className={`pref-btn ${pref === 'cheap' ? 'is-on' : ''}`}
              onClick={() => onSetPref('cheap')}
              aria-pressed={pref === 'cheap'}
            >
              普速优先 · 省钱
            </button>
            <button
              className={`pref-btn ${pref === 'fast' ? 'is-on' : ''}`}
              onClick={() => onSetPref('fast')}
              aria-pressed={pref === 'fast'}
            >
              最快优先
            </button>
          </div>
        </div>

        <button className="primary-btn" onClick={submit}>
          <CompassIcon size={15} /> 查询方案
        </button>
        {err && <div className="form-error">{err}</div>}
      </div>

      {!result && (
        <div className="note-card">
          <strong>怎么用</strong>
          <p>
            选择任意两座开行旅客列车的车站，查询图定直达车次，并自动寻找一次中转换乘方案。也可以先在「探索」里打开车站详情，点击「设为起点 / 终点」。
          </p>
        </div>
      )}

      {result && pair && (
        <>
          <div className="journey-summary">
            <div className="js-route">
              <span>{ds.stationByIdx.get(pair.a)?.name || '—'}</span>
              <ArrowRightIcon size={14} />
              <span>{ds.stationByIdx.get(pair.b)?.name || '—'}</span>
            </div>
            <div className="js-count">
              直达 {result.direct.length} 班 · 换乘 {result.transfers.length} 组
            </div>
            <button className="ghost-btn js-share" onClick={onShare} title="复制含起终点、日期和排序偏好的链接">
              复制行程链接
            </button>
          </div>

          <div className="section-head">
            <span>直达列车</span>
            <span className="section-sub">{result.direct.length} 班</span>
          </div>
          {result.direct.length === 0 ? (
            <div className="empty-hint">
              {day ? '所选日期两站之间没有开行的直达列车' : '两站之间没有图定直达列车'}，看看下方的换乘方案或换个日期。
            </div>
          ) : (
            <>
              {pref === 'cheap' && !result.direct.some((l) => l.c === 'P') && (
                <div className="empty-hint">
                  这两站之间没有普速直达。普速列车现在多在同城的普速站发车（例如成都的普速主要在「成都龙泉驿」），可换同城其他车站再查。
                </div>
              )}
              <div className="leg-list">
                {directShown.map((leg) => (
                  <LegRow ds={ds} key={`${leg.tripIdx}-${leg.fromPos}`} leg={leg} onClick={() => onOpenTrain(leg.tripIdx)} />
                ))}
                {result.direct.length > 10 && (
                  <button className="ghost-btn" onClick={() => setShowAll((v) => !v)}>
                    {showAll ? '收起' : `展开全部 ${result.direct.length} 班`}
                  </button>
                )}
              </div>
            </>
          )}

          <div className="section-head">
            <span>一次换乘</span>
            <span className="section-sub">{result.transfers.length} 组推荐</span>
          </div>
          {result.transfers.length === 0 ? (
            <div className="empty-hint">未找到当天可衔接的一次换乘方案。</div>
          ) : (
            <div className="transfer-list">
              {result.transfers.map((p) => (
                <TransferCard ds={ds} key={`${p.hubIdx}-${p.leg1.tripIdx}-${p.leg2.tripIdx}`} plan={p} onOpenTrain={onOpenTrain} />
              ))}
            </div>
          )}

          <div className="note-card">
            <strong>计算口径</strong>
            <p>
              按 {ds.meta.feed_version} 图定时刻表与开行日历计算：默认只看所选出发日期当天开行的车次（跨零点按次日记，选「不限」则显示图定全部车次）；换乘最短预留 12 分钟、最长等待 6 小时，支持同站换乘与同城异站换乘（站名同城且相距 50 km 内，按距离预留 12–90 分钟换站，换乘卡片上会标注）。数据不含票价，「普速优先」用车次等级近似价格（普速 Z/N/V（原 Z/T/K）→ 城际/动车 → 高铁）：直达先列普速再列动车组，换乘优先推荐全程普速的方案。实际开行与票价请以 12306 为准。
            </p>
          </div>
        </>
      )}
    </div>
  );
}
