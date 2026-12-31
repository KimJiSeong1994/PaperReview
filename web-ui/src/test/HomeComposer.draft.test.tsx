import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HomeComposer from '../components/home/HomeComposer';

vi.mock('../api/bookmarks', () => ({ getBookmarks: vi.fn().mockResolvedValue({ bookmarks: [
  { id: 'same-2', title: '같은 제목', topic: '실험', created_at: '2026-01-01' },
] }) }));
vi.mock('../api/me', () => ({ fetchMyReviewSessions: vi.fn().mockResolvedValue({ sessions: [
  { session_id: 'failed-3', title: '처리 실패', status: 'failed' },
] }) }));

const local = new Map<string, string>();
Object.defineProperty(window, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => local.set(key, value),
    removeItem: (key: string) => local.delete(key),
    clear: () => local.clear(),
  },
});

const props = {
  initialQuery: '',
  onSearch: vi.fn(),
  guidanceMessage: null,
  guidanceSticky: false,
  onQueryChange: vi.fn(),
};

describe('HomeComposer draft and local PDF safety', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:local-pdf'),
      revokeObjectURL: vi.fn(),
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('restores a per-surface draft after remounting', () => {
    const first = render(<HomeComposer {...props} draftKey="home:reader" />);
    fireEvent.change(screen.getByRole('textbox', { name: '논문 검색' }), { target: { value: '비용 비교 논문' } });
    expect(sessionStorage.getItem('jh.composerDraft:home:reader')).toBe('비용 비교 논문');
    first.unmount();

    render(<HomeComposer {...props} draftKey="home:reader" />);
    expect(screen.getByRole('textbox', { name: '논문 검색' })).toHaveValue('비용 비교 논문');
  });

  it('previews a local PDF without clearing the draft', async () => {
    Object.defineProperty(Blob.prototype, 'text', {
      configurable: true,
      value: vi.fn().mockResolvedValue('%PDF-1.7'),
    });
    render(<HomeComposer {...props} draftKey="home:reader" />);
    const box = screen.getByRole('textbox', { name: '논문 검색' });
    fireEvent.change(box, { target: { value: '내 질문' } });
    const input = document.querySelector('input[type=file]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['%PDF-1.7'], 'paper.pdf', { type: 'application/pdf' })] } });
    expect(await screen.findByTitle('paper.pdf 미리보기')).toHaveAttribute('src', 'blob:local-pdf');
    expect(box).toHaveValue('내 질문');
    fireEvent.click(screen.getByRole('button', { name: 'PDF 미리보기 닫기', hidden: true }));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local-pdf');
  });

  it('rejects a non-PDF and keeps the question', async () => {
    Object.defineProperty(Blob.prototype, 'text', {
      configurable: true,
      value: vi.fn().mockResolvedValue('plain'),
    });
    render(<HomeComposer {...props} draftKey="home:reader" />);
    const box = screen.getByRole('textbox', { name: '논문 검색' });
    fireEvent.change(box, { target: { value: '보존할 질문' } });
    const input = document.querySelector('input[type=file]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['plain'], 'wrong.pdf', { type: 'application/pdf' })] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('작성한 질문은 그대로 유지됩니다');
    expect(box).toHaveValue('보존할 질문');
  });

  it('isolates reply drafts by account and lets a paper be inserted without sending', () => {
    localStorage.setItem('username', 'reader-a');
    const papers = [{ doc_id: 'd1', title: 'Paper One', authors: [] }];
    const first = render(<HomeComposer {...props} variant="reply" replyPapers={papers} />);
    const box = screen.getByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.change(box, { target: { value: '기존 질문' } });
    fireEvent.click(screen.getByRole('button', { name: '논문 넣기' }));
    fireEvent.click(screen.getByRole('button', { name: /1번.*Paper One/ }));
    expect(box).toHaveValue('기존 질문 1번 ');
    expect(props.onSearch).not.toHaveBeenCalled();
    first.unmount();

    localStorage.setItem('username', 'reader-b');
    render(<HomeComposer {...props} variant="reply" replyPapers={papers} />);
    expect(screen.getByRole('textbox', { name: '이어서 물어보세요' })).toHaveValue('');
  });

  it('keeps the edited question and replaces the exact source without sending early', async () => {
    const onSearch = vi.fn();
    render(<HomeComposer {...props} draftKey="home:reader" initialQuery="제안" onSearch={onSearch}
      initialReference={{ id: 'same-1', kind: 'bookmark', title: '같은 제목' }} />);
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: '다른 데이터셋에서는?' } });
    fireEvent.click(screen.getByRole('button', { name: '참조 자료 변경' }));
    fireEvent.click(await screen.findByRole('button', { name: /same-2/ }));
    expect(box).toHaveValue('다른 데이터셋에서는?');
    expect(screen.getByRole('button', { name: '선택한 자료로 질문 보내기' })).toBeTruthy();
    expect(onSearch).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSearch).toHaveBeenCalledWith('다른 데이터셋에서는?', { kind: 'bookmark', id: 'same-2', title: '같은 제목' });
  });

  it('does not silently bind the source suggested for a different draft', () => {
    sessionStorage.setItem('jh.composerDraft:home:reader', '내가 쓰던 질문');
    const onSearch = vi.fn();
    render(<HomeComposer {...props} draftKey="home:reader" initialQuery="제안" onSearch={onSearch}
      initialReference={{ id: 'bk', kind: 'bookmark', title: '저장 논문' }} />);
    const box = screen.getByRole('textbox');
    expect(box).toHaveValue('내가 쓰던 질문');
    expect(screen.getByRole('button', { name: '이 자료 적용' })).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSearch).toHaveBeenCalledWith('내가 쓰던 질문');
  });
});

describe('explicit comparisons', () => {
  beforeEach(() => sessionStorage.clear());
  const paper = { doc_id: 'd1', title: '비교할 연구', authors: [] };
  const source = { kind: 'bookmark' as const, id: 'b', title: '저장한 연구' };

  it('binds a picked rank to its search and forgets the selection when edited out', () => {
    const onSearch = vi.fn();
    render(<HomeComposer {...props} variant="reply" initialReference={source} replyPapers={[paper]}
      replySearchSeq={4} initialQuery="비교" onSearch={onSearch} />);
    fireEvent.click(screen.getByRole('button', { name: '논문 넣기' }));
    fireEvent.click(screen.getByRole('button', { name: /1번.*비교할 연구/ }));
    expect(screen.getByRole('button', { name: '1번 비교에서 제외' })).toBeVisible();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '이전 질문' } });
    expect(screen.queryByRole('button', { name: '1번 비교에서 제외' })).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '1번과 비교해 줘' } });
    fireEvent.click(screen.getByRole('button', { name: '1번 비교에 추가' }));
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    expect(onSearch).toHaveBeenCalledWith('1번과 비교해 줘', { ...source, search_seq: 4, paper_indices: [1] });
  });

  it('keeps quoted numbers inert and never moves a comparison to a new result set', () => {
    const onSearch = vi.fn();
    const composer = (seq: number) => <HomeComposer {...props} variant="reply" initialReference={source}
      replyPapers={[paper]} replySearchSeq={seq} initialQuery="인용문 ‘1번’ 번역" onSearch={onSearch} />;
    const { rerender } = render(composer(2));
    fireEvent.click(screen.getByRole('button', { name: '1번 비교에 추가' }));
    rerender(composer(4));
    expect(screen.getByRole('button', { name: '보내기' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '비교 논문 해제' }));
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(onSearch).toHaveBeenCalledWith('인용문 ‘1번’ 번역', source);
  });

  it('requires an explicit decision before answering a typed mixed comparison', () => {
    const onSearch = vi.fn();
    render(<HomeComposer {...props} variant="reply" initialReference={source} replyPapers={[paper]}
      replySearchSeq={4} initialQuery="1번과 비교해 줘" onSearch={onSearch} />);
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(onSearch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '1번 비교에 추가' }));
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    expect(onSearch).toHaveBeenCalledWith('1번과 비교해 줘', expect.objectContaining({ paper_indices: [1] }));
  });

  it('leaves a dialog keyboard shortcut inside the dialog', () => {
    render(<><HomeComposer {...props} /><div role="dialog"><button>닫기</button></div></>);
    const button = screen.getByText('닫기');
    button.focus();
    fireEvent.keyDown(button, { key: '/' });
    expect(button).toHaveFocus();
  });
});
