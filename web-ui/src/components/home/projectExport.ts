import { plainMarkdown as plain } from '../../utils/plainMarkdown';
import type { Project } from '../../api/researchProjects';
import type { Bookmark, SavedPaper } from '../mypage/types';
import type { ProjectItems } from './ResearchProjects';

export const contextFields = [
  ['goal', '연구 목표', 2000], ['findings', '주요 발견', 6000], ['conflicts', '서로 다른 결과와 조건', 3000],
] as const;
export const projectFields = [...contextFields, ['questions', '미해결 질문', 3000]] as const;

function bibliography(paper: Partial<SavedPaper>) {
  return [paper.title, paper.authors?.join(', '), paper.year, paper.venue,
    paper.doi ? 'DOI ' + paper.doi : paper.arxiv_id ? 'arXiv ' + paper.arxiv_id : null]
    .filter(Boolean).map(value => plain(String(value))).join(' · ');
}

export function projectMarkdown(
  project: Project, items: ProjectItems, savedById: Map<string, Bookmark>, includeNotes: boolean,
) {
  const lines = ['# ' + plain(project.name)];
  if (includeNotes) {
    for (const [key, label] of projectFields) {
      if (project[key].trim()) lines.push('', '## ' + label, '', ...project[key].split(/\r?\n/).map(line => '> ' + plain(line)));
    }
  }
  lines.push('', '## 저장 자료', '');
  for (const item of items.saved) {
    const saved = savedById.get(item.id);
    if (saved?.paper_summary) lines.push('- ' + bibliography(saved.paper_summary));
    else if (saved?.collection_index?.length) {
      lines.push('- ' + plain(item.title));
      for (const paper of saved.collection_index) lines.push('  - ' + (bibliography(paper) || ('논문 ' + paper.rank)));
    } else lines.push('- ' + plain(item.title));
  }
  if (!items.saved.length) lines.push('저장한 자료가 없습니다.');
  const reviews = items.reviews.filter(review => review.status === '완료' && review.reportAvailable !== false);
  lines.push('', '## 완료된 딥리뷰', '', ...reviews.map(review => '- ' + plain(review.title)));
  if (!reviews.length) lines.push('확인할 수 있는 완료 리뷰가 없습니다.');
  return lines.join('\n') + '\n';
}

export function saveProjectMarkdown(markdown: string, filename = '집현전-프로젝트.md') {
  const url = URL.createObjectURL(new Blob([markdown], { type: `text/${filename.endsWith('.txt') ? 'plain' : 'markdown'};charset=utf-8` }));
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
}
