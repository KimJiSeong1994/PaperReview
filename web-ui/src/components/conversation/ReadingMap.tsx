import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { GraphData, Paper } from '../../types';
import { describeEdgeMethod, estimateTextWidthPx, graphEdgeKey, neighborhoodSubgraph, pathEdgeKeys } from '../graph/graphPresentation';
import { citationLabel } from './conversationBlocks';
import { readingLayout, type ReadingPoint } from './readingLayout';
import { paperLabel } from './readingPrompts';
import type { ReadingSettings } from './readingGraphData';

interface MapProps {
  graph: GraphData;
  byId: Map<string, { paper: Paper; rank: number }>;
  active: string;
  related: Set<string>;
  cited: number[];
  path: string[];
  settings: ReadingSettings;
  focus: boolean;
  onSelect: (paper: Paper) => void;
  isolatedCount: number;
  onShowIsolated: () => void;
}

function arc(a: ReadingPoint, b: ReadingPoint) {
  const bend = Math.min(.17, 38 / Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)));
  const x = (a.x + b.x) / 2 + (b.y - a.y) * bend;
  const y = (a.y + b.y) / 2 - (b.x - a.x) * bend;
  return `M${a.x} ${a.y} Q${x} ${y} ${b.x} ${b.y}`;
}

// Trace a rounded envelope around the outermost papers of each connected
// group. The soft maximum avoids sharp corners at the end of a chain.
function contours(points: ReadingPoint[]) {
  const boundary = Array.from({ length: 48 }, (_, i) => {
    const angle = i * Math.PI / 24;
    const dx = Math.cos(angle), dy = Math.sin(angle);
    const projections = points.map(p => dx * p.x + dy * p.y);
    const max = Math.max(...projections);
    const softness = Math.max(18, (max - Math.min(...projections)) / 5);
    let x = 0, y = 0, total = 0;
    points.forEach((point, j) => {
      const weight = Math.exp((projections[j] - max) / softness);
      x += weight * point.x;
      y += weight * point.y;
      total += weight;
    });
    const wave = 5 * Math.cos(4 * angle) + 3 * Math.sin(3 * angle);
    return { x: x / total + wave * dx, y: y / total + wave * dy, dx, dy };
  });
  return Array.from({ length: 7 }, (_, i) => {
    const pad = 24 + i * 4;
    const curve = boundary.map(({ x, y, dx, dy }) => [x + pad * dx, y + pad * dy]);
    const last = curve[curve.length - 1];
    const mid = (a: number[], b: number[]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2].map(Math.round).join(' ');
    return `M${mid(last, curve[0])}` + curve.map((point, j) =>
      `Q${point.map(Math.round).join(' ')} ${mid(point, curve[(j + 1) % curve.length])}`).join('') + 'Z';
  });
}

interface Marker extends ReadingPoint {
  id: string;
  rank: number;
  title: string;
  meta: string;
  priority: number;
}

function positionLabels(markers: Marker[], width: number, height: number) {
  // Reserve discs as well as labels. Hide lower priority captions when no
  // position fits; every node still has an accessible name and a list entry.
  const occupied = markers.map(({ x, y }) => ({ x, y, w: 27, h: 27 }));
  const labels = new Map<string, { x: number; y: number; w: number; secondary: boolean }>();
  for (const node of [...markers].sort((a, b) => b.priority - a.priority || a.rank - b.rank)) {
    if (labels.size >= (width < 450 ? 9 : 11)) break;
    const current = node.priority === 100;
    const font = current ? 18 : 13;
    const full = Math.min(width * .4, 178, Math.max(64, estimateTextWidthPx(node.title, font) + 24));
    const pad = current ? 23 : 15;
    // Keep the title even when the author/year would collide with another paper.
    const detail = width >= 460 && node.priority >= 80 && Boolean(node.meta);
    for (const secondary of detail ? [true, false] : [false]) {
      const w = secondary ? Math.max(full, 84) : full;
      const h = (current ? 24 : 19) + (secondary ? 16 : 0);
      const center = Math.min(width - w / 2 - 4, Math.max(w / 2 + 4, node.x));
      const dy = (pad + h / 2) * (node.y < height / 2 ? -1 : 1);
      const dx = pad + w / 2;
      const candidates = [
        [center, node.y + dy], [center, node.y - dy],
        [node.x + dx, node.y], [node.x - dx, node.y],
        ...[dy, -dy].flatMap(y => [center - w * .32, center + w * .32].map(x => [x, node.y + y])),
      ];
      for (const [x, y] of candidates) {
        if (x < w / 2 || y < h / 2 || x + w / 2 > width || y + h / 2 > height) continue;
        if (occupied.some(r => Math.abs(r.x - x) < (r.w + w) / 2 && Math.abs(r.y - y) < (r.h + h) / 2)) continue;
        occupied.push({ x, y, w, h });
        labels.set(node.id, { x, y, w, secondary });
        break;
      }
      if (labels.has(node.id)) break;
    }
  }
  return labels;
}

export default function ReadingMap({ graph, byId, active, related, cited, path, settings, focus, onSelect, isolatedCount, onShowIsolated }: MapProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 480, h: 300 });
  const [zoom, setZoom] = useState(1);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setSize({ w: Math.round(width), h: Math.round(height) });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const w = Math.round(size.w * zoom), h = Math.round(size.h * zoom);
  const { points: layout, groups } = useMemo(() => readingLayout(graph, size.w, size.h), [graph, size]);
  const points = useMemo(() => new Map([...layout].map(([id, p]) =>
    [id, { x: p.x * zoom, y: p.y * zoom }])), [layout, zoom]);
  const terrain = useMemo(() => groups.slice(0, 6).map(group =>
    contours(group.map(id => points.get(id)!))), [groups, points]);
  const pathEdges = useMemo(() => pathEdgeKeys(path), [path]);
  // Neighbors are supplied in descending similarity order. Dense results
  // retain every edge and draw the strongest direct links last.
  const leading = new Set([...related].slice(0, 5));
  const density = Math.min(1, graph.nodes.length * 1.5 / Math.max(1, graph.edges.length));
  const minHeight = Math.min(444, Math.ceil(graph.nodes.length / Math.max(1, Math.floor((size.w - 22) / 50))) * 52 + 56);
  const hops = useMemo(() => settings.hops && points.has(active)
    ? neighborhoodSubgraph(graph, active, 50).nodes.filter(n => n.hop_distance)
    : [], [graph, active, settings.hops, points]);
  const distances = new Map(hops.map(n => [String(n.id), n.hop_distance]));
  const colors = new Map(groups.flatMap((group, i) => group.map(id => [id, i % 3] as const)));
  const markers: Marker[] = graph.nodes.map(node => {
    const id = String(node.id);
    const { paper, rank } = byId.get(id)!;
    return {
      id, rank, ...points.get(id)!,
      title: paperLabel(paper, graph.meta?.common_terms),
      meta: paper.authors?.length ? citationLabel(paper) : String(paper.year ?? ''),
      priority: id === active ? 100 : leading.has(id) ? 80 : path.includes(id) ? 75 : cited.includes(rank) ? 65 : related.has(id) ? 40 : 0,
    };
  });
  const labels = settings.labels ? positionLabels(markers, w, h) : new Map<string, never>();
  const edges = graph.edges.map(edge => {
    const a = String(edge.source), b = String(edge.target), key = graphEdgeKey(a, b);
    const direct = a === active || b === active;
    const strongest = direct && (leading.has(a) || leading.has(b));
    const nearby = distances.has(a) && distances.has(b);
    const layer = pathEdges.has(key) ? 4 : strongest ? 3 : direct ? 2 : nearby ? 1 : 0;
    return { a, b, key, layer };
  }).sort((a, b) => a.layer - b.layer);
  const hasSelection = points.has(active);
  const hasCitation = markers.some(node => cited.includes(node.rank));
  useLayoutEffect(() => {
    if (zoom === 1) return;
    const selected = points.get(active);
    const el = viewport.current;
    if (el && selected) {
      el.scrollLeft = selected.x - el.clientWidth / 2;
      el.scrollTop = selected.y - el.clientHeight / 2;
    }
  }, [zoom, active, points]);

  function startDrag(e: PointerEvent<HTMLDivElement>) {
    if (zoom === 1 || e.pointerType !== 'mouse' || e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    const box = e.currentTarget;
    drag.current = { x: e.clientX, y: e.clientY, left: box.scrollLeft, top: box.scrollTop };
    box.setPointerCapture(e.pointerId);
  }

  return (
    <>
      <div className={`reading-map${zoom > 1 ? ' can-pan' : ''}`} ref={viewport} style={{ minHeight }}
        onDoubleClick={e => { if (!(e.target as HTMLElement).closest('button')) setZoom(1); }}
        onPointerDown={startDrag} onLostPointerCapture={() => { drag.current = null; }}
        onPointerMove={e => {
          if (!drag.current) return;
          e.currentTarget.scrollLeft = drag.current.left + drag.current.x - e.clientX;
          e.currentTarget.scrollTop = drag.current.top + drag.current.y - e.clientY;
        }}>
        <div className="reading-space" style={{ width: w, height: h }} role="group" aria-label="그래프에서 논문 선택">
          <svg width={w} height={h} aria-hidden="true" className="reading-lines">
            {terrain.map((outlines, i) => (
              <g key={groups[i][0]} className={`reading-terrain tone-${i % 3}`}>
                {outlines.map((outline, level) => <path key={level} d={outline} />)}
              </g>
            ))}
            {edges.map(({ a, b, key, layer }) => {
              const kind = ['', 'is-near', 'is-secondary', 'is-direct', 'is-path'][layer];
              const strength = layer >= 3 ? 1 : layer > 0 ? .46 : .8 * density * (focus && hasSelection ? .14 : 1);
              return (
                <path key={key} className={`reading-edge tone-${colors.get(a)} ${kind}`}
                  d={arc(points.get(a)!, points.get(b)!)} opacity={Math.min(1, strength * settings.opacity / 80)} />
              );
            })}
          </svg>
          {markers.map(node => {
            const current = active === node.id;
            const label = labels.get(node.id);
            const hop = distances.get(node.id);
            const { paper } = byId.get(node.id)!;
            const marked = cited.includes(node.rank);
            const muted = focus && hasSelection && !related.has(node.id) && !current && !path.includes(node.id) && !hop;
            return (
              <button type="button" key={node.id} data-rank={node.rank} aria-pressed={current}
                aria-label={`${node.rank}번 ${paper.title}${marked ? ' · 답변에서 인용' : ''}${hop ? ` · ${hop}단계` : ''}`}
                style={{ left: node.x, top: node.y }} title={`${node.rank}번 · ${paper.title}`}
                className={`reading-node tone-${colors.get(node.id)}${leading.has(node.id) ? ' linked' : ''}${muted ? ' muted' : ''}${path.includes(node.id) ? ' on-path' : ''}${marked ? ' cited' : ''}`}
                onClick={() => onSelect(paper)}>
                <i aria-hidden="true">{current && !label && <b>{node.rank}</b>}</i>
                {hop && <span className="reading-hop" aria-hidden="true">{hop}</span>}
                {label && <span className="reading-tag" style={{ left: 22 + label.x - node.x, top: 22 + label.y - node.y, width: label.w }}>
                  <span><em>{String(node.rank).padStart(2, '0')}</em> {node.title}</span>
                  {label.secondary && <small>{node.meta}</small>}
                </span>}
              </button>
            );
          })}
        </div>
      </div>
      <div className="reading-map-tools">
        <div className="reading-legend" role="status">
          {settings.hops && hasSelection
            ? [1, 2, 3].map(n => `${n}단계 ${hops.filter(item => item.hop_distance === n).length}편`).join(' · ')
            : <>{hasSelection && <><i />{describeEdgeMethod(graph.meta).label}</>}{hasCitation && <span>◌ 답변 인용</span>}</>}
        </div>
        {isolatedCount > 0 && <button type="button" className="reading-isolated" onClick={onShowIsolated}>
          연결 없는 논문 {isolatedCount}편 보기 ↗
        </button>}
        <div className="reading-zoom" role="group" aria-label="그래프 확대 및 축소">
          <button type="button" aria-label="그래프 축소" disabled={zoom <= 1} onClick={() => setZoom(zoom - .5)}>−</button>
          <button type="button" aria-label="그래프 위치 초기화" onClick={() => setZoom(1)}>{zoom * 100}%</button>
          <button type="button" aria-label="그래프 확대" disabled={zoom >= 3} onClick={() => setZoom(zoom + .5)}>+</button>
        </div>
      </div>
    </>
  );
}
