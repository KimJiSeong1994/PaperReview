import { useEffect, useId, useRef, useState } from 'react';
import type { AdminConversationStats } from '../api/client';
import { fmt } from './adminShared';

const metrics = {
  user_turns: { label: '메시지', unit: '건', color: '#6258db' },
  active_users: { label: '활성 계정', unit: '명', color: '#168577' },
  failed: { label: '실패·중단', unit: '건', color: '#c54d5f' },
};
type Metric = keyof typeof metrics;
const dateLabel = (iso: string) => iso.slice(5).replace('-', '.');
const graphTop = 16;
const graphBottom = 181;

function scale(peak: number) {
  const rough = Math.max(1, peak / 4);
  const base = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map(n => n * base).find(n => Number.isInteger(n) && n >= rough) ?? base * 10;
  return { step, intervals: Math.max(1, Math.ceil(peak / step)) };
}

/** All points come directly from the daily record. The final dot denotes a partial KST day. */
export default function AdminActivityTrend({ stats }: { stats: AdminConversationStats }) {
  const [metric, setMetric] = useState<Metric>('user_turns');
  const [point, setPoint] = useState<number | null>(null);
  const [width, setWidth] = useState(540);
  const chart = useRef<HTMLDivElement>(null);
  const gradientId = useId();
  const { label, unit, color } = metrics[metric];
  const days = stats.daily;
  useEffect(() => {
    const el = chart.current;
    if (!el || !window.ResizeObserver) return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(Math.round(entry.contentRect.width));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const total = metric === 'failed' ? stats.outcomes.failed + stats.outcomes.interrupted : stats.totals[metric];
  const { step, intervals } = scale(Math.max(0, ...days.map(row => row[metric])));
  const left = 16 + fmt(intervals * step).length * 7;
  const right = width - 21;
  const space = Math.max(1, right - left);
  const last = days.length - 1;
  const x = (i: number) => last === 0 ? right : left + space * i / last;
  const y = (n: number) => graphBottom - (graphBottom - graphTop) * n / (step * intervals);
  const line = days.map((row, i) => (i ? 'L' : 'M') + x(i) + ' ' + y(row[metric])).join(' ');
  const tickCount = Math.max(2, Math.min(7, days.length, 1 + Math.floor(space / 56)));
  const ticks = new Set(Array.from({ length: tickCount }, (_, i) => Math.round(i * last / (tickCount - 1))));
  const selected = point == null ? last : Math.min(point, last);
  const row = days[selected];
  const detail = row && dateLabel(row.date) + ' · ' + fmt(row[metric]) + unit + (selected === last ? ' · 집계 중' : '');
  const clamp = (i: number) => Math.max(0, Math.min(i, last));
  const inspect = (event: React.PointerEvent<HTMLDivElement>) => {
    const offset = event.clientX - event.currentTarget.getBoundingClientRect().left - left;
    setPoint(clamp(Math.round(offset / space * last)));
  };
  return <>
    <div className="activity-head">
      <div>
        <h2>연구 활동</h2>
        <div className="activity-total"><strong>{fmt(total)}</strong>{unit} <span>{label} · 관리자 포함</span></div>
      </div>
      <div role="group" aria-label="연구 활동 지표" className="activity-switch">
        {(Object.keys(metrics) as Metric[]).map(key => <button key={key} type="button" aria-pressed={key === metric}
          onClick={() => { setMetric(key); setPoint(null); }}>{metrics[key].label}</button>)}
      </div>
    </div>
    {row ? <div className="activity-plot" ref={chart} role="slider" aria-label={'날짜별 ' + label} tabIndex={0}
      aria-valuemin={1} aria-valuemax={days.length} aria-valuenow={selected + 1} aria-valuetext={detail}
      onFocus={() => setPoint(current => current ?? last)} onBlur={() => setPoint(null)}
      onPointerLeave={event => { if (event.pointerType === 'mouse' && document.activeElement !== event.currentTarget) setPoint(null); }}
      onPointerMove={e => { if (e.pointerType !== 'touch' || e.buttons) inspect(e); }}
      onPointerDown={inspect}
      onKeyDown={e => {
        if (e.key === 'Escape') { setPoint(null); return; }
        const next: Record<string, number> = { ArrowLeft: selected - 1, ArrowDown: selected - 1,
          ArrowRight: selected + 1, ArrowUp: selected + 1, Home: 0, End: last };
        if (Object.hasOwn(next, e.key)) { e.preventDefault(); setPoint(clamp(next[e.key])); }
      }}>
      <svg width="100%" height="216" viewBox={`0 0 ${width} 216`} aria-hidden="true">
        <defs><linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity=".17" /><stop offset="100%" stopColor={color} stopOpacity=".012" />
        </linearGradient></defs>
        {Array.from({ length: intervals + 1 }, (_, n) => <g key={n}>
          <line x1={left} y1={y(n * step)} x2={right} y2={y(n * step)} stroke="#e2e6f0" strokeDasharray={n ? '3 4' : undefined} />
          <text x={left - 11} y={y(n * step) + 4} textAnchor="end">{fmt(n * step)}</text>
        </g>)}
        {days.map((day, i) => ticks.has(i) && <text key={day.date} textAnchor="middle" x={x(i)} y="205">{dateLabel(day.date)}</text>)}
        <path d={line + ' L' + right + ' ' + graphBottom + ' L' + left + ' ' + graphBottom + ' Z'} fill={`url(#${gradientId})`} />
        <path d={line} fill="none" stroke={color} strokeWidth={last > 30 ? 2 : 2.6} strokeLinejoin="round" strokeLinecap="round" />
        {last < 14 && days.map((day, i) => <circle key={day.date} cx={x(i)} cy={y(day[metric])} r="3.7" strokeWidth="2" stroke={color} fill="white" />)}
        {point != null && <line x1={x(selected)} x2={x(selected)} y1={graphTop} y2={graphBottom} stroke={color} strokeOpacity=".4" strokeDasharray="4 4" />}
        <circle cx={x(selected)} cy={y(row[metric])} r="10" fill={color} opacity=".13" />
        <circle cx={x(selected)} cy={y(row[metric])} r="5.5" fill={color} stroke="#fff" strokeWidth="2" />
      </svg>
      {point !== null && <span className="activity-tip" style={{ left: Math.max(86, Math.min(x(selected), width - 86)), top: y(row[metric]) > 58 ? y(row[metric]) - 46 : y(row[metric]) + 16 }}>{detail}</span>}
    </div> : <p className="overview-empty">일별 기록이 없습니다.</p>}
  </>;
}
