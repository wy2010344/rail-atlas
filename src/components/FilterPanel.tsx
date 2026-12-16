import type { Dataset, TrainClass } from '../types';
import { CLASS_META, CLASS_UI_ORDER } from '../lib/data';
import { FilterIcon } from './Icons';

interface Props {
  ds: Dataset;
  visibleClasses: Record<TrainClass, boolean>;
  onToggleClass: (c: TrainClass) => void;
  onSetClasses: (v: Record<TrainClass, boolean>) => void;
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

const CLASS_HINT: Record<TrainClass, string> = {
  P: 'Z 快速 / N 特快（原 T）/ V 普速（原 K 与无字母普快），含 S 市郊、Y 旅游',
  C: '城际动车组，短途通勤为主',
  D: '动车组，价格中等',
  G: '高速动车组，最快，通常也最贵',
};

const PRESET_CHEAP: Record<TrainClass, boolean> = { G: false, D: false, C: false, P: true };
const PRESET_ALL: Record<TrainClass, boolean> = { G: true, D: true, C: true, P: true };

export default function FilterPanel({
  ds,
  visibleClasses,
  onToggleClass,
  onSetClasses,
  minDep,
  onMinDep,
  onReset,
}: Props) {
  const shownStations = ds.stations.filter((s) => {
    const n = CLASS_UI_ORDER.reduce(
      (sum, c) => sum + (visibleClasses[c] ? s[c.toLowerCase() as 'g' | 'd' | 'c' | 'p'] : 0),
      0,
    );
    return n > 0 && n >= minDep;
  }).length;
  const onCount = CLASS_UI_ORDER.filter((c) => visibleClasses[c]).length;
  const isCheapPreset = CLASS_UI_ORDER.every((c) => visibleClasses[c] === PRESET_CHEAP[c]);
  const isAllPreset = CLASS_UI_ORDER.every((c) => visibleClasses[c] === PRESET_ALL[c]);

  return (
    <div className="panel-body">
      <div className="panel-title-row">
        <h2 className="panel-title">筛选</h2>
        <button className="mini-btn" onClick={onReset} disabled={isCheapPreset && minDep === 0}>
          <FilterIcon size={13} /> 重置
        </button>
      </div>

      <div className="section-head">
        <span>车次类型</span>
        <span className="section-sub">已开启 {onCount} / 4</span>
      </div>
      <div className="preset-row">
        <button
          className={`preset-btn ${isCheapPreset ? 'is-on' : ''}`}
          onClick={() => onSetClasses(PRESET_CHEAP)}
        >
          普速优先
        </button>
        <button
          className={`preset-btn ${isAllPreset ? 'is-on' : ''}`}
          onClick={() => onSetClasses(PRESET_ALL)}
        >
          全部显示
        </button>
      </div>
      <div className="chip-grid">
        {CLASS_UI_ORDER.map((c) => {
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
                <span className="chip-sub">
                  {ds.meta.classes[c] ?? 0} 班图定车次 · {CLASS_HINT[c]}
                </span>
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
          默认只显示普速（绿皮）连通网：普速线路从全国视野就可见，画在最上层；高铁、动车、城际默认隐藏，需要时再打开叠加。车站圆点与站名会跟随当前开启的车次类型变化，只显示有对应车次停靠的车站。
        </p>
      </div>
    </div>
  );
}
