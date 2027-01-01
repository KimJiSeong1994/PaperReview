import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

// One stroke set for every row's leading slot (16px grid).
const ICON_PATH = {
  more: 'M2.4 8a.6.6 0 1 0 1.2 0 .6.6 0 1 0-1.2 0M7.4 8a.6.6 0 1 0 1.2 0 .6.6 0 1 0-1.2 0M12.4 8a.6.6 0 1 0 1.2 0 .6.6 0 1 0-1.2 0',
  pin: 'M6 2h6l-1.5 2v3l2 2H9l-1 5-1-5H3.5l2-2V4L4 2z',
  panel: 'M2 3h12v10H2zM6 3v10',
  bookmark: 'M4 2h8v12l-4-2.5L4 14z',
  lab: 'M6 1.5h4M6.6 1.5V6L2.7 12.6A1.2 1.2 0 0 0 3.75 14.4h8.5a1.2 1.2 0 0 0 1.05-1.8L9.4 6V1.5M5 9.5h6',
  library: 'M2 2v12m3-12v12m3-10v10m2.5-12L14 13.5',
  book: 'M8 4Q5 2 1 3v10q4-1 7 1 3-2 7-1V3q-4-1-7 1v10',
  info: 'M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM8 7v4M8 5v.1',
  share: 'M8 10V1.5m-3 3 3-3 3 3M4 7H2v7h12V7h-2',
  copy: 'M6 6h8v8H6zM10 3V2H2v8h1',
  compare: 'M3 5.5h9.5M10 3l2.5 2.5L10 8M13 10.5H3.5M6 8l-2.5 2.5L6 13',
  review: 'M4 1.75h5.25L12.5 5v9.25H4zM9 1.75v3.5h3.5M6.25 10l1.25 1.25L10 8.75',
  course: 'M2.5 5.5 8 3l5.5 2.5L8 8zM2.5 8.5 8 11l5.5-2.5M2.5 11.5 8 14l5.5-2.5',
  search: 'M7 2.75a4.25 4.25 0 1 0 0 8.5 4.25 4.25 0 0 0 0-8.5zM10.25 10.25 13.5 13.5',
  chat: 'M2.75 3.25h10.5v7.5H7.5L4.5 13.25v-2.5H2.75z',
  clock: 'M8 2.25a5.75 5.75 0 1 0 0 11.5 5.75 5.75 0 0 0 0-11.5zM8 5v3.25l2.25 1.5',
  doc: 'M4 1.75h5.25L12.5 5v9.25H4zM9 1.75v3.5h3.5M6 8.5h4M6 11h4',
  chevron: 'M6 3.5 10.5 8 6 12.5',
  key: 'M5.5 6.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7zM8 7.5l5.5-5.5M11 4.5l2 2',
  theme: 'M13.5 9.2A5.75 5.75 0 1 1 6.8 2.5a4.6 4.6 0 0 0 6.7 6.7z',
  logout: 'M6.5 2.75H3.75v10.5H6.5M10.5 5.25 13.25 8l-2.75 2.75M13 8H6.25',
  user: 'M8 2.5a2.75 2.75 0 1 0 0 5.5 2.75 2.75 0 0 0 0-5.5zM2.75 13.75c.6-2.4 2.7-3.75 5.25-3.75s4.65 1.35 5.25 3.75',
} as const;
export type IconName = keyof typeof ICON_PATH;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" width="18" height="18">
      <path d={ICON_PATH[name]} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * The one row anatomy on the home: leading slot, optional status, title, meta
 * and arrow. Without a target it renders as static text (.home-pick-static).
 */
export function Row({ lead, label, meta, status, to, state, action, onClick, external, arrow = true, current = false }: {
  lead?: ReactNode;
  label: ReactNode;
  meta?: ReactNode;
  /** A short state line over the title. */
  status?: ReactNode;
  to?: string;
  state?: unknown;
  /** A separate action must remain outside the main link. */
  action?: ReactNode;
  onClick?: () => void;
  external?: boolean;
  arrow?: boolean;
  /** Marks the row for the page being shown (sidebar). */
  current?: boolean;
}) {
  const body = (
    <>
      {lead !== undefined && <span className="home-row-lead" aria-hidden="true">{lead}</span>}
      <span className="home-row-text">
        {status}
        <span className="home-row-title" title={typeof label === 'string' ? label : undefined}>{label}</span>
        {meta && <span className="home-row-meta">{meta}</span>}
      </span>
      {arrow && (
        <svg className="home-row-arrow" aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">
          <path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </>
  );
  if (to && external) {
    return <li><a className="home-row" href={to} target="_blank" rel="noopener noreferrer">{body}</a>{action}</li>;
  }
  if (to) {
    return (
      <li>
        <Link className={`home-row${current ? ' is-current' : ''}`} to={to} state={state} onClick={onClick} aria-current={current ? 'page' : undefined}>
          {body}
        </Link>
        {action}
      </li>
    );
  }
  if (onClick) return <li><button type="button" className="home-row" onClick={onClick}>{body}</button>{action}</li>;
  return <li><span className="home-row home-pick-static">{body}</span>{action}</li>;
}
