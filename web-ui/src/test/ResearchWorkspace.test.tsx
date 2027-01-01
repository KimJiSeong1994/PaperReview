import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ResearchLibrary from '../components/home/ResearchLibrary';
import { exportSources } from '../components/conversation/exportSources';
import { paperOverview } from '../components/conversation/paperOverview';
import SavePaperButton, { SavePaperProvider } from '../components/conversation/SavePaperButton';
import { bulkDeleteBookmarks, bulkMoveBookmarks, getBookmarks, getBookmarkDetail, saveBookmarkFromPaper, setBookmarkConversation } from '../api/bookmarks';
import { fetchMyConversations } from '../api/conversations';
import { fetchMyReviewSessions } from '../api/me';
import { listProjects, saveProject } from '../api/researchProjects';
import type { Paper } from '../types';

const auth = vi.hoisted(() => ({ isAuthenticated: true, setShowLoginModal: vi.fn(), userRole: 'user', logout: vi.fn() }));
vi.mock('../api/researchProjects', () => ({ listProjects: vi.fn(), saveProject: vi.fn(), deleteProject: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../api/bookmarks', () => ({
  bulkDeleteBookmarks: vi.fn(), bulkMoveBookmarks: vi.fn(),
  getBookmarks: vi.fn(), getBookmarkDetail: vi.fn(), saveBookmarkFromPaper: vi.fn(), setBookmarkConversation: vi.fn(),
}));
vi.mock('../api/conversations', () => ({ fetchMyConversations: vi.fn().mockResolvedValue([
  { id: 'thread-42', title: '내 연구 기록', updated_at: '2026-10-15', turn_count: 6 },
]) }));
vi.mock('../api/curriculum', () => ({ fetchCurricula: vi.fn().mockResolvedValue({ curricula: [] }) }));
vi.mock('../api/me', () => ({ fetchMyReviewSessions: vi.fn().mockResolvedValue({ sessions: [
  { session_id: 'rev-a', title: '첫 리뷰', status: 'completed', num_papers: 3, created_at: '2026-10-12' },
  { session_id: 'rev-b', title: '둘째 리뷰', status: 'completed', num_papers: 2, created_at: '2026-10-13' },
] }) }));
const papers: Paper[] = ['Alpha', 'Beta', 'Gamma'].map((title, index) =>
  ({ doc_id: 'r' + index, title, authors: ['Ji Kim'], year: 2026, doi: '10.120/example' + index }));

beforeEach(() => {
  vi.clearAllMocks();
  auth.isAuthenticated = true;
  vi.mocked(getBookmarks).mockResolvedValue({ bookmarks: [{ id: 'bk1', title: 'Alpha', num_papers: 1, session_id: '', created_at: '', topic: '논문' }] });
  vi.mocked(setBookmarkConversation).mockResolvedValue(undefined);
});
describe('research workspace', () => {
  it('opens the saved thread, each named review and the selected bookmark by identity', async () => {
    render(<MemoryRouter initialEntries={['/mypage?library=history']}><ResearchLibrary /></MemoryRouter>);
    const page = within(screen.getByRole('main'));
    expect(await page.findByRole('link', { name: /내 연구 기록/ })).toHaveAttribute('href', '/c/thread-42');
    const tabs = within(page.getByRole('navigation', { name: '연구 자료 분류' }));
    fireEvent.click(tabs.getByRole('link', { name: /딥리뷰/ }));
    expect(page.getByRole('link', { name: /첫 리뷰/ })).toHaveAttribute('href', '/mypage?review=rev-a');
    expect(page.getByRole('link', { name: /둘째 리뷰/ })).toHaveAttribute('href', '/mypage?review=rev-b');
    fireEvent.click(tabs.getByRole('link', { name: /저장한 논문/ }));
    expect(page.getByRole('link', { name: /Alpha/ })).toHaveAttribute('href', '/mypage?bookmark=bk1');
  });

  it('searches across the loaded lists locally and restores the current tab on Escape', async () => {
    vi.mocked(getBookmarks).mockResolvedValue({ bookmarks: [{
      id: 'b/2', title: '멀티홉 평가', num_papers: 2, session_id: '', created_at: '',
      topic: '비교', query: '질의응답', tags: ['GraphRAG'], has_notes: true,
    }] });
    render(<MemoryRouter initialEntries={['/mypage?library=reviews']}><ResearchLibrary /></MemoryRouter>);
    const page = within(screen.getByRole('main'));
    await page.findByRole('link', { name: /첫 리뷰/ });
    const search = page.getByRole('searchbox', { name: '내 연구 검색' });
    fireEvent.change(search, { target: { value: '  graphrag  ' } });
    expect(page.getByRole('link', { name: /멀티홉 평가/ })).toHaveAttribute('href', '/mypage?bookmark=b%2F2');
    expect(page.getByRole('link', { name: /멀티홉 평가/ })).toHaveTextContent('메모');
    fireEvent.change(search, { target: { value: '내 연구' } });
    expect(page.getByRole('link', { name: /내 연구 기록/ })).toHaveAttribute('href', '/c/thread-42');
    fireEvent.change(search, { target: { value: '없는 검색어' } });
    expect(page.getByText('일치하는 연구 기록이 없습니다.')).toBeTruthy();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(page.getByRole('link', { name: /첫 리뷰/ })).toBeTruthy();
    expect(getBookmarks).toHaveBeenCalledOnce();
  });

  it('shows conversations before slow reviews and retries only the unavailable list', async () => {
    let fail!: () => void;
    vi.mocked(fetchMyReviewSessions).mockImplementationOnce(() => new Promise((_, reject) => {
      fail = () => reject(new Error('unavailable'));
    }));
    render(<MemoryRouter initialEntries={['/mypage?library=history']}><ResearchLibrary /></MemoryRouter>);
    const page = within(screen.getByRole('main'));
    expect(await page.findByRole('link', { name: /대화 이어가기/ })).toHaveAttribute('href', '/c/thread-42');
    fail();
    fireEvent.click(page.getByRole('link', { name: /딥리뷰/ }));
    expect(await page.findByRole('alert')).toHaveTextContent('딥리뷰');
    fireEvent.click(page.getByRole('button', { name: '다시 시도' }));
    expect(await page.findByRole('link', { name: /둘째 리뷰/ })).toBeTruthy();
    expect(fetchMyReviewSessions).toHaveBeenCalledTimes(2);
    expect(fetchMyConversations).toHaveBeenCalledOnce();
    expect(getBookmarks).toHaveBeenCalledOnce();
  });

  it('shows incomplete search coverage and keeps available results when a source fails', async () => {
    vi.mocked(fetchMyReviewSessions).mockRejectedValueOnce(new Error('unavailable'));
    render(<MemoryRouter initialEntries={['/mypage?library=history']}><ResearchLibrary /></MemoryRouter>);
    const page = within(screen.getByRole('main'));
    await page.findByRole('link', { name: /대화 이어가기/ });
    fireEvent.change(page.getByRole('searchbox'), { target: { value: 'Alpha' } });
    expect(await page.findByRole('link', { name: /Alpha/ })).toBeTruthy();
    expect(page.getByText(/딥리뷰 목록은 아직/)).toBeTruthy();
    expect(page.getByRole('alert')).toHaveTextContent('딥리뷰');
    expect(page.queryByText('일치하는 연구 기록이 없습니다.')).toBeNull();
  });

  it('keeps the selected thread and shows only its saved items and reviews in both directions', async () => {
    vi.mocked(fetchMyConversations).mockResolvedValueOnce([{
      id: 'c 1', title: '기준 질문', last_question: '재현할 수 있나?', updated_at: '', turn_count: 8, last_intent: null,
      review_links: [{ session_id: 'rev-a', bookmark_id: 'bk1' }],
    }]);
    function Destination() {
      const location = useLocation();
      return <output data-testid="destination">{JSON.stringify([location.pathname, location.state])}</output>;
    }
    render(<MemoryRouter initialEntries={['/mypage?library=history']}><ResearchLibrary /><Destination /></MemoryRouter>);
    const main = within(screen.getByRole('main'));
    fireEvent.click(await main.findByRole('button', { name: /저장 자료 1건/ }));
    expect(main.getByRole('link', { name: /Alpha/ })).toBeInTheDocument();
    expect(main.getByRole('link', { name: /딥리뷰 1/ })).toBeInTheDocument();
    fireEvent.click(main.getByRole('button', { name: /딥리뷰 보기/ }));
    expect(main.queryByRole('link', { name: /둘째 리뷰/ })).toBeNull();
    expect(main.getByRole('link', { name: /첫 리뷰/ })).toHaveAttribute('href', '/mypage?review=rev-a');
    fireEvent.click(main.getByRole('button', { name: /연결 자료 보기/ }));
    expect(main.getByRole('link', { name: /Alpha/ })).toBeInTheDocument();
    fireEvent.click(main.getByRole('link', { name: /딥리뷰 1/ }));
    fireEvent.click(main.getByRole('button', { name: /이어서 묻기/ }));
    const [path, state] = JSON.parse(screen.getByTestId('destination').textContent!);
    expect(path).toBe('/c/c%201');
    expect(state).toMatchObject({ openReview: 'rev-a', libraryDraft: expect.stringContaining('첫 리뷰') });
    expect(state.run).toBeUndefined();
  });

  it('moves and deletes the chosen saved items, and never ones a filter has hidden', async () => {
    const item = (id: string, topic: string) => ({ id, title: id.toUpperCase(), num_papers: 1, session_id: '', created_at: '', topic });
    vi.mocked(getBookmarks).mockResolvedValue({ bookmarks: [item('one', 'RAG'), item('two', 'RAG'), item('three', '비전')] });
    render(<MemoryRouter initialEntries={['/mypage?library=saved']}><ResearchLibrary /></MemoryRouter>);
    const main = within(screen.getByRole('main'));
    await main.findByRole('link', { name: /ONE/ });
    expect(main.queryByRole('checkbox')).toBeNull();
    fireEvent.click(main.getByRole('button', { name: '선택' }));
    fireEvent.click(main.getByRole('button', { name: '모두 선택' }));
    fireEvent.change(main.getByRole('combobox', { name: '주제 선택' }), { target: { value: 'RAG' } });
    expect(main.getByText('2건 선택')).toBeInTheDocument();
    fireEvent.click(main.getByRole('checkbox', { name: '선택 · TWO' }));

    vi.mocked(bulkMoveBookmarks).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ updated_count: 1 });
    fireEvent.click(main.getByRole('button', { name: '주제 이동·삭제' }));
    fireEvent.click(screen.getByRole('button', { name: '비전' }));
    fireEvent.click(screen.getByRole('button', { name: '옮기기' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('옮기지 못했어요');
    fireEvent.click(screen.getByRole('button', { name: '옮기기' }));
    await waitFor(() => expect(main.queryByRole('link', { name: /ONE/ })).toBeNull());
    expect(bulkMoveBookmarks).toHaveBeenLastCalledWith(['one'], '비전');
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(main.getByRole('button', { name: '선택' })).toHaveFocus());

    vi.mocked(bulkDeleteBookmarks).mockResolvedValueOnce({ deleted_count: 1 });
    fireEvent.click(main.getByRole('button', { name: '선택' }));
    fireEvent.click(main.getByRole('checkbox', { name: '선택 · TWO' }));
    fireEvent.click(main.getByRole('button', { name: '주제 이동·삭제' }));
    fireEvent.click(screen.getByRole('button', { name: '자료 삭제' }));
    expect(bulkDeleteBookmarks).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '영구 삭제' }));
    await waitFor(() => expect(bulkDeleteBookmarks).toHaveBeenCalledWith(['two']));
    expect(await main.findByText('자료 1건을 삭제했습니다.')).toBeInTheDocument();
  });

  it('counts what the server moved, reloads when some were gone, and searches by a tag', async () => {
    const item = (id: string) => ({ id, title: id.toUpperCase(), num_papers: 1, session_id: '', created_at: '', topic: 'RAG', tags: [id + '태그'] });
    vi.mocked(getBookmarks).mockResolvedValueOnce({ bookmarks: [item('one'), item('two')] }).mockResolvedValue({ bookmarks: [item('one')] });
    vi.mocked(bulkMoveBookmarks).mockResolvedValueOnce({ updated_count: 1 });
    render(<MemoryRouter initialEntries={['/mypage?library=saved']}><ResearchLibrary /></MemoryRouter>);
    const main = within(screen.getByRole('main'));
    fireEvent.click(await main.findByRole('button', { name: '#one태그 태그로 찾기' }));
    expect(main.getByRole('searchbox')).toHaveValue('#one태그');
    expect(main.queryByRole('link', { name: /TWO/ })).toBeNull();
    fireEvent.change(main.getByRole('searchbox'), { target: { value: '' } });
    fireEvent.click(main.getByRole('button', { name: '선택' }));
    fireEvent.click(main.getByRole('button', { name: '모두 선택' }));
    fireEvent.click(main.getByRole('button', { name: '주제 이동·삭제' }));
    fireEvent.change(screen.getByLabelText('옮길 주제'), { target: { value: '비전' } });
    fireEvent.click(screen.getByRole('button', { name: '옮기기' }));
    expect(await main.findByText("자료 1건을 '비전'(으)로 옮겼습니다.")).toBeInTheDocument();
    await waitFor(() => expect(main.queryByRole('link', { name: /TWO/ })).toBeNull());

    vi.mocked(getBookmarks).mockResolvedValue({ bookmarks: [] });
    vi.mocked(bulkDeleteBookmarks).mockRejectedValueOnce({ response: { status: 404 } });
    fireEvent.click(main.getByRole('button', { name: '선택' }));
    fireEvent.click(main.getByRole('checkbox', { name: '선택 · ONE' }));
    fireEvent.click(main.getByRole('button', { name: '주제 이동·삭제' }));
    fireEvent.click(screen.getByRole('button', { name: '자료 삭제' }));
    fireEvent.click(screen.getByRole('button', { name: '영구 삭제' }));
    expect(await main.findByText(/이미 삭제된 자료입니다/)).toBeInTheDocument();
    await waitFor(() => expect(main.queryByRole('link', { name: /ONE/ })).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('changes tabs without clearing the search and only updates manual links after a successful save', async () => {
    render(<MemoryRouter initialEntries={['/mypage?library=saved']}><ResearchLibrary /></MemoryRouter>);
    const main = within(screen.getByRole('main'));
    await main.findByRole('link', { name: /Alpha/ });
    const input = main.getByRole('searchbox');
    fireEvent.change(input, { target: { value: 'Alpha' } });
    fireEvent.click(main.getByRole('link', { name: /딥리뷰 0/ }));
    expect(input).toHaveValue('Alpha');
    fireEvent.click(within(main.getByRole('navigation')).getByRole('link', { name: /저장한 논문 1/ }));
    fireEvent.click(main.getByRole('button', { name: '대화에 연결하기' }));
    vi.mocked(setBookmarkConversation).mockRejectedValueOnce(new Error('offline'));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: /내 연구 기록/ }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('연결을 변경하지 못했습니다');
    fireEvent.click(dialog.getByRole('button', { name: /내 연구 기록/ }));
    await main.findByRole('button', { name: '연결 변경' });
    expect(setBookmarkConversation).toHaveBeenCalledWith('bk1', 'thread-42');
    fireEvent.click(main.getByRole('button', { name: '연결 변경' }));
    fireEvent.click(screen.getByRole('button', { name: '직접 연결 해제' }));
    await waitFor(() => expect(main.queryByRole('link', { name: /Alpha/ })).toBeNull());
    expect(setBookmarkConversation).toHaveBeenLastCalledWith('bk1', null);
    fireEvent.click(main.getByRole('button', { name: '전체 연구' }));
    expect(input).toHaveValue('Alpha');
    expect(main.getByRole('link', { name: /Alpha/ })).toBeInTheDocument();
  });

  it('finds saved papers by bibliography, preserves source identity and opens notes without exposing the search', async () => {
    vi.mocked(getBookmarks).mockResolvedValue({ bookmarks: [
      { id: 'b/1', title: '내가 정한 이름', num_papers: 1, created_at: '2026-11-03', has_notes: true, has_memo: true,
        highlight_count: 3, topic: '검색', tags: ['그래프'], paper_summary: {
          title: 'Original title', authors: ['Darren Edge', 'Ha Trinh'], year: 2024, venue: 'arXiv',
          pdf_url: 'https://arxiv.org/pdf/2404.16130', doi: '10.1000/original',
        } },
    ] });
    function Probe() {
      const location = useLocation();
      return <output data-testid="saved-location">{JSON.stringify([location.search, location.state])}</output>;
    }
    render(<MemoryRouter initialEntries={['/mypage?library=saved']}><ResearchLibrary /><Probe /></MemoryRouter>);
    const main = within(screen.getByRole('main'));
    await main.findByRole('link', { name: /내가 정한 이름/ });
    for (const term of ['edge', '2024', 'arXiv', '10.1000/original', 'Original title', '그래프']) {
      fireEvent.change(main.getByRole('searchbox'), { target: { value: term } });
      expect(main.getByRole('link', { name: /내가 정한 이름/ })).toHaveTextContent('하이라이트 3개');
    }
    const pdf = main.getByRole('link', { name: /PDF 보기/ });
    const url = new URL(pdf.getAttribute('href')!, 'https://example.org');
    expect(url.pathname).toBe('/paper-viewer');
    expect(url.searchParams.get('source')).toBe('bookmark');
    expect(url.searchParams.get('title')).toBe('Original title');
    expect(pdf).toHaveAttribute('target', '_blank');
    expect(getBookmarkDetail).not.toHaveBeenCalled();
    fireEvent.click(main.getByRole('link', { name: /메모 열기/ }));
    const destination = screen.getByTestId('saved-location').textContent!;
    expect(JSON.parse(destination)).toMatchObject(['?bookmark=b%2F1', { fromLibrary: 'saved', openNotes: true }]);
    expect(destination).not.toContain('그래프');
  });

  it('combines topic, notes and linked review filters with sorting and reset', async () => {
    vi.mocked(getBookmarks).mockResolvedValue({ bookmarks: [
      { id: 'a', title: 'Alpha', num_papers: 1, topic: '그래프', created_at: '2026-03-01',
        paper_summary: { title: 'Alpha', url: 'javascript:void(0)', pdf_url: 'file:///untitled', authors: [] } },
      { id: 'b', title: 'Bravo', num_papers: 4, topic: '그래프', created_at: '2026-03-09', session_id: 'rev-a' },
      { id: 'c', title: 'Charlie', num_papers: 1, topic: '검색', created_at: '2026-03-12', has_notes: true },
    ] });
    render(<MemoryRouter initialEntries={['/mypage?library=saved']}><ResearchLibrary /></MemoryRouter>);
    const main = within(screen.getByRole('main'));
    await main.findByRole('link', { name: /Charlie/ });
    const order = () => main.getAllByRole('link', { name: /Alpha|Bravo|Charlie/ }).map(a => a.getAttribute('href'));
    expect(order()[0]).toBe('/mypage?bookmark=c');
    expect(main.queryByRole('link', { name: /PDF 보기|출처 열기/ })).toBeNull();
    fireEvent.change(main.getByLabelText('저장 자료 정렬'), { target: { value: 'title' } });
    expect(order()[0]).toBe('/mypage?bookmark=a');
    fireEvent.click(main.getByRole('button', { name: /메모·표시/ }));
    expect(order()).toEqual(['/mypage?bookmark=c']);
    fireEvent.change(main.getByLabelText('주제 선택'), { target: { value: '그래프' } });
    expect(main.getByText('선택한 조건에 맞는 자료가 없습니다.')).toBeInTheDocument();
    fireEvent.click(main.getByRole('button', { name: '조건 초기화' }));
    expect(order()).toHaveLength(3);
    fireEvent.click(main.getByRole('button', { name: /딥리뷰 연결/ }));
    expect(order()).toEqual(['/mypage?bookmark=b']);
    expect(getBookmarkDetail).not.toHaveBeenCalled();
  });

  it('opens a collection only on request and recovers from a failed request', async () => {
    vi.mocked(getBookmarks).mockResolvedValue({ bookmarks: [
      { id: 'bundle', title: '비교 리포트', num_papers: 2, topic: '비교', created_at: '' },
    ] });
    vi.mocked(getBookmarkDetail).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
      papers: [{ title: 'First paper', doi: '10.1234/first' }, { title: 'Second paper', url: 'javascript:bad' }],
    });
    render(<MemoryRouter initialEntries={['/mypage?library=saved']}><ResearchLibrary /></MemoryRouter>);
    const main = within(screen.getByRole('main'));
    const expand = await main.findByRole('button', { name: /논문 2편 펼치기/ });
    expect(getBookmarkDetail).not.toHaveBeenCalled();
    fireEvent.click(expand);
    fireEvent.click(await main.findByRole('button', { name: '다시 시도' }));
    expect(await main.findByText('First paper')).toBeInTheDocument();
    expect(main.getByText('Second paper')).toBeInTheDocument();
    expect(main.getByRole('link', { name: /출처 열기/ })).toHaveAttribute('href', 'https://doi.org/10.1234/first');
    expect(getBookmarkDetail).toHaveBeenCalledTimes(2);
    fireEvent.click(main.getByRole('button', { name: /논문 2편 접기/ }));
    expect(main.queryByText('First paper')).toBeNull();
  });

  it('shows the direct saved–review edge without a thread and excludes unrelated reviews', async () => {
    vi.mocked(listProjects).mockResolvedValue([{
      id: 'p', name: '독립 연구', goal: '', questions: '', conflicts: '', findings: '',
      revision: 1, updated_at: '', entries: [{ kind: 'saved', id: 'bk1' }],
    }]);
    vi.mocked(getBookmarks).mockResolvedValue({ bookmarks: [
      { id: 'bk1', title: '리뷰 자료', topic: '연구', session_id: 'rev-a', num_papers: 1, created_at: '' },
    ] });
    render(<MemoryRouter initialEntries={[{ pathname: '/mypage', search: '?library=reviews',
      state: { projectId: 'p' } }]}><ResearchLibrary /></MemoryRouter>);
    const page = within(screen.getByRole('main'));
    const summary = await page.findByText(/자료와 리뷰 1쌍/);
    fireEvent.click(summary);
    const diagram = within(summary.closest('details')!);
    expect(diagram.getByRole('link', { name: /첫 리뷰/ })).toHaveAttribute('href', '/mypage?review=rev-a');
    expect(diagram.getByRole('link', { name: /리뷰 자료/ })).toHaveAttribute('href', '/mypage?bookmark=bk1');
    expect(page.queryByText('둘째 리뷰')).toBeNull();
    expect(page.getByRole('button', { name: /연결 자료 보기/ })).toBeTruthy();
  });

  it('recovers older owned links without refetching the first page or requesting full conversations', async () => {
    const page = Array.from({ length: 100 }, (_, i) => ({
      id: 'thread-' + i, title: '연구 ' + i, updated_at: '2026-10-01', turn_count: 4, last_intent: null,
    }));
    vi.mocked(fetchMyConversations).mockResolvedValueOnce(page)
      .mockResolvedValueOnce(page.map(item => ({ ...item, id: 'older-' + item.id })));
    vi.mocked(getBookmarks).mockResolvedValueOnce({ bookmarks: [{
      id: 'b-101', title: '오래된 자료', source_conversation_ids: ['older-thread-0'], num_papers: 1,
    }] });
    render(<MemoryRouter initialEntries={['/mypage?library=saved']}><ResearchLibrary /></MemoryRouter>);
    const main = within(screen.getByRole('main'));
    fireEvent.click(await main.findByRole('button', { name: /연결 대화 1건/ }));
    expect(await main.findByRole('link', { name: /연구 0/ })).toHaveAttribute('href', '/c/older-thread-0');
    expect(vi.mocked(fetchMyConversations).mock.calls.map(args => args[3])).toEqual([0, 100]);
    expect(getBookmarks).toHaveBeenCalledOnce();
    expect(fetchMyReviewSessions).toHaveBeenCalledOnce();
  });

  it('keeps recent data on link lookup failure and retries only the missing page', async () => {
    const page = Array.from({ length: 100 }, (_, i) => ({
      id: 'thread-' + i, title: '연구 ' + i, updated_at: '2026-10-01', turn_count: 4, last_intent: null,
    }));
    vi.mocked(fetchMyConversations).mockResolvedValueOnce(page).mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce([{ ...page[0], id: 'older-thread' }]);
    vi.mocked(getBookmarks).mockResolvedValueOnce({ bookmarks: [{
      id: 'b-101', title: '이전 기록', manual_conversation_id: 'older-thread', num_papers: 1,
    }] });
    render(<MemoryRouter initialEntries={['/mypage?library=saved']}><ResearchLibrary /></MemoryRouter>);
    const main = within(screen.getByRole('main'));
    fireEvent.click(await main.findByRole('button', { name: '연결 대화 다시 확인' }));
    expect(await main.findByRole('button', { name: /연결 대화 1건/ })).toBeVisible();
    expect(vi.mocked(fetchMyConversations).mock.calls.map(args => args[3])).toEqual([0, 100, 100]);
    expect(getBookmarks).toHaveBeenCalledOnce();
  });

  it('never invents a conversation for a deleted or archived source', async () => {
    vi.mocked(getBookmarks).mockResolvedValueOnce({ bookmarks: [{
      id: 'b-lost', title: '연결 확인 필요', manual_conversation_id: 'gone', num_papers: 1,
    }] });
    render(<MemoryRouter initialEntries={['/mypage?library=saved']}><ResearchLibrary /></MemoryRouter>);
    const main = within(screen.getByRole('main'));
    expect(await main.findByText(/이전 연결 대화를 찾을 수 없어요/)).toBeVisible();
    expect(main.queryByRole('button', { name: /연결 대화 1건/ })).toBeNull();
    expect(main.getByRole('button', { name: /새 질문 작성/ })).toBeVisible();
    expect(fetchMyConversations).toHaveBeenCalledOnce();
  });

  it('previews only selected project notes and preserves one owned source while composing a bounded question', async () => {
    vi.mocked(listProjects).mockResolvedValue([{
      id: 'pr-1', name: '데이터 비교', goal: '연구의 목표', questions: '비용 차이는?',
      conflicts: '서로 다른 실험 환경', findings: '관찰'.repeat(1100), revision: 1, updated_at: '',
      entries: [{ kind: 'saved', id: 'bk1' }, { kind: 'reviews', id: 'rev-a' }, { kind: 'reviews', id: 'unavailable' }],
    }]);
    function Probe() {
      const location = useLocation();
      return <output data-testid="project-draft">{JSON.stringify([location.pathname, location.state])}</output>;
    }
    render(<MemoryRouter initialEntries={[{ pathname: '/mypage', search: '?library=saved', state: { projectId: 'pr-1' } }]}>
      <ResearchLibrary /><Probe />
    </MemoryRouter>);
    const project = within(await screen.findByRole('region', { name: '현재 프로젝트' }));
    fireEvent.click(project.getByRole('button', { name: '질문 준비' }));
    const editor = within(screen.getByRole('dialog', { name: '프로젝트 질문 준비' }));
    const preview = editor.getByLabelText('질문 미리보기') as HTMLTextAreaElement;
    expect(preview.value).toContain('비용 차이는?');
    expect(preview.value).not.toContain('관찰');
    const open = editor.getByRole('button', { name: '질문창에서 이어 쓰기' });
    expect(open).toBeEnabled();
    fireEvent.click(editor.getByRole('checkbox', { name: /주요 발견/ }));
    expect(preview.value).toContain('관찰'.repeat(1100));
    expect(editor.getByText(/자를 줄여 주세요/)).toBeVisible();
    expect(open).toBeDisabled();
    fireEvent.change(editor.getByLabelText('주요 발견 내용'), { target: { value: '압축한 관찰' } });
    expect(preview.value).toContain('압축한 관찰');
    expect(preview.value).not.toContain('서로 다른 실험 환경');
    const select = editor.getByRole('combobox', { name: '답변 근거' });
    expect(editor.queryByRole('option', { name: /둘째 리뷰|unavailable/ })).toBeNull();
    const option = editor.getByRole('option', { name: /첫 리뷰/ }) as HTMLOptionElement;
    fireEvent.change(select, { target: { value: option.value } });
    const expected = preview.value;
    fireEvent.click(open);
    expect(JSON.parse(screen.getByTestId('project-draft').textContent!)).toEqual(['/', {
      projectId: 'pr-1', researchDraft: expected, researchRef: { kind: 'review', id: 'rev-a', title: '첫 리뷰' },
    }]);
    expect(saveProject).not.toHaveBeenCalled();
  });

  it('offers a project summary export with private text excluded by default', async () => {
    vi.mocked(listProjects).mockResolvedValue([{
      id: 'pr-2', name: '보고서', goal: '비공개 목표', questions: '다음 실험', conflicts: '', findings: '',
      revision: 1, updated_at: '', entries: [{ kind: 'saved', id: 'bk1' }],
    }]);
    render(<MemoryRouter initialEntries={[{ pathname: '/mypage', search: '?library=saved', state: { projectId: 'pr-2' } }]}>
      <ResearchLibrary />
    </MemoryRouter>);
    const trigger = await screen.findByRole('button', { name: '결과 내보내기' });
    fireEvent.click(trigger);
    const dialog = within(screen.getByRole('dialog', { name: '프로젝트 결과 내보내기' }));
    const preview = dialog.getByLabelText('내보낼 Markdown') as HTMLTextAreaElement;
    expect(preview.value).toContain('Alpha');
    expect(preview.value).not.toMatch(/비공개 목표|다음 실험|pr-2|bk1|내 연구 기록/);
    fireEvent.click(dialog.getByRole('checkbox', { name: /프로젝트 메모 포함/ }));
    expect(preview.value).toContain('비공개 목표');
    expect(preview.value).toContain('다음 실험');
    expect(getBookmarkDetail).not.toHaveBeenCalled();
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    expect(screen.getByRole('checkbox', { name: /프로젝트 메모 포함/ })).not.toBeChecked();
  });

  it('keeps edits in this tab and blocks overwriting another project revision after reopening', async () => {
    const original = { id: 'proj-x', name: '테스트 연구', goal: '최신 목표', findings: '', conflicts: '',
      questions: '', entries: [], revision: 5, updated_at: '' };
    vi.mocked(listProjects).mockResolvedValue([original]);
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'username' ? 'reader-a' : null });
    const key = 'jh.projectDraft:' + JSON.stringify(['reader-a', original.id]);
    sessionStorage.setItem(key, JSON.stringify({ revision: 4, body: {
      name: original.name, goal: '기존 초안', findings: '', conflicts: '', questions: '', entries: [],
    } }));
    try {
      render(<MemoryRouter initialEntries={['/mypage?library=history']}><ResearchLibrary /></MemoryRouter>);
      const open = async () => {
        fireEvent.click(screen.getByRole('button', { name: '프로젝트' }));
        fireEvent.click(await screen.findByRole('button', { name: '테스트 연구 편집' }));
      };
      await open();
      expect(screen.getByLabelText('연구 목표')).toHaveValue('기존 초안');
      fireEvent.change(screen.getByLabelText('연구 목표'), { target: { value: '갱신한 초안' } });
      fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
      fireEvent.click(screen.getByRole('button', { name: '이 탭에 초안 남기기' }));
      await open();
      expect(screen.getByLabelText('연구 목표')).toHaveValue('갱신한 초안');
      expect(screen.getByRole('button', { name: '프로젝트 저장' })).toBeDisabled();
      expect(screen.getByRole('button', { name: '사본으로 저장' })).toBeEnabled();
      expect(saveProject).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: '취소' }));
      fireEvent.click(screen.getByRole('button', { name: '변경 버리기' }));
      expect(sessionStorage.getItem(key)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      sessionStorage.removeItem(key);
    }
  });

  it('keeps project membership explicit, including only links of collected conversations', async () => {
    vi.mocked(listProjects).mockResolvedValue([]);
    vi.mocked(saveProject).mockImplementation(async body => ({ ...body, id: 'project-1', revision: 1, updated_at: '' }));
    vi.mocked(getBookmarks).mockResolvedValue({ bookmarks: [
      { id: 'picked', title: '직접 연결', source_conversation_ids: ['thread-42'], tags: [], num_papers: 1 },
      { id: 'other', title: '연결되지 않은 항목', tags: [], num_papers: 1 },
    ] });
    render(<MemoryRouter initialEntries={['/mypage?library=history']}><ResearchLibrary /></MemoryRouter>);
    const main = within(screen.getByRole('main'));
    fireEvent.click(main.getByRole('button', { name: '프로젝트' }));
    fireEvent.click(await screen.findByRole('button', { name: '+ 새 프로젝트' }));
    fireEvent.change(screen.getByLabelText('프로젝트 이름'), { target: { value: '검증할 목표' } });
    fireEvent.click(await screen.findByRole('checkbox', { name: '내 연구 기록' }));
    fireEvent.click(screen.getByRole('button', { name: '프로젝트 저장' }));
    const project = await screen.findByRole('region', { name: '현재 프로젝트' });
    expect(project).toHaveTextContent('검증할 목표');
    expect(vi.mocked(saveProject).mock.calls[0][0].entries).toEqual([{ kind: 'history', id: 'thread-42' }]);
    fireEvent.click(main.getByRole('link', { name: /저장한 논문 1/ }));
    expect(await main.findByRole('link', { name: '직접 연결' })).toBeInTheDocument();
    expect(main.queryByRole('link', { name: /연결되지 않은 항목/ })).toBeNull();
    fireEvent.click(within(project).getByRole('button', { name: /전체 연구/ }));
    fireEvent.click(main.getByRole('link', { name: /저장한 논문 2/ }));
    expect(main.getByRole('link', { name: /연결되지 않은 항목/ })).toBeInTheDocument();
  });

  it('searches a collection by nested author without fetching every report', async () => {
    vi.mocked(getBookmarks).mockResolvedValue({ bookmarks: [{
      id: 'b4', title: '연구 묶음', num_papers: 4, topic: '주제', tags: [],
      collection_index: [{ rank: 4, authors: ['CalderUnique'], doi: '10.7/item4' }],
      curriculum_origin: { course: 'course-a', module: 'week-3', paper: 'p1' },
    }] });
    render(<MemoryRouter initialEntries={['/mypage?library=saved']}><ResearchLibrary /></MemoryRouter>);
    const main = within(screen.getByRole('main'));
    await main.findByText('연구 묶음');
    fireEvent.change(main.getByRole('searchbox'), { target: { value: 'CalderUnique' } });
    expect(main.getByText(/4번 · CalderUnique/)).toBeTruthy();
    expect(main.getByRole('link', { name: /학습 위치로/ })).toHaveAttribute('href', '/curriculum?course=course-a&module=week-3&paper=p1');
    expect(getBookmarkDetail).not.toHaveBeenCalled();
  });

  it('loads older reviews when requested and keeps their original session ids', async () => {
    const recent = { session_id: 'rev-a', title: '첫 리뷰', status: 'completed', num_papers: 1, created_at: '', progress: null };
    vi.mocked(fetchMyReviewSessions).mockResolvedValueOnce({ sessions: [recent], total: 2 })
      .mockResolvedValueOnce({ sessions: [recent], total: 2 })
      .mockResolvedValueOnce({ sessions: [{ ...recent, session_id: 'old', title: '이전 결과' }], total: 2 });
    render(<MemoryRouter initialEntries={['/mypage?library=reviews']}><ResearchLibrary /></MemoryRouter>);
    const main = within(screen.getByRole('main'));
    fireEvent.click(await main.findByRole('button', { name: '이전 기록까지 불러오기' }));
    expect(await main.findByRole('link', { name: /이전 결과/ })).toHaveAttribute('href', '/mypage?review=old');
    expect(fetchMyReviewSessions).toHaveBeenLastCalledWith(20, expect.any(AbortSignal), 1);
  });

  it('reuses an existing matched paper and prevents double submission', async () => {
    vi.mocked(getBookmarkDetail).mockResolvedValue({ papers: [papers[0]] });
    vi.mocked(saveBookmarkFromPaper).mockResolvedValue({ id: 'bk2' });
    render(<MemoryRouter><SavePaperProvider onLogin={vi.fn()}>
      <SavePaperButton paper={papers[0]} /><SavePaperButton paper={papers[1]} />
    </SavePaperProvider></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /논문 저장 · Alpha/ }));
    expect(await screen.findByRole('link', { name: /저장한 논문 열기 · Alpha/ })).toHaveAttribute('href', '/mypage?bookmark=bk1');
    expect(saveBookmarkFromPaper).not.toHaveBeenCalled();
    expect(setBookmarkConversation).not.toHaveBeenCalled();
    const save = screen.getByRole('button', { name: /논문 저장 · Beta/ });
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(saveBookmarkFromPaper).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('link', { name: /저장한 논문 열기 · Beta/ })).toHaveAttribute('href', '/mypage?bookmark=bk2');
  });

  it('gates guest saves before requesting private data', () => {
    auth.isAuthenticated = false;
    const close = vi.fn();
    render(<MemoryRouter><SavePaperProvider onLogin={close}><SavePaperButton paper={papers[0]} /></SavePaperProvider></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /로그인 후 논문 저장/ }));
    expect(close).toHaveBeenCalledOnce();
    expect(auth.setShowLoginModal).toHaveBeenCalledWith(true);
    expect(getBookmarks).not.toHaveBeenCalled();
    expect(saveBookmarkFromPaper).not.toHaveBeenCalled();
  });

  it('links both a reused and a new paper save to the live conversation', async () => {
    vi.mocked(getBookmarkDetail).mockResolvedValue({ papers: [papers[0]] });
    vi.mocked(saveBookmarkFromPaper).mockResolvedValue({ id: 'bk-new' });
    render(<MemoryRouter><SavePaperProvider conversationId="conv-7" onLogin={vi.fn()}>
      <SavePaperButton paper={papers[0]} /><SavePaperButton paper={papers[1]} />
    </SavePaperProvider></MemoryRouter>);

    fireEvent.click(screen.getByRole('button', { name: /논문 저장 · Alpha/ }));
    await screen.findByRole('link', { name: /저장한 논문 열기 · Alpha/ });
    expect(setBookmarkConversation).toHaveBeenCalledWith('bk1', 'conv-7', 'save');

    fireEvent.click(screen.getByRole('button', { name: /논문 저장 · Beta/ }));
    await screen.findByRole('link', { name: /저장한 논문 열기 · Beta/ });
    expect(saveBookmarkFromPaper).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Beta', conversation_id: 'conv-7',
    }));
  });

  it('does not present a reused paper as saved when linking it fails', async () => {
    vi.mocked(getBookmarkDetail).mockResolvedValue({ papers: [papers[0]] });
    vi.mocked(setBookmarkConversation).mockRejectedValueOnce(new Error('link failed'));
    render(<MemoryRouter><SavePaperProvider conversationId="conv-7" onLogin={vi.fn()}>
      <SavePaperButton paper={papers[0]} />
    </SavePaperProvider></MemoryRouter>);

    fireEvent.click(screen.getByRole('button', { name: /논문 저장 · Alpha/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('재시도');
    expect(screen.queryByRole('link', { name: /저장한 논문 열기/ })).toBeNull();
  });

  it('exports cited metadata in citation order without drafts, uncited results or active markup', () => {
    const listed = [...papers, { doc_id: 'd4', title: '<em>Data</em>', authors: [], url: 'data:text/plain,omit' }];
    const file = exportSources({ papers: listed, cited: [4, 2], partial: true });
    const doc = new DOMParser().parseFromString(file, 'text/html');
    expect([...doc.querySelectorAll('strong')].map(el => el.textContent)).toEqual(['4번 · <em>Data</em>', '2번 · Beta']);
    expect(doc.querySelectorAll('em,script,iframe')).toHaveLength(0);
    expect(doc.querySelectorAll('a')).toHaveLength(1);
    expect(doc.body.textContent).not.toContain('Alpha');
    expect(doc.body.textContent).toContain('일부 결과');
  });

  it('preserves full descriptions and only extracts rows for the original ranked titles', () => {
    const text = papers.map((p,i) => `**${p.title} [${i+1}]**\n첫 문장입니다. 원래의 추가 설명입니다.`).join('\n\n');
    const result = paperOverview(text, papers);
    expect(result?.rows.map(row => row.rank)).toEqual([1,2,3]);
    expect(result?.rows[0].excerpt).toBe('첫 문장입니다.');
    expect(result?.original).toBe(text);
    expect(paperOverview(text.replace('Beta', 'Other'), papers)).toBeNull();
    expect(paperOverview(text, papers.slice(1))).toBeNull();
  });
});
