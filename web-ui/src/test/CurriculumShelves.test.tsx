import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCurriculumShareLink, deleteCurriculum, fetchCurricula, fetchCurriculumDetail, fetchCurriculumProgress, generateCurriculumStream, revokeCurriculumShareLink, updateCurriculum } from '../api/client';
import CurriculumPage from '../components/CurriculumPage';

vi.mock('../components/home/HomeSidebar', () => ({ default: () => null }));
vi.mock('../api/bookmarks', () => ({ getBookmarks: vi.fn(async () => ({ bookmarks: [] })) }));
vi.mock('../api/client', () => ({
  fetchCurricula: vi.fn(), fetchCurriculumDetail: vi.fn(async (id: string) => ({ id, name: id, prerequisites: [], modules: [] })),
  fetchCurriculumProgress: vi.fn(async () => ({ read_papers: [] })), generateCurriculumStream: vi.fn(), updateCurriculum: vi.fn(),
  deleteCurriculum: vi.fn(async () => ({})), createCurriculumShareLink: vi.fn(), revokeCurriculumShareLink: vi.fn(async () => ({})),
  updateCurriculumProgress: vi.fn(async () => ({})),
}));

const course = (id: string, extra = {}) => ({
  id, name: id, difficulty: 'advanced', description: '', university: '', instructor: '', prerequisites: [], total_modules: 2, total_papers: 3, read_count: 0, ...extra,
});
const preset = (id: string, extra = {}) => course(id, { is_preset: true, ...extra });
/** What the server sends for a moment on this reader's clock, in whatever zone the test runs. */
const stamp = (year: number, month: number, day: number, hour = 12) => new Date(year, month - 1, day, hour).toISOString().replace('Z', '+00:00');
let list: ReturnType<typeof course>[] = [];
const Probe = () => { const { pathname, search } = useLocation(); return <output data-testid="probe">{pathname + search}</output>; };
async function open(courses: typeof list, path = '/curriculum') {
  list = courses;
  render(<MemoryRouter initialEntries={[path]}><CurriculumPage /><Probe /></MemoryRouter>);
  await act(async () => {});
}
const at = () => screen.getByTestId('probe').textContent;
const press = (element: HTMLElement) => act(async () => { fireEvent.click(element); });
const row = (name: string) => screen.getByRole('link', { name }).closest('li')!;
const shelf = () => within(screen.getByRole('region', { name: '내 커리큘럼' }));
const manage = async (name: string, action: string) => {
  await press(screen.getByRole('button', { name: `${name} 관리` }));
  await press(screen.getByText(action, { selector: '[role=menuitem]' }));
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: new Date(2027, 0, 2, 12), toFake: ['Date'] });
  const stored = new Map([['access_token', 't'], ['username', 'reader']]);
  const storage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value), removeItem: (key: string) => stored.delete(key) };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', storage);
  vi.stubGlobal('confirm', vi.fn(() => true));
  vi.mocked(fetchCurriculumDetail).mockImplementation(async id => ({ id, name: id, prerequisites: [], modules: [] }) as never);
  vi.mocked(fetchCurricula).mockImplementation(async () => ({ curricula: list }) as never);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('추천 코스', () => {
  const presets = [
    preset('CS224W: Graphs', { track: 'field', field: '그래프', after: ['CS229: ML'], prerequisites: ['A', 'B', 'C', 'D', 'E'] }),
    preset('unplaced'),
    preset('GenAI', { track: 'topic', field: '생성형 AI', after: ['CS224W: Graphs'] }),
    preset('CS231N: Vision', { track: 'field', field: '컴퓨터 비전', read_elsewhere: 3, shared_with_mine: 2 }),
    preset('CS229: ML', { track: 'foundation', field: '기계학습', read_count: 3, shared_with_mine: 0 }),
  ];

  it('groups by learning order, puts the closest course first and links to what comes before', async () => {
    await open(presets);
    const region = within(screen.getByRole('region', { name: '추천 코스' }));
    expect(region.getAllByRole('heading').map(heading => `${heading.tagName} ${heading.textContent}`)).toEqual([
      'H2 추천 코스 5', 'H3 기초', 'H4 기계학습 CS229: ML', 'H3 분야별 강의', 'H4 컴퓨터 비전 CS231N: Vision', 'H4 그래프 CS224W: Graphs',
      'H3 주제 종합', 'H4 생성형 AI GenAI', 'H3 unplaced',
    ]);
    expect(row('CS224W: Graphs')).toHaveTextContent('선수 지식: A, B, C 외 2개');
    expect(row('CS231N: Vision')).toHaveTextContent('이미 읽은 논문 3편 포함 · 내 커리큘럼과 논문 2편이 겹칩니다');
    expect(row('CS229: ML')).not.toHaveTextContent('겹칩니다');
    expect(screen.getByRole('link', { name: 'CS229 완료' })).toBeInTheDocument();
    await press(screen.getByRole('link', { name: '먼저 · CS224W' }));
    expect(at()).toContain('/curriculum?course=CS224W');
  });

  it('finds a course by its field and hides the groups without a match', async () => {
    await open(presets);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '그래프' } });
    expect(screen.getAllByRole('heading', { level: 4 }).map(heading => heading.textContent)).toEqual(['그래프 CS224W: Graphs']);
    expect(screen.queryByRole('heading', { name: '기초' })).toBeNull();
  });

  it('measures along the required papers when they are counted, else along all', async () => {
    const size = { total_papers: 22, read_count: 9 };
    await open([preset('known', { ...size, required_papers: 15, required_read: 7, years: [1998, 2020] }), preset('older', size)]);
    expect(row('known')).toHaveTextContent('필수 15편 · 전체 22편모듈 2개1998–2020고급');
    expect(row('known')).toHaveTextContent('필수 7/15편 전체 9/22편 읽음');
    expect(row('known').querySelector('progress')).toHaveAttribute('max', '15');
    expect(row('older')).toHaveTextContent('논문 22편');
    expect(row('older')).toHaveTextContent('학습 중9/22편 읽음');
  });
});

describe('the required track', () => {
  const track = { total_papers: 22, required_papers: 15 };

  it('counts a course as finished once its required papers are read', async () => {
    await open([
      preset('CS229: ML', { ...track, read_count: 16, required_read: 15 }),
      preset('later', { after: ['CS229: ML'] }),
      preset('older', { total_papers: 22, read_count: 16 }),
    ]);
    expect(row('CS229: ML')).toHaveTextContent('완료필수 15편 모두 읽음전체 16/22편 읽음다시 보기');
    expect(row('older')).toHaveTextContent('학습 중16/22편 읽음이어서 읽기');
    expect(screen.getByRole('link', { name: 'CS229 완료' })).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: '학습 상태' })).getAllByRole('button').map(chip => chip.textContent))
      .toEqual(['전체 3', '학습 중 1', '완료 1', '시작 전 1']);
  });

  it('leads the resume panel, which goes away when the track is finished', async () => {
    localStorage.setItem('curriculum.location.reader', 'half');
    vi.mocked(fetchCurriculumDetail).mockRejectedValue(new Error('offline'));
    await open([preset('half', { ...track, read_count: 9, required_read: 7 })]);
    expect(screen.getByRole('link', { name: '이어서 학습 · half' }).closest('.curriculum-resume')).toHaveTextContent('필수 7/15편 전체 9/22편 읽음');
    cleanup();
    await open([preset('half', { ...track, read_count: 16, required_read: 15 })]);
    expect(screen.queryByRole('link', { name: /이어서 학습/ })).toBeNull();
  });
});

it('shows which papers of a course were read in another one', async () => {
  const papers = ['p1', 'p2'].map(id => ({ id, title: id, authors: [], year: 2020, venue: '', category: 'required', context: '' }));
  vi.mocked(fetchCurriculumDetail).mockResolvedValueOnce({ id: 'c', name: 'c', prerequisites: [], modules: [{ id: 'm', week: 1, title: 'm', topics: [{ id: 't', title: 't', papers }] }] } as never);
  vi.mocked(fetchCurriculumProgress).mockResolvedValueOnce({ read_papers: [], read_elsewhere: ['p2'] } as never);
  await open([preset('c')], '/curriculum?course=c');
  expect(screen.getByText('다른 코스에서 읽음').closest('[role=button]')).toHaveAccessibleName('p2 열기');
});

it('reads the list again once a mark is saved, so other courses count that paper', async () => {
  const papers = [{ id: 'p1', title: 'p1', authors: [], year: 2020, venue: '', category: 'required', context: '' }];
  vi.mocked(fetchCurriculumDetail).mockResolvedValueOnce({ id: 'c', name: 'c', prerequisites: [], modules: [{ id: 'm', week: 1, title: 'm', topics: [{ id: 't', title: 't', papers }] }] } as never);
  await open([preset('c'), preset('other')], '/curriculum?course=c');
  list = [preset('c', { read_count: 1 }), preset('other', { read_elsewhere: 1 })];
  await press(screen.getByRole('checkbox', { name: 'p1 읽음 표시' }));
  await press(screen.getByRole('link', { name: /전체 코스/ }));
  expect(row('other')).toHaveTextContent('이미 읽은 논문 1편 포함');
});

it('drops a list answer that is older than a delete', async () => {
  const papers = [{ id: 'p1', title: 'p1', authors: [], year: 2020, venue: '', category: 'required', context: '' }];
  vi.mocked(fetchCurriculumDetail).mockResolvedValueOnce({ id: 'mine', name: 'mine', prerequisites: [], modules: [{ id: 'm', week: 1, title: 'm', topics: [{ id: 't', title: 't', papers }] }] } as never);
  await open([course('mine')], '/curriculum?course=mine');
  let answer = () => {};
  vi.mocked(fetchCurricula).mockImplementationOnce(() => new Promise(resolve => { answer = () => resolve({ curricula: [course('mine')] } as never); }));
  await press(screen.getByRole('checkbox', { name: 'p1 읽음 표시' })); // the refresh after this mark is still out
  await press(screen.getByRole('link', { name: /전체 코스/ }));
  list = [];
  await manage('mine', '삭제');
  await act(async () => { answer(); });
  expect(screen.queryByRole('link', { name: 'mine' })).toBeNull();
});

describe('내 커리큘럼', () => {
  it('says where a course came from and until when its link opens', async () => {
    await open([
      course('copy', { forked_from: 'x', created_at: stamp(2026, 11, 18, 23), has_share: true, share_expired: true, references: ['MIT 6.S898'] }),
      course('made', { created_at: stamp(2027, 1, 2, 0), has_share: true, share_expires_at: stamp(2027, 2, 1, 0), references: ['Stanford University CS224W', 'b', 'c'] }),
    ]);
    expect(shelf().getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)).toEqual(['made', 'copy']);
    expect(row('made')).toHaveTextContent('직접 만든 코스 · 1월 2일 · Stanford University CS224W 등 3개 강의 참고 공유 중 · 2월 1일까지');
    expect(row('copy')).toHaveTextContent('복사한 코스 · 2026년 11월 18일 · MIT 6.S898 참고 공유 링크 만료');
  });

  it('manages a course from its row without opening it', async () => {
    vi.mocked(createCurriculumShareLink).mockResolvedValue({ token: 't', share_url: '/s', created_at: '', expires_at: stamp(2027, 2, 1) });
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn() } });
    await open([course('mine')]);
    await manage('mine', '공유 링크 만들기');
    expect(createCurriculumShareLink).toHaveBeenCalledWith('mine');
    expect(screen.getByText(/누구나 2월 1일까지 볼 수 있습니다/)).toBeInTheDocument();
    expect(row('mine')).toHaveTextContent('공유 중 · 2월 1일까지');
    vi.mocked(confirm).mockReturnValueOnce(false);
    await manage('mine', '공유 해제');
    expect(revokeCurriculumShareLink).not.toHaveBeenCalled();
    await manage('mine', '공유 해제');
    expect(revokeCurriculumShareLink).toHaveBeenCalledWith('mine');
    list = [];
    await manage('mine', '삭제'); // the menu gives the keyboard back to its button, which then goes away
    expect(deleteCurriculum).toHaveBeenCalledWith('mine');
    expect(screen.getByRole('main')).toHaveFocus();
    expect(at()).toBe('/curriculum');
  });

  it('offers a new link once the old one has expired', async () => {
    await open([course('mine', { has_share: true, share_expired: true })]);
    await press(screen.getByRole('button', { name: 'mine 관리' }));
    expect([...document.querySelectorAll('[role=menuitem]')].map(item => item.textContent)).toEqual(['이름 바꾸기', '공유 링크 다시 만들기', '공유 해제', '삭제']);
  });

  it('renames in the list and keeps what was typed when saving fails', async () => {
    vi.mocked(updateCurriculum).mockRejectedValueOnce(new Error('503'))
      .mockImplementationOnce(async (_, values) => { list = [course('mine', { description: 'old', ...values })]; return { success: true, name: 'mine', description: 'old', ...values }; });
    await open([course('mine', { description: 'old' })]);
    await manage('mine', '이름 바꾸기');
    fireEvent.change(screen.getByRole('textbox', { name: '이름' }), { target: { value: '  새 이름 ' } });
    await press(screen.getByRole('button', { name: '저장' }));
    expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent('저장하지 못했습니다');
    await press(screen.getByRole('button', { name: '저장' }));
    expect(updateCurriculum).toHaveBeenLastCalledWith('mine', { name: '새 이름' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(shelf().getByRole('link', { name: '새 이름' })).toBeInTheDocument();
    expect(at()).toBe('/curriculum');
  });

  it('renames the open course too', async () => {
    vi.mocked(updateCurriculum).mockImplementation(async (_, values) => ({ success: true, name: 'mine', description: '', ...values }));
    await open([course('mine')], '/curriculum?course=mine');
    await press(screen.getByRole('button', { name: '이름 바꾸기 · mine' }));
    fireEvent.change(screen.getByRole('textbox', { name: '이름' }), { target: { value: '새 이름' } });
    await press(screen.getByRole('button', { name: '저장' }));
    expect(screen.getByRole('heading', { level: 1, name: '새 이름' })).toBeInTheDocument();
  });

  it('sends a rename once and only what changed', async () => {
    let answer!: () => void;
    vi.mocked(updateCurriculum).mockReturnValue(new Promise(done => { answer = () => done({ success: true, name: 'mine', description: 'new' }); }));
    await open([course('mine', { description: 'old' })]);
    await manage('mine', '이름 바꾸기');
    await press(screen.getByRole('button', { name: '저장' }));
    expect(screen.queryByRole('dialog')).toBeNull(); // nothing changed
    expect(updateCurriculum).not.toHaveBeenCalled();
    await manage('mine', '이름 바꾸기');
    fireEvent.change(screen.getByRole('textbox', { name: /설명/ }), { target: { value: 'new' } });
    const form = screen.getByRole('button', { name: '저장' }).closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(updateCurriculum).toHaveBeenCalledExactlyOnceWith('mine', { description: 'new' });
    await act(async () => answer());
  });

  it.each([[422, '이름은 1~120자, 설명은 1000자'], [403, '수정할 수 없습니다'], [404, '수정할 수 없습니다']])('explains a rename refused with %i', async (status, text) => {
    vi.mocked(updateCurriculum).mockRejectedValue({ response: { status } });
    await open([course('mine')]);
    await manage('mine', '이름 바꾸기');
    fireEvent.change(screen.getByRole('textbox', { name: '이름' }), { target: { value: 'x' } });
    await press(screen.getByRole('button', { name: '저장' }));
    expect(screen.getByRole('alert')).toHaveTextContent(text);
  });

  it('starts the keyboard on the first item of the row menu', async () => {
    await open([course('mine')]);
    await press(screen.getByRole('button', { name: 'mine 관리' }));
    expect(screen.getByText('이름 바꾸기', { selector: '[role=menuitem]' })).toHaveFocus();
  });

  it('keeps the keyboard on the share button while the link is made and revoked', async () => {
    vi.mocked(createCurriculumShareLink).mockResolvedValue({ token: 't', share_url: '/s', created_at: '', expires_at: '' });
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn() } });
    await open([course('mine')], '/curriculum?course=mine');
    const share = screen.getByRole('button', { name: '공유 링크 만들기 · mine' });
    share.focus();
    await press(share);
    expect(screen.getByRole('button', { name: '공유 해제 · mine' })).toHaveFocus();
    await press(screen.getByRole('button', { name: '공유 해제 · mine' }));
    expect(screen.getByRole('button', { name: '공유 링크 만들기 · mine' })).toHaveFocus();
  });

  it('forgets that a link had expired once it is revoked', async () => {
    await open([course('mine', { has_share: true, share_expired: true })], '/curriculum?course=mine');
    const revoke = screen.getByRole('button', { name: '공유 해제 · mine' });
    revoke.focus();
    await press(revoke);
    expect(screen.getByRole('button', { name: '공유 링크 만들기 · mine' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveFocus(); // the pressed button is gone
  });

  it('leaves the keyboard where the reader moved it during a slow delete', async () => {
    let finish!: () => void;
    vi.mocked(deleteCurriculum).mockReturnValueOnce(new Promise(done => { finish = () => done({ success: true, deleted: 'mine' }); }));
    await open([course('mine')]);
    await manage('mine', '삭제');
    screen.getByRole('searchbox').focus();
    list = [];
    await act(async () => finish());
    expect(screen.queryByRole('link', { name: 'mine' })).toBeNull();
    expect(screen.getByRole('searchbox')).toHaveFocus();
  });

  it('starts an empty shelf from an example topic', async () => {
    await open([preset('pre')]);
    await press(shelf().getByRole('button', { name: '의료 영상 분할' }));
    expect(screen.getByRole('textbox', { name: '주제' })).toHaveValue('의료 영상 분할');
  });

  describe('while a course is being made', () => {
    type Stream = Parameters<typeof generateCurriculumStream>;
    let stream: Stream;
    const closeDialog = () => press(within(screen.getByRole('dialog')).getByRole('button', { name: '닫기' }));
    const start = async () => {
      vi.mocked(generateCurriculumStream).mockImplementation((...given: Stream) => { stream = given; return new Promise(() => {}); });
      await open([course('mine')]);
      await press(screen.getByRole('button', { name: '+ 커리큘럼 만들기' }));
      fireEvent.change(screen.getByRole('textbox', { name: '주제' }), { target: { value: '강화학습' } });
      await press(screen.getByRole('button', { name: '만들기' }));
      act(() => stream[1]({ step: 2, step_name: 'search', progress: 50, message: '' }));
      await closeDialog();
      expect(screen.queryByRole('dialog')).toBeNull();
    };

    it('goes on after the dialog is closed and offers the course without opening it', async () => {
      await start();
      expect(shelf().getByRole('heading', { name: '강화학습' })).toBeInTheDocument();
      expect(shelf().getByText('2/4단계 · 논문 검색')).toBeInTheDocument();
      await press(screen.getByRole('link', { name: 'mine' })); // opening a course does not stop it
      expect(stream[4]?.aborted).toBe(false);
      list = [course('mine'), course('new', { created_at: stamp(2027, 1, 2) })];
      await act(async () => stream[2]({ course_id: 'new' }));
      expect(at()).toContain('course=mine');
      await press(screen.getByRole('link', { name: '전체 코스' }));
      expect(shelf().queryByText('만드는 중')).toBeNull();
      expect(shelf().getByRole('link', { name: 'new' })).toBeInTheDocument();
      await press(screen.getByRole('link', { name: '새 커리큘럼 열기' }));
      expect(at()).toContain('course=new');
      expect(screen.queryByRole('link', { name: '새 커리큘럼 열기' })).toBeNull();
    });

    const ready = () => screen.queryByRole('link', { name: '새 커리큘럼 열기' });
    const finish = async () => {
      list = [course('mine'), course('new', { created_at: stamp(2027, 1, 2) })];
      await act(async () => stream[2]({ course_id: 'new' }));
    };

    it('stays on the catalogue when it finishes, and offers the course until the notice is closed', async () => {
      vi.mocked(updateCurriculum).mockResolvedValue({ success: true, name: 'mine', description: 'x' });
      await start();
      screen.getByRole('button', { name: '진행 보기' }).focus();
      await finish();
      expect(at()).toBe('/curriculum');
      expect(screen.getByRole('main')).toHaveFocus(); // the row went away under the keyboard
      vi.useFakeTimers();
      await manage('mine', '이름 바꾸기');
      fireEvent.change(screen.getByRole('textbox', { name: /설명/ }), { target: { value: 'x' } });
      await press(screen.getByRole('button', { name: '저장' }));
      expect(screen.getByText('커리큘럼 이름과 설명을 저장했습니다.')).toBeInTheDocument();
      expect(ready()).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(6100); });
      expect(screen.queryByText('커리큘럼 이름과 설명을 저장했습니다.')).toBeNull();
      expect(ready()).toBeInTheDocument();
      screen.getByRole('button', { name: '알림 닫기' }).focus();
      await press(screen.getByRole('button', { name: '알림 닫기' }));
      expect(ready()).toBeNull();
      expect(screen.getByRole('main')).toHaveFocus();
    });

    it('takes the offer back when that course is deleted', async () => {
      await start();
      await finish();
      list = [course('mine')];
      await manage('new', '삭제');
      expect(ready()).toBeNull();
    });

    it('opens the course when the dialog is open again as it finishes', async () => {
      await start();
      await press(shelf().getByRole('button', { name: '진행 보기' }));
      await finish();
      expect(at()).toContain('course=new');
      expect(ready()).toBeNull();
    });

    it('lets Escape close the dialog and goes on', async () => {
      await start();
      await press(shelf().getByRole('button', { name: '진행 보기' }));
      fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(stream[4]?.aborted).toBe(false);
      expect(shelf().getByText('만드는 중')).toBeInTheDocument();
      expect(shelf().getByText('커리큘럼 화면을 떠나면 중단됩니다.')).toBeInTheDocument();
    });

    it('says inside a course that it failed, and 닫기 removes the failed row', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await start();
      await press(screen.getByRole('link', { name: 'mine' }));
      act(() => stream[3]('boom'));
      expect(screen.getByText('커리큘럼을 만들지 못했습니다. 전체 코스에서 다시 시도할 수 있습니다.')).toBeInTheDocument();
      await press(screen.getByRole('link', { name: '전체 코스' }));
      const close = shelf().getByRole('button', { name: '닫기' });
      close.focus();
      await press(close);
      expect(shelf().queryByText('만들지 못했습니다')).toBeNull();
      expect(screen.getByRole('main')).toHaveFocus();
    });

    it('can be stopped from its row', async () => {
      await start();
      await press(shelf().getByRole('button', { name: '만들기 중단' }));
      expect(stream[4]?.aborted).toBe(true);
      expect(shelf().queryByText('만드는 중')).toBeNull();
      await press(screen.getByRole('button', { name: '+ 커리큘럼 만들기' }));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('textbox', { name: '주제' })).toHaveValue('');
    });

    it('says in its row that it failed and reopens with the same topic', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await start();
      act(() => stream[3]('boom'));
      expect(shelf().getByText('만들지 못했습니다')).toBeInTheDocument();
      await press(shelf().getByRole('button', { name: '다시 시도' }));
      expect(screen.getByRole('textbox', { name: '주제' })).toHaveValue('강화학습');
      await closeDialog();
      expect(shelf().queryByText('만들지 못했습니다')).toBeNull();
    });
  });
});
