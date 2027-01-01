import { useId } from 'react';

const paths = {
  folder: 'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0 4h18',
  settings: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0m6 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  attach: 'm20 11-8.9 8.9a5.3 5.3 0 0 1-7.5-7.5L14 2a3.6 3.6 0 0 1 5 5L8.8 17.2A1.8 1.8 0 0 1 6.3 14.7L15 6',
  arrow: 'M4.5 12h15m-6.5-6.5 6.5 6.5-6.5 6.5',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  list: 'M3 5h2m4 0h12M3 12h2m4 0h12M3 19h2m4 0h12',
  papers: 'M4 7v12a2 2 0 0 0 2 2h10M8 5a2 2 0 0 1 2-2h6l4 4v9a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2ZM15 3v5h5M11 11h6m-6 3h4',
  experiment: 'M8 3h8m-6 0v7l-6 9a1.3 1.3 0 0 0 1.2 2h13.6a1.3 1.3 0 0 0 1.2-2l-6-9V3M8 14h8M11 18h.2M14 16.5h.2',
  verify: 'm8 12 3 3 5-6M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
};

export type LabIconName = keyof typeof paths;

export function LabIcon({ name, size = 18 }: { name: LabIconName; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

/** The artwork is illustrative only. None of the marks represent research data. */
export function LabArtwork() {
  const id = useId();
  return <svg aria-hidden="true" focusable="false" className="lab-art" viewBox="0 0 380 224" fill="none"
    strokeLinecap="round" strokeLinejoin="round">
    <defs>
      <linearGradient id={id + 'sheet'} x2=".25" y2="1">
        <stop stopColor="#fff" /><stop offset="1" stopColor="#e3e7ff" />
      </linearGradient>
      <linearGradient id={id + 'glass'} x2=".78" y2="1">
        <stop stopColor="white"/><stop offset="1" stopColor="#c9f2fa" />
      </linearGradient>
      <linearGradient id={id + 'spine'} x2=".8" y2=".8">
        <stop stopColor="#a5afff"/><stop offset="1" stopColor="#5652c8" />
      </linearGradient>
      <pattern id={id + 'dots'} width="13" height="13" patternUnits="userSpaceOnUse">
        <circle r="1.1" cx="3" cy="3" fill="#8687d5" />
      </pattern>
    </defs>
    <ellipse cx="196" cy="118" rx="173" ry="72" stroke="currentColor" transform="rotate(-11 196 118)" opacity=".4" strokeDasharray="3 6" />
    <circle cx="199" cy="113" r="98" fill="currentColor" opacity=".09"/>
    <path d="M29 84h90v93H29zM237 47h98v114h-98z" fill={'url(#'+id+'dots)'} opacity=".35"/>
    <ellipse cx="198" cy="194" rx="128" ry="10" fill="#7374cb" opacity=".1"/>
    <g transform="rotate(12 212 112)" stroke="#8386df" strokeWidth="1.5">
      <rect x="151" y="36" width="127" height="150" rx="12" fill="#c2caff"/>
      <rect x="145" y="31" width="127" height="150" rx="12" fill={'url(#'+id+'sheet)'}/>
      <path d="M239 31v34l9-6 9 6V31" fill="#48b8ac" stroke="#359994"/>
    </g>
    <g transform="rotate(-11 156 115)" strokeWidth="1.6">
      <rect x="90" y="41" width="138" height="157" rx="11" fill={'url(#'+id+'spine)'} stroke="#5956bc"/>
      <rect x="90" y="34" width="138" height="157" rx="10" fill="#d8dcff" stroke="#8386df"/>
      <path d="M91 38q0-11 11-11h98l28 28v117q0 10-10 10H102q-11 0-11-11z" fill={'url(#'+id+'sheet)'} stroke="#7173cd"/>
      <path d="M200 28v20q0 7 7 7h20" fill="#c4ccff" stroke="#757ad7"/>
      <path d="M111 51h54" stroke="#5655c9" strokeWidth="6"/>
      <path d="M111 65h78m-78 9h49M111 148h91m-91 10h61" stroke="#bcc4ef" strokeWidth="4"/>
      <rect x="109" y="90" width="96" height="44" rx="5" fill="#eef0ff" stroke="#d2d5fc" />
      <path d="m116 122 17-14 15 6 24-19 17 9 10-7v30h-83z" fill="#d2dcff"/>
      <path d="m116 122 17-14 15 6 24-19 17 9 10-7" stroke="#7575d8" strokeWidth="2.4"/>
      <circle cx="133" cy="108" r="3.5" stroke="#6467ca" fill="#fff"/>
      <circle cx="148" cy="114" r="3.5" stroke="#6467ca" fill="#fff"/>
    </g>
    <g transform="rotate(-4 214 111)">
      <path d="m242 150 52 54" stroke="#4548ae" opacity=".12" strokeWidth="19"/>
      <path d="m247 143 20 21" stroke="#4748ae" strokeWidth="12"/>
      <path d="m262 159 34 36" stroke="#414198" strokeWidth="19"/>
      <path d="m262 158 34 36" stroke="#6868d9" strokeWidth="15"/>
      <path d="m265 156 32 34" stroke="#a9b2ff" strokeWidth="4"/>
      <circle cx="212" cy="114" r="53" fill="#5250b2" opacity=".15"/>
      <circle cx="214" cy="108" r="52" fill={'url(#'+id+'spine)'} stroke="#4d4cad" strokeWidth="2"/>
      <circle cx="214" cy="106" r="48.5" stroke="#cacfff" strokeWidth="2"/>
      <circle cx="214" cy="108" r="43" fill={'url(#'+id+'glass)'} stroke="#4e51ad" strokeWidth="2"/>
      <path d="m181 113 26-22 27-4 12 31-31 15-34-20 39-4 14-22m-27 4 13 18 26 9m-26-9-5 24" stroke="#7778d5" strokeWidth="2"/>
      <g stroke="white" strokeWidth="2.25" fill="#6968d9">
        <circle cx="181" cy="113" r="6"/><circle cx="207" cy="91" r="5"/>
        <circle cx="234" cy="87" r="7" fill="#239f9d"/><circle cx="246" cy="118" r="5.5"/>
        <circle cx="215" cy="133" r="6.5" fill="#239f9d"/><circle cx="220" cy="109" r="8"/>
      </g>
      <path d="M180 99q3-21 29-29" stroke="white" strokeWidth="5" opacity=".8"/>
    </g>
    <g stroke="currentColor" strokeWidth="1.8">
      <path d="M49 71h14m-7-7v14m243-35h12m-6-6v12M63 157h9m-4.5-4.5v9"/>
      <path d="M313 120q0 11-11 11 11 0 11 11 0-11 11-11-11 0-11-11Z" fill="#fff" />
      <circle cx="40" cy="139" r="4" fill="#b4c1ff" /><circle cx="335" cy="86" r="4" fill="#b7eeee"/>
    </g>
  </svg>;
}
