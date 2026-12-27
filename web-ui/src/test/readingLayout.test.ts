import { describe, expect, it } from 'vitest';
import type { GraphData } from '../types';
import { readingLayout } from '../components/conversation/readingLayout';

const graph = (count: number, edges: GraphData['edges']): GraphData => ({
  nodes: Array.from({ length: count }, (_, index) => ({
    id: String(index + 1), title: `Paper ${index + 1}`, x: Math.cos(index), y: Math.sin(index),
  })),
  edges,
});

function expectInside(layout: ReturnType<typeof readingLayout>, width: number, height: number) {
  expect(layout.points.size).toBeGreaterThan(0);
  layout.points.forEach(point => {
    expect(point.x).toBeGreaterThanOrEqual(31);
    expect(point.x).toBeLessThanOrEqual(width - 31);
    expect(point.y).toBeGreaterThanOrEqual(29);
    expect(point.y).toBeLessThanOrEqual(height - 29);
  });
}

function minimumDistance(layout: ReturnType<typeof readingLayout>): number {
  const values = [...layout.points.values()];
  return Math.min(...values.flatMap((left, index) => (
    values.slice(index + 1).map(right => Math.hypot(left.x - right.x, left.y - right.y))
  )));
}

describe('readingLayout', () => {
  it('is deterministic, bounded and does not depend on node ordering', () => {
    const data = graph(5, [
      { source: '1', target: '2', weight: 0.2 }, { source: '2', target: '3', weight: 0.3 },
      { source: '3', target: '4', weight: 0.15 }, { source: '2', target: '5', weight: 0.18 },
    ]);
    const first = readingLayout(data, 560, 420);
    const reordered = readingLayout({ ...data, nodes: [...data.nodes].reverse() }, 560, 420);
    expect([...first.points]).toEqual([...reordered.points]);
    expectInside(first, 560, 420);
    expect(minimumDistance(first)).toBeGreaterThanOrEqual(38);
  });

  it('keeps two connected components in separate left-to-right regions', () => {
    const data = graph(6, [
      { source: '1', target: '2' }, { source: '2', target: '3' },
      { source: '4', target: '5' }, { source: '5', target: '6' },
    ]);
    const layout = readingLayout(data, 390, 300);
    expect(layout.groups).toHaveLength(2);
    const [left, right] = layout.groups.map(group => group.map(id => layout.points.get(id)!.x));
    expect(Math.max(...left)).toBeLessThan(Math.min(...right));
    expectInside(layout, 390, 300);
    expect(minimumDistance(layout)).toBeGreaterThanOrEqual(35);
  });

  it('lays out a single node in the plot center', () => {
    const layout = readingLayout(graph(1, []), 320, 260);
    expect(layout.points.get('1')?.x).toBeCloseTo(160);
    expect(layout.points.get('1')?.y).toBeCloseTo(130);
  });

  it('keeps dense 50-node input finite and within the plot', () => {
    const edges = Array.from({ length: 49 }, (_, index) => ({
      source: String(index + 1), target: String(index + 2), weight: 0.2,
    }));
    const layout = readingLayout(graph(50, edges), 720, 510);
    expect(layout.points.size).toBe(50);
    expectInside(layout, 720, 510);
    expect([...layout.points.values()].every(point => Number.isFinite(point.x) && Number.isFinite(point.y))).toBe(true);
  });

  it('gives a larger connected component more space than an adjacent trio', () => {
    const pairs = [[1, 2], [1, 6], [2, 3], [2, 6], [4, 9], [5, 9], [6, 7], [7, 8]];
    const data = graph(9, pairs.map(([source, target]) => ({
      source: String(source), target: String(target), weight: 0.15,
    })));
    const layout = readingLayout(data, 560, 420);
    expect(layout.points.size).toBe(9);
    expect(layout.groups.map(group => group.length)).toEqual([6, 3]);
    expectInside(layout, 560, 420);
    expect(minimumDistance(layout)).toBeGreaterThanOrEqual(37);
  });

  it('separates touch targets even with a fully linked core on a phone', () => {
    const edges = Array.from({ length: 36 }, (_, i) => Array.from({ length: i }, (__, j) => ({
      source: String(i + 1), target: String(j + 1), weight: .6,
    }))).flat();
    const layout = readingLayout(graph(36, edges), 360, 368);
    expectInside(layout, 360, 368);
    expect(minimumDistance(layout)).toBeGreaterThanOrEqual(40);
  });

  it('keeps many disconnected pairs inside the mobile viewport', () => {
    const pairs = Array.from({ length: 25 }, (_, i) => ({ source: String(i * 2 + 1), target: String(i * 2 + 2) }));
    const layout = readingLayout(graph(50, pairs), 320, 264);
    expect(layout.points.size).toBe(50);
    expectInside(layout, 320, 264);
  });
});
