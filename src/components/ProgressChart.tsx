import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useApp } from '../context/AppContext';

export interface ChartPoint {
  date: string;
  value: number;
}

const HEIGHT = 190;
const LINE = '#34d399';
const SURFACE = '#0f1624';

/** Three to five round numbers that cover the data. */
function niceTicks(min: number, max: number): number[] {
  const span = Math.max(max - min, Math.abs(max) * 0.04, 1);
  const raw = span / 3;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? raw;
  const ticks: number[] = [];
  for (let v = Math.floor(min / step) * step; ; v += step) {
    ticks.push(Number(v.toFixed(4)));
    if (v >= max) return ticks;
  }
}

/** One line over time with a crosshair. The page offers the same numbers as a table. */
export function ProgressChart({
  points,
  label,
  formatValue,
  formatDate,
}: {
  points: ChartPoint[];
  label: string;
  formatValue: (v: number) => string;
  formatDate: (iso: string) => string;
}) {
  const { profile } = useApp();
  const font = Math.round(11 * profile.textScale);
  const MARGIN = { top: 14, right: 14, bottom: font + 14, left: font * 3 + 8 };
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(330);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(220, entry.contentRect.width)));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => setActive(null), [points]);

  const times = points.map((p) => new Date(p.date).getTime());
  const [t0, t1] = [times[0], times[times.length - 1]];
  const ticks = niceTicks(Math.min(...points.map((p) => p.value)), Math.max(...points.map((p) => p.value)));
  const [lo, hi] = [ticks[0], ticks[ticks.length - 1]];
  const plotW = width - MARGIN.left - MARGIN.right;
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom;
  const x = (ms: number) => MARGIN.left + (t1 > t0 ? ((ms - t0) / (t1 - t0)) * plotW : plotW / 2);
  const y = (v: number) => MARGIN.top + (1 - (v - lo) / (hi - lo || 1)) * plotH;
  const xy = points.map((p, i) => [x(times[i]), y(p.value)] as const);
  const last = xy[xy.length - 1];

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setActive(xy.reduce((best, p, i) => (Math.abs(p[0] - px) < Math.abs(xy[best][0] - px) ? i : best), 0));
  };
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    setActive((i) => Math.max(0, Math.min(points.length - 1, (i ?? points.length - 1) + step)));
  };

  const shown = active === null ? null : { point: points[active], at: xy[active] };

  return (
    <div ref={box} dir="ltr" className="relative w-full">
      <svg
        width={width}
        height={HEIGHT}
        role="img"
        aria-label={`${label}: ${formatValue(points[points.length - 1].value)}`}
        tabIndex={0}
        onPointerMove={onMove}
        onPointerDown={onMove}
        onPointerLeave={() => setActive(null)}
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
        className="block touch-pan-y rounded-lg focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-500/60"
      >
        {ticks.map((v) => (
          <g key={v}>
            <line x1={MARGIN.left} x2={width - MARGIN.right} y1={y(v)} y2={y(v)} stroke="#1f2d45" strokeWidth={1} />
            <text x={MARGIN.left - 6} y={y(v) + 3} textAnchor="end" fontSize={font} fill="#94a3b8" className="tabular-nums">
              {v}
            </text>
          </g>
        ))}
        {t1 > t0 ? (
          <>
            <text x={MARGIN.left} y={HEIGHT - 6} fontSize={font} fill="#94a3b8">{formatDate(points[0].date)}</text>
            <text x={width - MARGIN.right} y={HEIGHT - 6} fontSize={font} fill="#94a3b8" textAnchor="end">
              {formatDate(points[points.length - 1].date)}
            </text>
          </>
        ) : (
          <text x={x(t0)} y={HEIGHT - 6} fontSize={font} fill="#94a3b8" textAnchor="middle">{formatDate(points[0].date)}</text>
        )}
        {shown && (
          <line x1={shown.at[0]} x2={shown.at[0]} y1={MARGIN.top} y2={HEIGHT - MARGIN.bottom} stroke="#475569" strokeWidth={1} />
        )}
        <polyline
          points={xy.map((p) => p.join(',')).join(' ')}
          fill="none"
          stroke={LINE}
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        <circle cx={last[0]} cy={last[1]} r={4.5} fill={LINE} stroke={SURFACE} strokeWidth={2} />
        {shown && <circle cx={shown.at[0]} cy={shown.at[1]} r={5} fill={LINE} stroke={SURFACE} strokeWidth={2} />}
      </svg>
      {shown && (
        <div
          role="status"
          className="absolute top-0 pointer-events-none px-2.5 py-1.5 rounded-lg bg-surface-800 border border-slate-700 text-center whitespace-nowrap"
          style={{ left: Math.max(50, Math.min(width - 50, shown.at[0])), transform: 'translateX(-50%)' }}
        >
          <div className="text-xs font-bold text-white">{formatValue(shown.point.value)}</div>
          <div className="text-3xs text-slate-400">{formatDate(shown.point.date)}</div>
        </div>
      )}
    </div>
  );
}
