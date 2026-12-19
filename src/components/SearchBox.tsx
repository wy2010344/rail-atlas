import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dataset, RailLine, Station } from '../types';
import { CLASS_META, lineSummary, searchLines, searchTrains, stationSearch } from '../lib/data';
import { SearchIcon, CloseIcon } from './Icons';

interface Props {
  ds: Dataset;
  onPickStation: (st: Station) => void;
  onPickTrain: (tripIdx: number) => void;
  onPickLine: (line: RailLine) => void;
  /** Incremented by the global / or Ctrl+K shortcut to focus the input. */
  focusKey?: number;
}

type Item =
  | { kind: 'station'; st: Station }
  | { kind: 'train'; no: string; tripIdx: number }
  | { kind: 'line'; line: RailLine };

export default function SearchBox({ ds, onPickStation, onPickTrain, onPickLine, focusKey = 0 }: Props) {
  const [q, setQ] = useState(() => new URLSearchParams(window.location.search).get('q') || '');
  const [open, setOpen] = useState(() => Boolean(new URLSearchParams(window.location.search).get('q')));
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!focusKey) return;
    inputRef.current?.focus();
    inputRef.current?.select();
    setOpen(true);
  }, [focusKey]);

  const results = useMemo(() => {
    const query = q.trim();
    if (!query) return [] as Item[];
    const stations = stationSearch(ds, query, 6).map((st) => ({ kind: 'station' as const, st }));
    const trains = searchTrains(ds, query, 5).map((t) => ({ kind: 'train' as const, ...t }));
    const lines = searchLines(ds, query, 4).map((line) => ({ kind: 'line' as const, line }));
    return [...stations, ...trains, ...lines] as Item[];
  }, [ds, q]);

  const pick = (item: Item) => {
    if (item.kind === 'station') onPickStation(item.st);
    else if (item.kind === 'train') onPickTrain(item.tripIdx);
    else onPickLine(item.line);
    setQ('');
    setOpen(false);
    inputRef.current?.blur();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(results.length - 1, a + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === 'Enter') {
      if (results[active]) pick(results[active]);
    } else if (e.key === 'Escape') {
      setOpen(false);
      inputRef.current?.blur();
    }
  };

  const show = open && q.trim().length > 0;
  let lastGroup = '';

  return (
    <div className="searchbox">
      <SearchIcon size={16} className="searchbox-icon" />
      <input
        ref={inputRef}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 140)}
        onKeyDown={onKeyDown}
        placeholder="搜索车站、车次或线路（/ 或 Ctrl+K）"
        spellCheck={false}
        aria-label="搜索车站、车次或线路"
      />
      {q && (
        <button
          className="searchbox-clear"
          onMouseDown={(e) => {
            e.preventDefault();
            setQ('');
            inputRef.current?.focus();
          }}
          aria-label="清空搜索"
        >
          <CloseIcon size={14} />
        </button>
      )}
      {show && (
        <div className="search-dropdown" onMouseDown={(e) => e.preventDefault()}>
          {results.length === 0 && <div className="search-empty">没有找到匹配的车站、车次或线路</div>}
          {results.map((item, i) => {
            let group = '';
            if (item.kind === 'station') group = '车站';
            else if (item.kind === 'train') group = '车次';
            else group = '线路';
            const header = group !== lastGroup ? <div className="search-group">{group}</div> : null;
            lastGroup = group;
            return (
              <div key={`${item.kind}-${i}`}>
                {header}
                <button
                  className={`search-item ${i === active ? 'is-active' : ''}`}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(item)}
                >
                  {item.kind === 'station' && (
                    <>
                      <span className="search-name">{item.st.name}</span>
                      <span className="search-sub">
                        {item.st.py || item.st.en || item.st.id}
                      </span>
                      <span className="search-meta">{item.st.dep} 班/日</span>
                    </>
                  )}
                  {item.kind === 'train' && (
                    <>
                      <span
                        className="badge"
                        style={{ background: CLASS_META[ds.trips[item.tripIdx].c].color }}
                      >
                        {item.no}
                      </span>
                      <span className="search-name">
                        {ds.stationByIdx.get(ds.trips[item.tripIdx].st[0][0])?.name || '—'}
                        <span className="search-arrow"> → </span>
                        {ds.stationByIdx.get(
                          ds.trips[item.tripIdx].st[ds.trips[item.tripIdx].st.length - 1][0],
                        )?.name || item.tripIdx}
                      </span>
                      <span className="search-meta">{CLASS_META[ds.trips[item.tripIdx].c].label}</span>
                    </>
                  )}
                  {item.kind === 'line' && (
                    <>
                      <span className="search-name">{item.line.name}</span>
                      <span className="search-sub">
                        {lineSummary(item.line).first} → {lineSummary(item.line).last} ·{' '}
                        {item.line.stations.length} 站
                      </span>
                      <span className="search-meta">{(item.line.provs || []).slice(0, 2).join(' / ')}</span>
                    </>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
