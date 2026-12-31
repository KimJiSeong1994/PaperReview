import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import HomeComposer from '../components/home/HomeComposer';
import { createDocument, deleteDocument, fetchMyDocuments } from '../api/documents';
import { PdfTextError, readLocalPdf } from '../utils/pdfText';

vi.mock('../api/documents', () => ({ createDocument: vi.fn(), deleteDocument: vi.fn(), fetchMyDocuments: vi.fn() }));
vi.mock('../api/bookmarks', () => ({ getBookmarks: vi.fn().mockResolvedValue({ bookmarks: [
  { id: 'bk-1', title: '저장 논문', topic: '실험', created_at: '2026-01-01' },
] }) }));
vi.mock('../api/me', () => ({ fetchMyReviewSessions: vi.fn().mockResolvedValue({ sessions: [] }) }));
vi.mock('../utils/pdfText', async importOriginal => ({
  ...await importOriginal<typeof import('../utils/pdfText')>(), readLocalPdf: vi.fn(),
}));

const saved = { id: 'doc-1', title: '내 원고', page_count: 3, char_count: 900,
  created_at: '2026-12-30T00:00:00Z', last_used_at: '2026-12-30T00:00:00Z' };
const text = { title: '내 원고', pages: ['본문'], page_count: 3 };
const pin = { key: 2, id: 'doc-1', title: '내 원고' };
const onSearch = vi.fn();
const props = { initialQuery: '', onSearch, guidanceMessage: null, guidanceSticky: false, onQueryChange: vi.fn() };

async function preview(extra = {}) {
  render(<HomeComposer {...props} {...extra} />);
  fireEvent.change(document.querySelector('input[type=file]')!, { target: {
    files: [new File(['%PDF-1.7'], 'draft.pdf', { type: 'application/pdf' })] } });
  await screen.findByTitle('draft.pdf 미리보기');
}
const button = (name: string | RegExp) => screen.getByRole('button', { name, hidden: true });
const type = (value: string) => {
  const box = screen.getByRole('textbox');
  fireEvent.change(box, { target: { value } });
  fireEvent.keyDown(box, { key: 'Enter' });
};

describe('HomeComposer with the reader\'s own PDF', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    Object.defineProperty(Blob.prototype, 'text', { configurable: true, value: async () => '%PDF-1.7' });
    URL.createObjectURL = vi.fn(() => 'blob:local-pdf');
    URL.revokeObjectURL = vi.fn();
    vi.mocked(readLocalPdf).mockResolvedValue(text);
    vi.mocked(createDocument).mockResolvedValue(saved);
    vi.mocked(deleteDocument).mockResolvedValue();
    vi.mocked(fetchMyDocuments).mockResolvedValue([saved]);
  });

  it('sends nothing until the reader asks, then attaches the saved text', async () => {
    await preview();
    expect(screen.getByText(/본문이 OpenAI로 전송됩니다/)).toBeTruthy();
    expect(readLocalPdf).not.toHaveBeenCalled();
    expect(createDocument).not.toHaveBeenCalled();
    fireEvent.click(button('이 PDF로 질문하기'));
    const title = await screen.findByLabelText('저장할 PDF 제목');
    expect(title).toHaveValue('내 원고');
    expect(screen.getByRole('article', { hidden: true })).toHaveTextContent('본문');
    expect(createDocument).not.toHaveBeenCalled();
    fireEvent.change(title, { target: { value: '공개용 문서 이름' } });
    fireEvent.click(button('저장하고 질문 준비'));
    await screen.findByTitle('내 원고');
    expect(createDocument).toHaveBeenCalledExactlyOnceWith({ ...text, title: '공개용 문서 이름' });
    type('핵심은?');
    expect(onSearch).toHaveBeenCalledWith('핵심은?', { kind: 'document', id: 'doc-1', title: '내 원고' });
  });

  it('offers a guest sign-in instead of an upload', async () => {
    const onSignIn = vi.fn();
    await preview({ guest: true, onSignIn });
    expect(screen.queryByText('이 PDF로 질문하기')).toBeNull();
    fireEvent.click(button('로그인'));
    expect(onSignIn).toHaveBeenCalledOnce();
    expect(createDocument).not.toHaveBeenCalled();
  });

  it('sends nothing when the preview closes while the text is being read', async () => {
    let finish!: (value: typeof text) => void;
    vi.mocked(readLocalPdf).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await preview();
    fireEvent.click(button('이 PDF로 질문하기'));
    await waitFor(() => expect(readLocalPdf).toHaveBeenCalled());
    fireEvent.click(button('PDF 미리보기 닫기'));
    await act(async () => finish(text));
    expect(createDocument).not.toHaveBeenCalled();
  });

  it('deletes the copy when the preview closes while it is being saved', async () => {
    let finish!: (value: typeof saved) => void;
    vi.mocked(createDocument).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await preview();
    fireEvent.click(button('이 PDF로 질문하기'));
    fireEvent.click(await screen.findByText('저장하고 질문 준비'));
    await waitFor(() => expect(createDocument).toHaveBeenCalled());
    fireEvent.click(button('PDF 미리보기 닫기'));
    await act(async () => finish(saved));
    expect(deleteDocument).toHaveBeenCalledWith('doc-1');
    expect(screen.queryByTitle('내 원고')).toBeNull();
  });

  it('says so when the copy of an abandoned PDF could not be deleted', async () => {
    let finish!: (value: typeof saved) => void;
    vi.mocked(createDocument).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    vi.mocked(deleteDocument).mockRejectedValue(new Error('Network Error'));
    await preview();
    fireEvent.click(button('이 PDF로 질문하기'));
    fireEvent.click(await screen.findByText('저장하고 질문 준비'));
    await waitFor(() => expect(createDocument).toHaveBeenCalled());
    fireEvent.click(button('PDF 미리보기 닫기'));
    await act(async () => finish(saved));
    expect(await screen.findByRole('alert')).toHaveTextContent(/본문을 지우지 못했어요/);
  });

  it.each([
    [() => vi.mocked(readLocalPdf).mockRejectedValue(new PdfTextError('암호가 걸린 PDF예요.')), '암호가 걸린 PDF예요.'],
    [() => vi.mocked(createDocument).mockRejectedValue({ response: { data: { detail: 'PDF는 20개까지' } } }), 'PDF는 20개까지'],
    [() => vi.mocked(createDocument).mockRejectedValue(new Error('Network Error')), /잠시 후 다시 시도/],
  ])('says why attaching failed and lets the reader retry (%#)', async (fail, message) => {
    fail();
    await preview();
    fireEvent.click(button('이 PDF로 질문하기'));
    if (message !== '암호가 걸린 PDF예요.') fireEvent.click(await screen.findByText('저장하고 질문 준비'));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(button(/이 PDF로 질문하기|저장하고 질문 준비/)).toBeEnabled();
  });

  it('keeps the PDF attached for follow-ups and searches related papers once', () => {
    render(<HomeComposer {...props} variant="reply" pinnedDocument={pin} />);
    const box = screen.getByRole('textbox');
    type('한계는?');
    expect(onSearch).toHaveBeenLastCalledWith('한계는?', { kind: 'document', id: 'doc-1', title: '내 원고' });
    expect(screen.getByTitle('내 원고')).toBeTruthy();

    fireEvent.change(box, { target: { value: '쓰던 질문' } });
    fireEvent.click(button('관련 논문 찾기'));
    expect(box).toHaveValue('「내 원고」 관련 논문 찾아줘');
    fireEvent.click(button('PDF로 질문'));
    expect(box).toHaveValue('쓰던 질문');

    fireEvent.click(button('관련 논문 찾기'));
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSearch).toHaveBeenLastCalledWith('「내 원고」 관련 논문 찾아줘',
      { kind: 'document', id: 'doc-1', title: '내 원고', search: true });
    expect(screen.queryByRole('group', { name: '이번 질문의 근거' })).toBeNull();
  });

  it.each(['참조 자료 해제', '삭제', 'gone'])('takes the PDF title out of the box when the search is left by %s', async way => {
    const view = render(<HomeComposer {...props} variant="reply" pinnedDocument={pin} />);
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: '쓰던 질문' } });
    fireEvent.click(button('관련 논문 찾기'));
    if (way === 'gone') view.rerender(<HomeComposer {...props} variant="reply" pinnedDocument={pin} goneDocument="doc-1" />);
    else if (way === '삭제') {
      fireEvent.click(button('참조 자료 변경'));
      await waitFor(() => button('내 원고 본문 삭제'));
      fireEvent.click(button('내 원고 본문 삭제'));
      fireEvent.click(button('내 원고 본문 삭제 확인'));
    } else fireEvent.click(button(way));
    await waitFor(() => expect(screen.queryByRole('group', { name: '이번 질문의 근거' })).toBeNull());
    expect(box).toHaveValue('쓰던 질문');
  });

  it.each(['저장 논문', 'PDF', 'offer'])('takes the PDF title out of the box when %s replaces the search', async way => {
    if (way === 'offer') {
      sessionStorage.setItem('jh.composerDraft:home:reader', '「내 원고」 관련 논문 찾아줘');
      sessionStorage.setItem('jh.composerDraft:home:reader:source', JSON.stringify({ kind: 'document', id: 'doc-1', title: '내 원고', search: true }));
      render(<HomeComposer {...props} draftKey="home:reader" initialQuery="제안"
        initialReference={{ kind: 'bookmark', id: 'bk-1', title: '저장 논문' }} />);
      fireEvent.click(button('이 자료 적용'));
      expect(screen.getByRole('textbox')).toHaveValue('');
      return;
    }
    await preview({ pinnedDocument: pin });
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: '쓰던 질문' } });
    fireEvent.click(button('관련 논문 찾기'));
    if (way === 'PDF') {
      fireEvent.click(button('이 PDF로 질문하기'));
      fireEvent.click(await screen.findByText('저장하고 질문 준비'));
    }
    else {
      fireEvent.click(button('참조 자료 변경'));
      fireEvent.click(await screen.findByRole('button', { name: /저장 논문/, hidden: true }));
    }
    await waitFor(() => expect(box).toHaveValue('쓰던 질문'));
  });

  it('keeps the private question across reload without using it in the related search', () => {
    const composer = <HomeComposer {...props} variant="reply" pinnedDocument={pin} draftKey="home:reader" />;
    const view = render(composer);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '편집하던 질문' } });
    fireEvent.click(button('관련 논문 찾기'));
    view.unmount();
    render(composer);
    expect(screen.getByRole('textbox')).toHaveValue('「내 원고」 관련 논문 찾아줘');
    fireEvent.click(button('PDF로 질문'));
    expect(screen.getByRole('textbox')).toHaveValue('편집하던 질문');
  });

  it('keeps a source chosen while a PDF is still being deleted', async () => {
    let finish!: () => void;
    vi.mocked(deleteDocument).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    render(<HomeComposer {...props} variant="reply" pinnedDocument={pin} />);
    fireEvent.click(button('참조 자료 변경'));
    await waitFor(() => button('내 원고 본문 삭제'));
    fireEvent.click(button('내 원고 본문 삭제'));
    fireEvent.click(button('내 원고 본문 삭제 확인'));
    fireEvent.click(button(/저장 자료.*저장 논문/));
    await act(async () => finish());
    expect(screen.getByTitle('저장 논문')).toBeTruthy();
  });

  it('attaches again after the next answer, but not after the reader detached it', () => {
    const view = render(<HomeComposer {...props} variant="reply" pinnedDocument={pin} />);
    fireEvent.click(button('참조 자료 해제'));
    view.rerender(<HomeComposer {...props} variant="reply" pinnedDocument={{ ...pin }} />);
    expect(screen.queryByTitle('내 원고')).toBeNull();
    view.rerender(<HomeComposer {...props} variant="reply" pinnedDocument={{ ...pin, key: 4 }} />);
    expect(screen.getByTitle('내 원고')).toBeTruthy();
  });

  it('deletes a stored PDF on the second press and detaches it', async () => {
    render(<HomeComposer {...props} variant="reply" pinnedDocument={pin} />);
    fireEvent.click(button('참조 자료 변경'));
    await waitFor(() => button('내 원고 본문 삭제'));
    fireEvent.click(button('내 원고 본문 삭제'));
    expect(deleteDocument).not.toHaveBeenCalled();
    fireEvent.click(button('내 원고 본문 삭제 확인'));
    await waitFor(() => expect(screen.queryByTitle('내 원고')).toBeNull());
    expect(deleteDocument).toHaveBeenCalledExactlyOnceWith('doc-1');
  });
});
