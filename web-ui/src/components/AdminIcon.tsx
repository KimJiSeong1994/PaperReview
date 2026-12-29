const glyphs = {
  overview: 'M4 3.5h5.5a1 1 0 0 1 1 1V10H4a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Zm10.5 0H20a1 1 0 0 1 1 1V13h-7.5V4.5a1 1 0 0 1 1-1ZM3 13h7.5v6.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Zm10.5 3H21v3.5a1 1 0 0 1-1 1h-5.5a1 1 0 0 1-1-1Z',
  conversations: 'M8 18.5H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v8.5a3 3 0 0 1-3 3h-5l-5 3ZM7 9h10M7 13h6',
  growth: 'M3 19.5h18M5 16v-4m6.5 4V9m6.5 7V6M3 8.5 8 4l4 1.5 5-3',
  members: 'M15.5 20v-1.4c0-3-2.6-4.7-6.5-4.7s-6.5 1.7-6.5 4.7V20M12.7 7.2A3.7 3.7 0 1 1 5.3 7.2a3.7 3.7 0 0 1 7.4 0ZM16 4a3.6 3.6 0 0 1 0 6.8M17.5 14c2.6.6 4 2 4 4.6V20',
  content: 'M5 3.5h5l2 2H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5.5a2 2 0 0 1 2-2ZM3 9.5h18',
  system: 'M4 4h16a1 1 0 0 1 1 1v5H3V5a1 1 0 0 1 1-1ZM3 14h18v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1ZM6 7h1m-1 10h1',
  panel: 'M4.5 4h15A1.5 1.5 0 0 1 21 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-13A1.5 1.5 0 0 1 4.5 4ZM9 4v16',
  home: 'M3.5 10 12 3l8.5 7v9.5a1 1 0 0 1-1 1h-5V14h-5v6.5h-5a1 1 0 0 1-1-1Z',
  library: 'M4 4v16M9 4v16M13 5l2-.5 4.5 15-2 .5ZM4 8h5M4 16h5',
  refresh: 'M20.5 10A8.5 8.5 0 1 0 19 17M20.5 4v6h-6',
  arrow: 'M4.5 12H19m-6-6 6 6-6 6',
  more: 'm9 5 7 7-7 7',
  external: 'M6 18 18 6M7 6h11v11',
  calendar: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7.5 3v4m9-4v4M3 10h18',
  review: 'M5 3H14l5 5v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm8.5 0v5.5H19M8 14l2.5 2.5 5-5',
  tokens: 'm12 3 9.5 5-9.5 5-9.5-5ZM2.5 12l9.5 5 9.5-5m-19 4 9.5 5 9.5-5',
  source: 'M9 15 15 9m-5 0 3-3a4.25 4.25 0 1 1 6 6l-3 3m-2 0-3 3a4.25 4.25 0 1 1-6-6l3-3',
  article: 'M5 3h14v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2ZM9 8h6m-6 4h6m-6 4h4',
  course: 'M2 9 12 4l10 5-10 5ZM6 11v6q6 4 12 0v-6M22 9v7',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  check: 'm5 12 4.5 4.5L19 7',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.5',
} as const;

export default function AdminIcon({ name, size = 19 }: { name: keyof typeof glyphs; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d={glyphs[name]} />
  </svg>;
}
