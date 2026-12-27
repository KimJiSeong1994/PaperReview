import type { GraphData } from '../../types';

export interface ReadingPoint {
  x: number;
  y: number;
}

export interface ReadingLayout {
  points: Map<string, ReadingPoint>;
  groups: string[][];
}

interface Component {
  ids: string[];
  edges: Array<{ source: string; target: string; weight: number }>;
}

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

const keyOf = (value: unknown): string => String(value);

function components(graph: GraphData): Component[] {
  const ids = graph.nodes.map(node => keyOf(node.id)).sort();
  const available = new Set(ids);
  const neighbors = new Map(ids.map(id => [id, new Set<string>()]));
  const edges = graph.edges.flatMap(edge => {
    const source = keyOf(edge.source);
    const target = keyOf(edge.target);
    if (source === target || !available.has(source) || !available.has(target)) return [];
    neighbors.get(source)?.add(target);
    neighbors.get(target)?.add(source);
    return [{ source, target, weight: edge.weight ?? 0.1 }];
  });
  const pending = new Set(ids);
  const found: Component[] = [];

  while (pending.size > 0) {
    const first = [...pending].sort()[0];
    const queue = [first];
    const memberIds: string[] = [];
    pending.delete(first);
    while (queue.length > 0) {
      const id = queue.shift()!;
      memberIds.push(id);
      [...(neighbors.get(id) ?? [])].sort().forEach(neighbor => {
        if (!pending.delete(neighbor)) return;
        queue.push(neighbor);
      });
    }
    memberIds.sort();
    const memberSet = new Set(memberIds);
    found.push({
      ids: memberIds,
      edges: edges.filter(edge => memberSet.has(edge.source) && memberSet.has(edge.target)),
    });
  }

  return found.sort((left, right) => (
    right.ids.length - left.ids.length || left.ids[0].localeCompare(right.ids[0])
  ));
}

function componentBounds(parts: Component[], width: number, height: number): Bounds[] {
  const count = parts.length;
  const edgeX = Math.min(52, Math.max(32, width * 0.075));
  const edgeY = Math.min(58, Math.max(39, height * 0.16));
  const usable: Bounds = {
    x: edgeX,
    y: edgeY,
    width: Math.max(1, width - edgeX * 2),
    height: Math.max(1, height - edgeY * 2),
  };
  if (count <= 1) return [usable];

  const gapX = Math.min(64, Math.max(46, width * 0.1));
  const gapY = Math.min(52, Math.max(34, height * 0.14));
  // Let the largest component use the full height while small pairs share a column.
  if (count <= 3) {
    const share = parts[0].ids.length / parts.reduce((sum, p) => sum + p.ids.length, 0);
    const free = Math.max(2, usable.width - gapX);
    const left = free * Math.min(.68, Math.max(.5, share));
    const right = { x: edgeX + left + gapX, width: free - left };
    const h = count === 2 ? usable.height : Math.max(1, (usable.height - gapY) / 2);
    return [{ ...usable, width: left }, ...parts.slice(1).map((_, i) => (
      { ...right, y: edgeY + i * (h + gapY), height: h }
    ))];
  }
  const columns = Math.max(2, Math.min(count, Math.round(Math.sqrt(count * width / height))));
  const rows = Math.ceil(count / columns);
  const gap = Math.min(gapX, gapY, usable.width / (columns * 2), usable.height / (rows * 2));
  const cellWidth = (usable.width - gap * (columns - 1)) / columns;
  const cellHeight = (usable.height - gap * (rows - 1)) / rows;
  return Array.from({ length: count }, (_, index) => ({
    x: usable.x + (index % columns) * (cellWidth + gap),
    y: usable.y + Math.floor(index / columns) * (cellHeight + gap),
    width: cellWidth,
    height: cellHeight,
  }));
}

function initialPositions(component: Component, graph: GraphData): Map<string, ReadingPoint> {
  const byId = new Map(graph.nodes.map(node => [keyOf(node.id), node]));
  const source = component.ids.map(id => byId.get(id)!);
  const distinct = new Set(source.map(node => `${node.x}:${node.y}`)).size > 1;
  const points = new Map<string, ReadingPoint>();
  source.forEach((node, index) => {
    if (distinct && Number.isFinite(node.x) && Number.isFinite(node.y)) {
      points.set(keyOf(node.id), { x: node.x, y: node.y });
      return;
    }
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / source.length;
    points.set(keyOf(node.id), { x: Math.cos(angle), y: Math.sin(angle) });
  });
  return points;
}

function relax(component: Component, graph: GraphData): Map<string, ReadingPoint> {
  const positions = initialPositions(component, graph);
  if (component.ids.length === 1) return positions;
  const velocity = new Map(component.ids.map(id => [id, { x: 0, y: 0 }]));
  const degrees = new Map(component.ids.map(id => [id, 0]));
  component.edges.forEach(edge => {
    degrees.set(edge.source, (degrees.get(edge.source) ?? 0) + 1);
    degrees.set(edge.target, (degrees.get(edge.target) ?? 0) + 1);
  });
  const anchor = [...component.ids].sort((left, right) => (
    (degrees.get(right) ?? 0) - (degrees.get(left) ?? 0) || left.localeCompare(right)
  ))[0];

  for (let iteration = 0; iteration < 220; iteration += 1) {
    const force = new Map(component.ids.map(id => [id, { x: 0, y: 0 }]));
    for (let leftIndex = 0; leftIndex < component.ids.length; leftIndex += 1) {
      for (let rightIndex = leftIndex + 1; rightIndex < component.ids.length; rightIndex += 1) {
        const leftId = component.ids[leftIndex];
        const rightId = component.ids[rightIndex];
        const left = positions.get(leftId)!;
        const right = positions.get(rightId)!;
        const dx = left.x - right.x || (leftId < rightId ? -0.001 : 0.001);
        const dy = left.y - right.y || 0.001;
        const distanceSquared = Math.max(0.012, dx * dx + dy * dy);
        const strength = 0.018 / distanceSquared;
        const distance = Math.sqrt(distanceSquared);
        force.get(leftId)!.x += (dx / distance) * strength;
        force.get(leftId)!.y += (dy / distance) * strength;
        force.get(rightId)!.x -= (dx / distance) * strength;
        force.get(rightId)!.y -= (dy / distance) * strength;
      }
    }
    component.edges.forEach(edge => {
      const source = positions.get(edge.source)!;
      const target = positions.get(edge.target)!;
      const dx = target.x - source.x;
      const dy = target.y - source.y;
      const distance = Math.max(0.001, Math.hypot(dx, dy));
      const desired = 0.72 - Math.min(0.24, edge.weight * 0.45);
      const strength = (distance - desired) * 0.035;
      force.get(edge.source)!.x += (dx / distance) * strength;
      force.get(edge.source)!.y += (dy / distance) * strength;
      force.get(edge.target)!.x -= (dx / distance) * strength;
      force.get(edge.target)!.y -= (dy / distance) * strength;
    });
    component.ids.forEach(id => {
      const point = positions.get(id)!;
      const pull = id === anchor ? 0.018 : 0.005;
      force.get(id)!.x -= point.x * pull;
      force.get(id)!.y -= point.y * pull;
      const previous = velocity.get(id)!;
      const next = {
        x: (previous.x + force.get(id)!.x) * 0.76,
        y: (previous.y + force.get(id)!.y) * 0.76,
      };
      velocity.set(id, next);
      point.x += next.x;
      point.y += next.y;
    });
  }
  return positions;
}

function fit(points: Map<string, ReadingPoint>, bounds: Bounds): Map<string, ReadingPoint> {
  if (points.size === 1) {
    const [id] = points.keys();
    return new Map([[id, { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }]]);
  }
  // Fit the relaxed shape into a panel that may be much taller than it is
  // wide. Pick the angle that leaves the most space between button centers.
  let best = new Map<string, ReadingPoint>();
  let bestGap = -1;
  for (let step = 0; step < 12; step++) {
    const angle = step * Math.PI / 12;
    const rotated = [...points].map(([id, { x, y }]) => ({
      id, x: x * Math.cos(angle) - y * Math.sin(angle), y: -y * Math.cos(angle) - x * Math.sin(angle),
    }));
    const xs = rotated.map(p => p.x), ys = rotated.map(p => p.y);
    const minX = Math.min(...xs), minY = Math.min(...ys);
    const dx = Math.max(.001, Math.max(...xs) - minX), dy = Math.max(.001, Math.max(...ys) - minY);
    const scale = Math.min(bounds.width / dx, bounds.height / dy);
    const stretch = rotated.length === 2 ? 1 : 2.5;
    const sx = Math.min(scale * stretch, bounds.width / dx);
    const sy = Math.min(scale * stretch, bounds.height / dy);
    const fitted = rotated.map(p => ({
      id: p.id,
      x: bounds.x + bounds.width / 2 + (p.x - minX - dx / 2) * sx,
      y: bounds.y + bounds.height / 2 + (p.y - minY - dy / 2) * sy,
    }));
    let gap = Infinity;
    fitted.forEach((p, i) => {
      for (let j = 0; j < i; j++) {
        gap = Math.min(gap, Math.hypot(p.x - fitted[j].x, p.y - fitted[j].y));
      }
    });
    if (gap > bestGap) {
      bestGap = gap;
      best = new Map(fitted.map(({ id, x, y }) => [id, { x, y }]));
    }
  }
  return best;
}

// The spring layout operates in graph units. Resolve collisions after fitting
// it to the viewport so a 44px button cannot cover the center of its neighbor.
function separate(points: ReadingPoint[], w: number, h: number) {
  const clampX = (x: number) => Math.max(32, Math.min(w - 32, x));
  const clampY = (y: number) => Math.max(39, Math.min(h - 39, y));
  for (let pass = 0; pass < 80; pass++) {
    let moved = false;
    points.forEach((point, index) => {
      for (let i = 0; i < index; i++) {
        const other = points[i];
        const dx = point.x - other.x, dy = point.y - other.y;
        const distance = Math.hypot(dx, dy);
        if (distance >= 45) continue;
        const offset = (46 - distance) / 2;
        const x = distance ? dx / distance * offset : offset;
        const y = distance ? dy / distance * offset : 0;
        point.x = clampX(point.x + x);
        point.y = clampY(point.y + y);
        other.x = clampX(other.x - x);
        other.y = clampY(other.y - y);
        moved = true;
      }
    });
    if (!moved) break;
  }
}

/** Stable, selection-independent positions for the connected reading map. */
export function readingLayout(graph: GraphData, width: number, height: number): ReadingLayout {
  const safeWidth = Math.max(1, width);
  const safeHeight = Math.max(1, height);
  if (graph.nodes.length === 0) return { points: new Map(), groups: [] };
  const parts = components(graph);
  const slots = componentBounds(parts, safeWidth, safeHeight);
  const points = new Map<string, ReadingPoint>();
  parts.forEach((part, index) => {
    fit(relax(part, graph), slots[index]).forEach((point, id) => points.set(id, point));
  });
  separate([...points.values()], safeWidth, safeHeight);
  return {
    points,
    groups: parts.map(part => part.ids),
  };
}
