const paths = {
  folder: 'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0 4h18',
  settings: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0m6 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  attach: 'm20 11-8.9 8.9a5.3 5.3 0 0 1-7.5-7.5L14 2a3.6 3.6 0 0 1 5 5L8.8 17.2A1.8 1.8 0 0 1 6.3 14.7L15 6',
  arrow: 'M4.5 12h15m-6.5-6.5 6.5 6.5-6.5 6.5',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  list: 'M3 5h2m4 0h12M3 12h2m4 0h12M3 19h2m4 0h12',
};

type LabIconName = keyof typeof paths;

export function LabIcon({ name, size = 18 }: { name: LabIconName; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
