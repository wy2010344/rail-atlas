import { CLASS_KEYS, CLASS_META } from '../lib/data';
import type { TrainClass } from '../types';

interface Props {
  on: boolean;
  /** minute of day, 0..1439 */
  minute: number;
  /** true while the bar follows the real clock; false after scrubbing */
  following: boolean;
  /** number of running trains per class (all classes, before the map filter) */
  counts: Record<TrainClass, number>;
  visibleClasses: Record<TrainClass, boolean>;
  onToggle: () => void;
  onScrub: (minute: number) => void;
  onNow: () => void;
}

function fmtMinute(m: number): string {
  const hh = String(Math.floor(m / 60)).padStart(2, '0');
  const mm = String(m % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export default function LiveBar({ on, minute, following, counts, visibleClasses, onToggle, onScrub, onNow }: Props) {
  if (!on) {
    return (
      <button className="live-bar live-off" onClick={onToggle} title="显示按图定时刻推算的在途列车（非实时定位）">
        <span className="live-pulse" />
        <span>在途推演</span>
      </button>
    );
  }

  const total = CLASS_KEYS.reduce((n, c) => n + (visibleClasses[c] ? counts[c] : 0), 0);
  const shown = CLASS_KEYS.filter((c) => visibleClasses[c]);

  return (
    <div className="live-bar live-on" role="group" aria-label="图定时刻在途列车推演（非实时定位）">
      <div className="live-head">
        <button className="live-toggle" onClick={onToggle} title="关闭图定推演" aria-label="关闭图定推演">
          <span className="live-pulse" />
        </button>
        <span className="live-title">{following ? '此刻推演' : '时刻回放'}</span>
        <span className="live-time">{fmtMinute(minute)}</span>
        {!following && (
          <button className="live-now" onClick={onNow} title="回到当前时刻并继续跟随">
            回到此刻
          </button>
        )}
        <span className="live-count" title="按图定时刻推算，非实时定位">
          推算在途 <b>{total}</b> 趟
        </span>
      </div>
      <input
        className="live-slider"
        type="range"
        min={0}
        max={1439}
        step={1}
        value={minute}
        onChange={(e) => onScrub(Number(e.target.value))}
        aria-label="查看某一时刻的在途列车"
      />
      {shown.length > 0 && (
        <div className="live-legend">
          {shown.map((c) => (
            <span key={c}>
              <i style={{ background: CLASS_META[c].color }} />
              {CLASS_META[c].label} {counts[c]}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
