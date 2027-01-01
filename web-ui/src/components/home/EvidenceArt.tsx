// Keep shared paper, bookmark and search icons in HomeRow. These actions are local to the notebook.
const paths = {
  notebook: 'M7 3h11a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM9 3v18M3 8h4M3 16h4M12 8h5M12 12h3',
  flask: 'M9 3h6M10 3v7L4 19a1.4 1.4 0 0 0 1.3 2h13.4a1.4 1.4 0 0 0 1.3-2l-6-9V3M7.5 14h9',
  grid: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM3 9h18M9 9v11M3 14.5h18',
  close: 'm6 6 12 12M18 6 6 18',
  refresh: 'M3 4v6h6M3.4 10A9 9 0 1 1 4 16',
  save: 'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  check: 'm5 12 4.5 4.5L19 7',
  lock: 'M7 10V7a5 5 0 0 1 10 0v3M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM12 14v3',
  add: 'M12 5v14M5 12h14',
  down: 'm6 9 6 6 6-6',
  next: 'M4 12h16m-6-6 6 6-6 6',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  pen: 'M4 16 16.5 3.5a2.8 2.8 0 0 1 4 4L8 20l-5 1ZM14 6l4 4',
  upload: 'M12 16V3M7 8l5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  spark: 'M11 3q0 9 9 9-9 0-9 9 0-9-9-9 9 0 9-9ZM19 2v5m-2.5-2.5h5',
  quote: 'M4 17V9l5-3M4 12h5v5H4Zm11 5V9l5-3M15 12h5v5h-5Z',
};

export function Mark({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

/** A small editorial illustration for the space that will hold matching excerpts. */
export function OpenBook() {
  return <svg aria-hidden="true" className="ew-book" viewBox="0 0 240 124" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinejoin="round" strokeLinecap="round">
    <ellipse cx="120" cy="106" rx="92" ry="7" fill="currentColor" stroke="none" opacity=".08" />
    <path d="M17 77Q37 26 85 41T177 28Q210 27 228 69" strokeDasharray="2.5 5" opacity=".35" />
    <g fill="var(--ws-wash)" stroke="none">
      <circle cx="118" cy="61" r="50" /><circle cx="195" cy="54" r="13" />
    </g>
    <path d="M47 62 111 67Q120 70 129 67L190 62 204 101 134 105Q120 113 106 105L36 101Z" fill="var(--ws-brand)" />
    <path d="M49 55Q87 49 119 68Q149 48 188 55L198 97Q155 91 119 104Q84 91 41 97Z" fill="var(--ws-paper)"/>
    <path d="M56 47Q94 44 119 66Q151 43 184 48L192 91Q150 86 119 104Q93 86 47 91Z" fill="var(--ws-paper)" />
    <path d="M119 66v38M67 59q21 0 39 10M65 68q22-1 39 9M62 77q18-2 30 4M136 69q16-9 38-10M135 78q19-10 41-10M144 83q15-6 35-6" opacity=".48" />
    <path d="M63 68q22-1 41 9" strokeWidth="5" stroke="var(--ws-jade)" opacity=".35" />
    <path d="M81 48 77 65l8-3 6 6 3-16Z" fill="var(--ws-brand)"/>
    <circle cx="161" cy="49" r="24" fill="var(--ws-paper)" fillOpacity=".9" strokeWidth="3"/>
    <path d="m179 66 21 21" strokeWidth="10" stroke="var(--ws-paper)"/>
    <path d="m178 66 21 21" strokeWidth="6"/>
    <path d="M146 43q3-8 12-9M48 31v10m-5-5h10M210 47v8m-4-4h8" />
    <path d="M152 56V46l6-4m-6 8h6v6h-6Zm12 0V46l6-4m-6 8h6v6h-6Z" fill="var(--ws-jade)" stroke="var(--ws-jade)"/>
    <path d="M121 18q1 9 9 10-8 1-9 10-1-9-9-10 9-1 9-10Z" fill="var(--ws-paper)"/>
  </svg>;
}
