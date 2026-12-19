import { useState } from 'react';
import { Reorder, useDragControls } from 'framer-motion';
import type { Dataset, TrainClass } from '../types';
import { CLASS_META, CLASS_UI_ORDER } from '../lib/data';
import { FilterIcon } from './Icons';

interface Props {
  ds: Dataset;
  visibleClasses: Record<TrainClass, boolean>;
  layerOrder: TrainClass[];
  onToggleClass: (c: TrainClass) => void;
  onMoveLayer: (c: TrainClass, dir: -1 | 1) => void;
  onReorderLayers: (next: TrainClass[]) => void;
  onPreset: (kind: 'cheap' | 'fast' | 'all') => void;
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

/** Short line under each name (must fit one line in the sidebar). */
const CLASS_HINT: Record<TrainClass, string> = {
  P: 'Z/N/V · 绿皮（含市郊、旅游）',
  C: '城际动车组 · 短途通勤',
  D: '动车组 · 价格中等',
  G: '高速动车组 · 最快，通常最贵',
};

/** Full explanation shown as a tooltip on the row. */
const CLASS_HINT_FULL: Record<TrainClass, string> = {
  P: 'Z 快速 / N 特快（原 T）/ V 普速（原 K 与无字母普快），含 S 市郊、Y 旅游（绿皮）',
  C: '城际动车组，短途通勤为主',
  D: '动车组，价格中等',
  G: '高速动车组，最快，通常也最贵',
};

function GripIcon() {
  const dots = [];
  for (const x of [2.6, 7.4]) {
    for (const y of [2.6, 8, 13.4]) dots.push(<circle key={`${x}-${y}`} cx={x} cy={y} r="1.35" fill="currentColor" />);
  }
  return (
    <svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true" focusable="false">
      {dots}
    </svg>
  );
}

interface ReorderChipProps {
  c: TrainClass;
  index: number;
  on: boolean;
  count: number;
  onToggle: () => void;
  onMove: (dir: -1 | 1) => void;
}

function ReorderChip({ c, index, on, count, onToggle, onMove }: ReorderChipProps) {
  const controls = useDragControls();
  const [isDragging, setIsDragging] = useState(false);
  const meta = CLASS_META[c];
  return (
    <Reorder.Item
      as="div"
      value={c}
      dragListener={false}
      dragControls={controls}
      onDragStart={() => setIsDragging(true)}
      onDragEnd={() => setIsDragging(false)}
      whileDrag={{ scale: 1.02, zIndex: 5 }}
      transition={{ type: 'spring', stiffness: 650, damping: 42 }}
      className={`layer-row ${on ? 'is-on' : ''} ${isDragging ? 'is-dragging' : ''}`}
      style={{ ['--cls' as string]: meta.color }}
      data-testid={`chip-${c}`}
    >
      <span
        className="layer-grip"
        title="按住拖动调整叠放顺序（↑ / ↓ 键也可）"
        aria-label={`调整${meta.long}叠放顺序，当前第 ${index + 1} 层`}
        role="button"
        tabIndex={0}
        onPointerDown={(e) => {
          e.preventDefault();
          controls.start(e);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            onMove(-1);
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            onMove(1);
          }
        }}
      >
        <GripIcon />
      </span>
      <button
        type="button"
        className="layer-toggle"
        onClick={onToggle}
        aria-pressed={on}
        title={`${on ? '隐藏' : '显示'}${meta.long}：${CLASS_HINT_FULL[c]}`}
      >
        <span className="layer-dot" />
        <span className="layer-text">
          <span className="layer-name">{meta.long}</span>
          <span className="layer-sub">{CLASS_HINT[c]}</span>
        </span>
        <span className="layer-count" title="图定车次数">
          {count.toLocaleString()} 班
        </span>
        <span className="layer-switch" aria-hidden="true">
          <i />
        </span>
      </button>
    </Reorder.Item>
  );
}

export default function FilterPanel({
  ds,
  visibleClasses,
  layerOrder,
  onToggleClass,
  onMoveLayer,
  onReorderLayers,
  onPreset,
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
  const allOn = CLASS_UI_ORDER.every((c) => visibleClasses[c]);
  const isCheapPreset = CLASS_UI_ORDER.every((c) => visibleClasses[c] === (c === 'P')) && layerOrder[0] === 'P';
  const isFastPreset = allOn && layerOrder[0] === 'G';
  const isAllPreset = allOn && !isFastPreset;
  const isDefault = isCheapPreset && layerOrder.every((c, i) => c === ['P', 'C', 'D', 'G'][i]);

  return (
    <div className="panel-body">
      <div className="panel-title-row">
        <h2 className="panel-title">筛选</h2>
        <button className="mini-btn" onClick={onReset} disabled={isDefault && minDep === 0}>
          <FilterIcon size={13} /> 重置
        </button>
      </div>

      <div className="section-head">
        <span>车次类型</span>
        <span className="section-sub">已开启 {onCount} / 4</span>
      </div>
      <div className="preset-seg" role="group" aria-label="快捷预设">
        <button className={`preset-btn ${isCheapPreset ? 'is-on' : ''}`} onClick={() => onPreset('cheap')}>
          普速优先
        </button>
        <button className={`preset-btn ${isFastPreset ? 'is-on' : ''}`} onClick={() => onPreset('fast')}>
          高铁优先
        </button>
        <button className={`preset-btn ${isAllPreset ? 'is-on' : ''}`} onClick={() => onPreset('all')}>
          全部显示
        </button>
      </div>

      <div className="layer-block">
        <div className="layer-order-head">
          <span>叠放顺序</span>
          <span>从上到下 = 上层 → 下层 · 按住左侧拖动</span>
        </div>
        <Reorder.Group
          as="div"
          axis="y"
          values={layerOrder}
          onReorder={(next) => onReorderLayers(next as TrainClass[])}
          className="layer-list"
        >
          {layerOrder.map((c, i) => (
            <ReorderChip
              key={c}
              c={c}
              index={i}
              on={visibleClasses[c]}
              count={ds.meta.classes[c] ?? 0}
              onToggle={() => onToggleClass(c)}
              onMove={(dir) => onMoveLayer(c, dir)}
            />
          ))}
        </Reorder.Group>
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
          默认只显示普速（绿皮）连通网；列表从上到下就是叠加顺序，越靠上越在上层（也可用 ↑ / ↓ 键移动）。2026-11-25
          起普速车次改号：Z 快速、N 特快（原 T）、V 普速（原 K 与普快）。车站圆点与站名跟随当前开启的车次类型变化，只显示有对应车次停靠的车站。
        </p>
      </div>
    </div>
  );
}
