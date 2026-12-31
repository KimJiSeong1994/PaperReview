import { describe, expect, it } from 'vitest';
import { projectMarkdown } from '../components/home/projectExport';

const project = {
  id: 'proj-24', name: '장기 기억 비교', goal: '비공개 가설', findings: '발견 내용\n## <script>오염</script>',
  conflicts: '평가 세트', questions: '다음에는?', revision: 4, updated_at: '', entries: [],
};
const items = {
  history: [{ id: 'thread-secret', title: '노출되면 안 되는 사용자 질문' }],
  saved: [{ id: 'bm-secret', title: '개인 폴더' }],
  reviews: [{ id: 'rev-secret', title: '검색 정확도 검증', status: '완료' },
    { id: 'stopped', title: '끝나지 않은 분석', status: '실패' }],
};
const saved = new Map([['bm-secret', {
  id: 'bm-secret', session_id: '', title: '메모 제목', query: '비공개 검색', created_at: '', topic: '주제', num_papers: 1, tags: [],
  paper_summary: { title: 'A [signed](https://example.org) <img src=x>', authors: ['Ji Kim'], year: 2024,
    doi: '10.1000/article', url: 'https://example.org/private?access_token=private-token' },
}]]);

describe('project summary export', () => {
  it('exports available paper metadata and completed review titles without private links, IDs or study notes', () => {
    const result = projectMarkdown(project, items, saved, false);
    expect(result).toContain('장기 기억 비교');
    expect(result).toContain('Ji Kim');
    expect(result).toContain('10.1000/article');
    expect(result).toContain('검색 정확도 검증');
    expect(result).not.toMatch(/비공개|다음에는|끝나지 않은|노출되면|개인 폴더|private-token|secret|proj-24|<img|\]\(/);
  });
  it('opts into editable project notes only, escaping embedded markup', () => {
    const result = projectMarkdown(project, items, saved, true);
    expect(result).toContain('비공개 가설');
    expect(result).toContain('발견 내용');
    expect(result).toContain('다음에는?');
    expect(result).not.toMatch(/<script>|사용자 질문|비공개 검색/);
  });
});
