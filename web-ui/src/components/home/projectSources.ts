import type { Project } from '../../api/researchProjects';
import type { Category } from './libraryConnections';

export type ProjectItems = Record<Category, {
  id: string; title: string; at?: string; status?: string; reportAvailable?: boolean;
}[]>;

export function projectSources(project: Project, items?: ProjectItems) {
  const available = items?.reviews.filter(item => item.status === '완료' && item.reportAvailable !== false) ?? [];
  const sources = [
    ...(items?.saved ?? []).map(({ id, title, at }) => ({ ref: { kind: 'bookmark' as const, id, title }, at })),
    ...available.map(({ id, title, at }) => ({ ref: { kind: 'review' as const, id, title }, at })),
  ];
  // The library includes one-hop related items. The evidence API accepts explicit links only.
  const direct = sources.map(s => s.ref).filter(ref => project.entries.some(
    entry => entry.kind === (ref.kind === 'bookmark' ? 'saved' : 'reviews') && entry.id === ref.id,
  ));
  return { sources, direct, available };
}
