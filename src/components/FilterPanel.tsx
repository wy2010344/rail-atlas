import type { Dataset, TrainClass } from '../types';
import { CLASS_KEYS, CLASS_META } from '../lib/data';
import { FilterIcon } from './Icons';

interface Props {
  ds: Dataset;
  visibleClasses: Record<TrainClass, boolean>;
  onToggleClass: (c: TrainClass) => void;
  minDep: number;
  onMinDep: (v: number) => void;
  onReset: () => void;
}

const DEP_LEVELS = [
  { value: 0, label: '全部车站', desc: '含小型站与乘降所' },
  { value: 40, label: '≥ 40 班/日', desc: '中型以上车站' },
  { value: 110, label: '≥ 110 班/日', desc: '主要车站' },
  { value: 200, label: '≥ 200 班/日', desc: '仅大型枢纽' },
];

export default function FilterPanel({ ds, visibleClasses, onToggleClass, minDep, onMinDep, onReset }: Props) {
  const shownStations = ds.stations.filter((s) => s.dep >= minDep).length;
  const allOn = CLASS_KEYS.every((c) => visibleClasses[c]);

  return (
    <div className="panel-body">
      <div className="panel-title-row">
        <h2 className="panel-title">筛选</h2>
        <button className="mini-btn" onClick={onReset} disabled={allOn && minDep === 0}>
          <FilterIcon size={13} /> 重置
        </button>
      </div>

      <div className="section-head">
        <span>车次类型</span>
        <span className="section-sub">已开启 {CLASS_KEYS.filter((c) => visibleClasses[c]).length} / 4</span>
      </div>
      <div className="chip-grid">
        {CLASS_KEYS.map((c) => {
          const on = visibleClasses[c];
          return (
            <button
              key={c}
              className={`filter-chip ${on ? 'is-on' : ''}`}
              onClick={() => onToggleClass(c)}
              aria-pressed={on}
            >
              <span className="chip-dot" style={{ background: CLASS_META[c].color }} />
              <span className="chip-main">
                <span className="chip-name">{CLASS_META[c].long}</span>
                <span className="chip-sub">{ds.meta.classes[c] ?? 0} 班图定车次</span>
              </span>
              <span className="chip-state">{on ? '显示' : '隐藏'}</span>
            </button>
          );
        })}
      </div>

      <div className="section-head">
        <span>车站显示门槛</span>
        <span className="section-sub">{shownStations.toLocaleString()} 座符合</span>
      </div>
      <div className="radio-list">
        {DEP_LEVELS.map((lv) => (
          <button
            key={lv.value}
            className={`radio-row ${minDep === lv.value ? 'is-on' : ''}`}
            onClick={() => onMinDep(lv.value)}
          >
            <span className="radio-dot" />
            <span className="radio-main">
              <span>{lv.label}</span>
              <small>{lv.desc}</small>
            </span>
          </button>
        ))}
      </div>

      <div className="note-card">
        <strong>小提示</strong>
        <p>
          在地图上缩放时，普速与城际线路也会按缩放级别逐渐显现；筛选条件会同时作用于线路、车站圆点与站名标签。点击地图上的任意线路，可以查看该径路对应的典型车次。
        </p>
      </div>
    </div>
  );
}
