import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import SharedView from '../components/SharedView';
import { getSharedBookmark } from '../api/client';

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return { ...actual, getSharedBookmark: vi.fn() };
});

/**
 * The public share page composes an internal class:
 * `SharedView` renders `shared-view-report-content mypage-report-content`.
 * Every `.mypage-report-content` rule therefore ships to an unauthenticated,
 * indexed page. This file is the canary for that — it gates the CSS phases.
 *
 * What it does NOT do: jsdom applies no CSS, so a wrong font-size, a broken
 * colour or a lost `word-break` all pass here. Appearance is verified by hand
 * at /share/<token> in both themes.
 */
const REPORT = [
  '## 초록',
  '',
  '본문 문단입니다.',
  '',
  '| 모델 | 점수 |',
  '| --- | --- |',
  '| DeepWalk | 0.81 |',
  '',
  '```python',
  'print("hello")',
  '```',
  '',
  '<script>alert(1)</script>',
  '',
  '<div class="injected">xss</div>',
].join('\n');

const DATA = {
  id: 'bm_20260101_000000_abc',
  title: '공유 리포트',
  query: 'graph representation learning',
  papers: [],
  num_papers: 0,
  report_markdown: REPORT,
  created_at: '2026-01-01T00:00:00Z',
  tags: [],
  topic: 'General',
};

function renderShared() {
  return render(
    <MemoryRouter initialEntries={['/share/sh_testtoken']}>
      <Routes>
        <Route path="/share/:token" element={<SharedView />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('SharedView canary', () => {
  beforeEach(() => {
    vi.mocked(getSharedBookmark).mockResolvedValue(DATA as never);
  });

  it('provides a Korean read-only reader with working section targets', async () => {
    vi.mocked(getSharedBookmark).mockResolvedValue({
      ...DATA, papers: [{ title: 'Source' }], num_papers: 1,
      highlights: [{ id: 'h', text: '본문 문단입니다.', memo: '검토 메모' }],
    } as never);
    renderShared();
    await screen.findByText('공유 리포트');
    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('id', 'main');
    expect(main).toHaveAttribute('tabindex', '-1');
    expect(screen.getByText(/읽기 전용/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '집현전 홈으로' })).toHaveAttribute('href', '/');
    const links = screen.getByRole('navigation', { name: '공유 리포트 목차' }).querySelectorAll('a');
    expect(Array.from(links).map(link => link.hash)).toEqual(['#shared-report', '#shared-papers', '#shared-highlights']);
    links.forEach(link => expect(document.querySelector(link.hash)).toHaveAttribute('tabindex', '-1'));
  });

  it.each([[410, '공유 기간이 끝났습니다'], [404, '공유 링크를 찾을 수 없습니다']])(
    'explains inactive links (%s) without retrying a revoked report', async (status, label) => {
      vi.mocked(getSharedBookmark).mockRejectedValueOnce({ response: { status } });
      renderShared();
      expect(await screen.findByRole('alert')).toHaveTextContent(label);
      expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
      expect(screen.queryByRole('button', { name: '다시 불러오기' })).toBeNull();
      expect(screen.getByRole('link', { name: '집현전 홈으로' })).toHaveAttribute('href', '/');
    },
  );

  it('recovers from a transient error without reloading the page', async () => {
    vi.mocked(getSharedBookmark).mockRejectedValueOnce(new Error('offline'));
    renderShared();
    fireEvent.click(await screen.findByRole('button', { name: '다시 불러오기' }));
    expect(await screen.findByText('공유 리포트')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('composes the internal report class onto the public surface', async () => {
    const { container } = renderShared();
    await screen.findByText('공유 리포트');

    const content = container.querySelector('.shared-view-report-content');
    expect(content).not.toBeNull();
    // Non-exclusive on purpose: `.prose-base` joins these in Phase 4 and this
    // assertion must keep passing without being edited.
    expect(content).toHaveClass('shared-view-report-content', 'mypage-report-content');
  });

  it('renders the markdown pipeline intact', async () => {
    const { container } = renderShared();
    await screen.findByText('공유 리포트');

    const content = container.querySelector('.shared-view-report-content')!;
    expect(content.querySelector('h2')).not.toBeNull();
    expect(content.querySelector('table')).not.toBeNull();
    expect(content.querySelector('pre > code')).not.toBeNull();
    expect(content.querySelector('p')).not.toBeNull();
  });

  it('never turns raw markup into elements', async () => {
    const { container } = renderShared();
    await screen.findByText('공유 리포트');

    // No `rehypeRaw` on this surface. Assert on elements, not on text: react-markdown
    // escapes raw HTML to visible text rather than dropping it, so asserting the
    // text is absent would fail a correct build.
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('div.injected')).toBeNull();

    // Pin the escaping itself, so adding `rehypeRaw` later fails loudly here.
    const content = container.querySelector('.shared-view-report-content')!;
    await waitFor(() => expect(content.textContent).toContain('<script>alert(1)</script>'));
  });

  it('shows approved notes with a dedicated section and omits private query metadata', async () => {
    vi.mocked(getSharedBookmark).mockResolvedValue({ ...DATA, notes: '허용된 메모' });
    renderShared();
    expect(await screen.findByText('허용된 메모')).toBeVisible();
    expect(screen.getByRole('link', { name: '연구 메모' })).toHaveAttribute('href', '#shared-notes');
    expect(screen.queryByText(DATA.query)).toBeNull();
  });

  it('links HTTPS paper metadata and offers title copy for unsafe or missing URLs', async () => {
    vi.mocked(getSharedBookmark).mockResolvedValue({
      ...DATA,
      num_papers: 3,
      papers: [
        { title: 'Public PDF', pdf_url: 'https://example.org/paper.pdf', authors: [] },
        { title: 'Unsafe URL', url: 'javascript:alert(1)', authors: [] },
        { title: 'DOI paper', doi: '10.1000/example', authors: [] },
      ],
    } as never);
    renderShared();
    await screen.findByText('Public PDF');

    expect(screen.getAllByRole('link', { name: '원문 보기 ↗' })).toHaveLength(2);
    expect(screen.getByText('Public PDF').closest('.shared-view-paper-item')?.querySelector('a'))
      .toHaveAttribute('href', 'https://example.org/paper.pdf');
    expect(screen.getByText('Unsafe URL').closest('.shared-view-paper-item')?.querySelector('a')).toBeNull();
    expect(screen.getByText('Unsafe URL').closest('.shared-view-paper-item')?.querySelector('button'))
      .toHaveTextContent('제목 복사');
  });
});
