import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import CurriculumPage from '../components/CurriculumPage';
import GenerateDialog from '../components/curriculum/GenerateDialog';
import { paramsWithSelection } from '../components/curriculum/params';

// The hook is the data layer; this tests the page's wiring: what the URL seeds,
// what a selection writes back, and where "View Paper" goes.
const cur = {
  presetCourses: [] as unknown[], myCourses: [] as unknown[], loadingCourses: false, coursesError: false, courseError: false, loadingCourse: false,
  courseDetail: null as null | ReturnType<typeof course>,
  selectedCourseId: null as string | null, selectedModule: null, readPapers: new Set<string>(), progressStats: { read: 0, total: 0, percent: 0, required: { read: 0, total: 0 } },
  generating: false, forking: false, generateProgress: null as null | Record<string, unknown>, reviewIndex: 'ready',
  saveNotice: null, reviewFor: () => ({ running: false, blocked: false, onSave: vi.fn() }), notice: '',
  handleSelectCourse: vi.fn(), handleCloseCourse: vi.fn(), retryCourses: vi.fn(),
  handleToggleRead: vi.fn(), handleSearchPaper: vi.fn(), handleGenerate: vi.fn(), cancelGenerate: vi.fn(), dismissGenerate: vi.fn(), handleFork: vi.fn(),
  handleDelete: vi.fn(), handleShare: vi.fn(), handleRevokeShare: vi.fn(),
  handleDeepReviewPaper: vi.fn(), handleDeepReviewModule: vi.fn(), getModuleProgress: () => ({ read: 0, total: 0 }),
};
const useCurriculum = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useCurriculum', () => ({ useCurriculum }));
const api = vi.hoisted(() => ({ fetchCurriculumDetail: vi.fn(), fetchCurriculumProgress: vi.fn() }));
vi.mock('../api/client', async () => ({ ...await vi.importActual<typeof import('../api/client')>('../api/client'), ...api }));
vi.mock('../components/home/HomeSidebar', () => ({ default: () => null }));
vi.mock('../components/curriculum/ModuleView', () => ({
  default: ({ onSelectPaper, onReadPaper }: { onSelectPaper: (id: string) => void; onReadPaper: (paper: { id: string; title: string; authors: string[] }) => void }) => (
    <>
      <button type="button" id="curriculum-paper-p7" onClick={() => onSelectPaper('p7')}>pick paper</button>
      <button type="button" id="curriculum-paper-p8" onClick={() => onReadPaper({ id: 'p8', title: 'BERT', authors: ['Devlin'] })}>read paper</button>
    </>
  ),
}));
vi.mock('../components/curriculum/CurriculumDetailPanel', () => ({
  default: ({ onViewPaper, onClose, onNext }: { onViewPaper: (paper: { title: string; authors: string[] }) => void; onClose: () => void; onNext?: () => void }) => (
    <div id="curriculum-paper-panel" tabIndex={-1}>
      <button type="button" onClick={() => onViewPaper({ title: 'Attention Is All You Need', authors: ['Vaswani'] })}>View Paper</button>
      <button type="button" onClick={onClose}>close paper</button>
      {onNext && <button type="button" onClick={onNext}>next paper</button>}
    </div>
  ),
}));

const course = (id: string, modules: string[]) => ({
  id, name: id, difficulty: 'beginner', prerequisites: [], modules: modules.map((module, index) => ({ id: module, week: index + 1, title: module })),
});
const summary = (id: string, extra = {}) => ({ id, name: id, difficulty: 'beginner', description: '', total_modules: 2, total_papers: 3, ...extra });

function Probe() {
  const location = useLocation();
  return <output data-testid="probe">{location.pathname}{location.search}</output>;
}
function Back() {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(-1)}>browser back</button>;
}
beforeEach(() => {
  vi.clearAllMocks();
  api.fetchCurriculumDetail.mockRejectedValue(new Error('offline'));
  api.fetchCurriculumProgress.mockRejectedValue(new Error('offline'));
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
  // Like the hook: the address decides, and without a module the first one is open.
  useCurriculum.mockImplementation((module: string | null, paper: string | null) => ({
    ...cur, selectedModuleId: module ?? cur.courseDetail?.modules[0]?.id ?? null, selectedPaper: paper ? { id: paper } : null,
  }));
  Object.assign(cur, {
    courseDetail: null, selectedCourseId: null, selectedModule: null, generating: false, generateProgress: null,
    presetCourses: [], myCourses: [], coursesError: false, courseError: false,
  });
});

describe('paramsWithSelection', () => {
  it('writes only the keys it owns and drops the ones that are null', () => {
    const next = paramsWithSelection(new URLSearchParams('q=graph&course=c1&paper=p1'), { course: 'c2', module: 'm1', paper: null });
    expect(next.get('q')).toBe('graph');
    expect(next.get('course')).toBe('c2');
    expect(next.get('module')).toBe('m1');
    expect(next.has('paper')).toBe(false);
  });
});

describe('CurriculumPage', () => {
  // A fresh element each time: React bails out of re-rendering an identical one.
  const tree = (entry: string) => (
    <MemoryRouter initialEntries={[entry]}><CurriculumPage /><Link to="/curriculum?course=c2">sidebar c2</Link><Probe /><Back /></MemoryRouter>
  );

  it('opens the course, module and paper the address names', () => {
    render(tree('/curriculum?course=c1&module=m2&paper=p3'));
    expect(cur.handleSelectCourse).toHaveBeenCalledExactlyOnceWith('c1');
    expect(useCurriculum).toHaveBeenLastCalledWith('m2', 'p3');
  });

  it('writes module and paper to the URL so a reload lands on the same paper', () => {
    Object.assign(cur, { selectedCourseId: 'c2', courseDetail: course('c2', ['m8', 'm9']) });
    render(tree('/curriculum'));
    fireEvent.click(screen.getByRole('link', { name: 'sidebar c2' }));
    expect(screen.getByTestId('probe').textContent).toBe('/curriculum?course=c2&module=m8');
    fireEvent.click(screen.getByRole('button', { name: /2주차 m9/ }));
    expect(screen.getByTestId('probe')).toHaveTextContent('/curriculum?course=c2&module=m9');
    fireEvent.click(screen.getByRole('button', { name: 'pick paper' }));
    expect(screen.getByTestId('probe')).toHaveTextContent('/curriculum?course=c2&module=m9&paper=p7');
    expect(useCurriculum).toHaveBeenLastCalledWith('m9', 'p7');
    fireEvent.click(screen.getByRole('button', { name: 'close paper' }));
    expect(screen.getByTestId('probe').textContent).toBe('/curriculum?course=c2&module=m9');
    expect(cur.handleSelectCourse).toHaveBeenCalledTimes(1);
  });

  it('moves the keyboard to an opened paper and back to its card', () => {
    Object.assign(cur, { selectedCourseId: 'c1', courseDetail: course('c1', ['m1']) });
    render(tree('/curriculum?course=c1'));
    fireEvent.click(screen.getByRole('button', { name: 'pick paper' }));
    expect(document.activeElement?.id).toBe('curriculum-paper-panel');
    fireEvent.click(screen.getByRole('button', { name: 'close paper' }));
    expect(document.activeElement?.id).toBe('curriculum-paper-p7');
  });

  it('follows a course link while another course is open, and closes the course at the bare address', () => {
    cur.presetCourses = [summary('c1', { is_preset: true })];
    Object.assign(cur, { selectedCourseId: 'c1', courseDetail: course('c1', ['m1']) });
    render(tree('/curriculum?course=c1'));
    fireEvent.click(screen.getByRole('link', { name: 'sidebar c2' }));
    expect(cur.handleSelectCourse).toHaveBeenLastCalledWith('c2');
    // The hook has not switched yet in this mock: the old course must not stand under the new address.
    expect(screen.queryByRole('button', { name: 'pick paper' })).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: '전체 코스' }));
    expect(cur.handleCloseCourse).toHaveBeenCalledOnce();
    expect(screen.getByRole('heading', { name: '커리큘럼' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /c1/ })).toHaveAttribute('href', '/curriculum?course=c1');
  });

  it.each([
    ['copy', '내 커리큘럼으로 복사 · c1', cur.handleFork, 'copy1', '/curriculum?course=copy1'],
    ['delete', '커리큘럼 삭제 · c1', cur.handleDelete, true, '/curriculum'],
  ])('after a slow %s goes on only if the reader is still there', async (kind, label, action, result, target) => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const list = [summary('c1', { is_preset: kind === 'copy' })];
    Object.assign(cur, kind === 'copy' ? { presetCourses: list } : { myCourses: list });
    let finish!: (value: unknown) => void;
    action.mockImplementation(() => new Promise(done => { finish = done; }));

    const { unmount } = render(tree('/curriculum?course=c1'));
    fireEvent.click(screen.getByRole('button', { name: label }));
    await act(async () => finish(result));
    expect(screen.getByTestId('probe').textContent).toBe(target);
    unmount();

    render(tree('/curriculum?course=c1'));
    fireEvent.click(screen.getByRole('button', { name: label }));
    fireEvent.click(screen.getByRole('link', { name: 'sidebar c2' }));
    await act(async () => finish(result));
    expect(screen.getByTestId('probe').textContent).toBe('/curriculum?course=c2');
  });

  it('offers copy on presets and share and delete on own courses, and leaves a deleted course', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    cur.handleDelete.mockResolvedValue(true);
    cur.presetCourses = [summary('pre', { is_preset: true })];
    cur.myCourses = [summary('mine')];
    const catalogue = render(tree('/curriculum'));
    expect(screen.queryByRole('button', { name: /내 커리큘럼으로 복사|커리큘럼 삭제|공유/ })).toBeNull();
    catalogue.unmount();
    const { unmount } = render(tree('/curriculum?course=pre'));
    fireEvent.click(screen.getByRole('button', { name: '내 커리큘럼으로 복사 · pre' }));
    expect(cur.handleFork).toHaveBeenCalledWith('pre');
    expect(screen.queryByRole('button', { name: '커리큘럼 삭제 · pre' })).toBeNull();
    unmount();
    render(tree('/curriculum?course=mine'));
    fireEvent.click(screen.getByRole('button', { name: '커리큘럼 삭제 · mine' }));
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('/curriculum'));
  });

  it('offers the last course at the bare address, and resumes inside it', () => {
    localStorage.setItem('username', 'reader');
    cur.presetCourses = [summary('c1', { is_preset: true })];
    Object.assign(cur, { selectedCourseId: 'c1', courseDetail: course('c1', ['m1', 'm2']) });
    render(tree('/curriculum?course=c1&module=m2&paper=p7'));
    fireEvent.click(screen.getByRole('link', { name: '전체 코스' }));
    expect(screen.getByTestId('probe').textContent).toBe('/curriculum');
    fireEvent.click(screen.getByRole('link', { name: '이어서 학습 · c1' }));
    expect(screen.getByTestId('probe').textContent).toBe('/curriculum?course=c1&module=m2&paper=p7');
  });

  it('steps back through paper, module and course one at a time', () => {
    Object.assign(cur, { selectedCourseId: 'c2', courseDetail: course('c2', ['m8', 'm9']) });
    render(tree('/curriculum'));
    const at = () => screen.getByTestId('probe').textContent;
    const back = () => fireEvent.click(screen.getByRole('button', { name: 'browser back' }));
    fireEvent.click(screen.getByRole('link', { name: 'sidebar c2' }));
    fireEvent.click(screen.getByRole('button', { name: /2주차 m9/ }));
    fireEvent.click(screen.getByRole('button', { name: /2주차 m9/ })); // already open: no second entry
    fireEvent.click(screen.getByRole('button', { name: 'pick paper' }));
    expect(at()).toBe('/curriculum?course=c2&module=m9&paper=p7');
    back();
    expect(at()).toBe('/curriculum?course=c2&module=m9');
    expect(document.activeElement?.id).toBe('curriculum-paper-p7');
    fireEvent.click(screen.getByRole('button', { name: 'pick paper' }));
    fireEvent.click(screen.getByRole('button', { name: 'close paper' })); // the same step back, not a new entry
    expect(at()).toBe('/curriculum?course=c2&module=m9');
    back();
    expect(at()).toBe('/curriculum?course=c2&module=m8');
    back();
    expect(at()).toBe('/curriculum');
  });

  it('moves between papers in one history entry', () => {
    const papers = ['p7', 'p8'].map(id => ({ id }));
    Object.assign(cur, {
      selectedCourseId: 'c1', courseDetail: course('c1', ['m1']),
      selectedModule: { id: 'm1', week: 1, topics: [{ papers }, { papers }] }, // listed under two topics
    });
    render(tree('/curriculum?course=c1'));
    fireEvent.click(screen.getByRole('button', { name: 'pick paper' }));
    fireEvent.click(screen.getByRole('button', { name: 'next paper' }));
    expect(screen.getByTestId('probe').textContent).toBe('/curriculum?course=c1&module=m1&paper=p8');
    expect(screen.queryByRole('button', { name: 'next paper' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'close paper' }));
    expect(screen.getByTestId('probe').textContent).toBe('/curriculum?course=c1&module=m1');
    expect(document.activeElement?.id).toBe('curriculum-paper-p8');
  });

  it('closes a paper opened by its address without leaving the course, and never takes the focus on load', () => {
    Object.assign(cur, { selectedCourseId: 'c1', courseDetail: course('c1', ['m1']) });
    render(tree('/curriculum?course=c1&module=m1&paper=p7'));
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByRole('button', { name: 'close paper' }));
    expect(screen.getByTestId('probe').textContent).toBe('/curriculum?course=c1&module=m1');
  });

  it('opens the viewer and the panel together when reading from the module header', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    Object.assign(cur, { selectedCourseId: 'c1', courseDetail: course('c1', ['m1']) });
    render(tree('/curriculum?course=c1'));
    fireEvent.click(screen.getByRole('button', { name: 'read paper' }));
    expect(open).toHaveBeenCalledWith(expect.stringContaining('/paper-viewer?title=BERT'), '_blank', 'noopener,noreferrer');
    expect(screen.getByTestId('probe').textContent).toBe('/curriculum?course=c1&module=m1&paper=p8');
    open.mockRestore();
  });

  it('shows how far the reader got on the rows', () => {
    localStorage.setItem('username', 'reader');
    localStorage.setItem('curriculum.location.reader', 'new');
    cur.myCourses = [summary('half', { read_count: 2 }), summary('done', { read_count: 9 }), summary('new', { read_count: 0 })];
    render(tree('/curriculum'));
    const row = (name: string) => screen.getByRole('link', { name }).closest('li');
    expect(row('half')).toHaveTextContent('2/3편 읽음');
    expect(row('done')).toHaveTextContent('모두 읽음');
    expect(row('new')).not.toHaveTextContent('읽음');
    expect(screen.getByRole('link', { name: '이어서 학습 · new' })).toBeInTheDocument();
  });

  it('says where a course comes from and what its weeks cover', () => {
    cur.presetCourses = [summary('pre', { is_preset: true, university: 'Stanford', instructor: 'Ng', module_titles: ['Basics', 'Kernels'] })];
    cur.myCourses = [summary('copy', { forked_from: 'pre', has_share: true }), summary('own')];
    render(tree('/curriculum'));
    const row = (name: string) => screen.getByRole('link', { name }).closest('li')!;
    expect(row('pre')).toHaveTextContent('Stanford · Ng');
    const weeks = within(within(row('pre')).getByRole('list', { name: '주차 구성' })).getAllByRole('listitem');
    expect(weeks.map(week => week.textContent)).toEqual(['1 Basics', ' → 2 Kernels']);
    expect(row('copy')).toHaveTextContent('복사한 코스 공유 중');
    expect(row('own')).toHaveTextContent('직접 만든 코스');
    expect(row('own')).not.toHaveTextContent('공유 중');
    expect(within(row('own')).queryByRole('list')).toBeNull(); // an older server sends no weeks
  });

  it('filters both lists by state and by words, and can show all again', () => {
    cur.myCourses = [summary('half', { read_count: 2 })];
    cur.presetCourses = [summary('fresh', { is_preset: true, description: 'Graph networks', read_count: 0 }), summary('other', { is_preset: true, read_count: 0 })];
    render(tree('/curriculum'));
    const rows = () => screen.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent);
    const states = within(screen.getByRole('group', { name: '학습 상태' }));
    expect(states.getAllByRole('button').map(chip => chip.textContent)).toEqual(['전체 3', '학습 중 1', '시작 전 2']);
    expect(states.getByRole('button', { name: '전체 3' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(states.getByRole('button', { name: '시작 전 2' }));
    expect(states.getByRole('button', { name: '시작 전 2' })).toHaveAttribute('aria-pressed', 'true');
    expect(rows()).toEqual(['fresh', 'other']);
    expect(within(screen.getByRole('region', { name: '내 커리큘럼' })).getByRole('button', { name: '+ 커리큘럼 만들기' })).toBeInTheDocument();
    expect(screen.getByText('조건에 맞는 내 커리큘럼이 없습니다.')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox', { name: '코스에서 찾기' }), { target: { value: 'graph' } });
    expect(rows()).toEqual(['fresh']);

    fireEvent.click(states.getByRole('button', { name: '학습 중 1' }));
    expect(screen.queryByRole('heading', { level: 3 })).toBeNull();
    expect(screen.getAllByRole('status').map(status => status.textContent)).toContain('맞는 코스가 없습니다.');
    fireEvent.click(screen.getByRole('button', { name: '전체 보기' }));
    expect(screen.getByRole('searchbox')).toHaveFocus();
    expect(rows()).toEqual(['half', 'fresh', 'other']);
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.getByTestId('probe').textContent).toBe('/curriculum');
  });

  it('names the next unread paper in the resume panel and links straight to it', async () => {
    localStorage.setItem('username', 'reader');
    localStorage.setItem('curriculum.location.reader', 'half');
    cur.myCourses = [summary('half', { read_count: 1 })];
    const week = (id: string, number: number, papers: string[]) => ({ id, week: number, topics: [{ papers: papers.map(paper => ({ id: paper, title: `Title ${paper}` })) }] });
    api.fetchCurriculumDetail.mockResolvedValue({ modules: [week('m1', 1, ['p1']), week('m2', 2, ['p2', 'p3'])] });
    api.fetchCurriculumProgress.mockResolvedValue({ read_papers: ['p1'] });
    const first = render(tree('/curriculum'));
    const resume = screen.getByRole('link', { name: '이어서 학습 · half' });
    expect(resume).toHaveAttribute('href', '/curriculum?course=half');
    expect(await screen.findByText('다음 논문 · 2주차 · Title p2')).toBeInTheDocument();
    expect(resume).toHaveAttribute('href', '/curriculum?course=half&module=m2&paper=p2');
    const signal: AbortSignal = api.fetchCurriculumDetail.mock.calls[0][1];
    first.unmount();
    expect(signal.aborted).toBe(true);

    // The list can lag behind: once every paper turns out read, there is nothing to resume.
    api.fetchCurriculumProgress.mockResolvedValue({ read_papers: ['p1', 'p2', 'p3'] });
    render(tree('/curriculum'));
    await waitFor(() => expect(screen.queryByRole('link', { name: /이어서 학습/ })).toBeNull());
  });

  it('does not call a course unstarted when the server sent no count', () => {
    cur.myCourses = [summary('mine')];
    render(tree('/curriculum'));
    const row = screen.getByRole('link', { name: 'mine' }).closest('li')!;
    expect(row).toHaveTextContent('열기');
    expect(row).not.toHaveTextContent(/시작 전|시작하기/);
    expect(screen.queryByRole('group', { name: '학습 상태' })).toBeNull();
    expect(screen.getByRole('searchbox', { name: '코스에서 찾기' })).toBeInTheDocument();
  });

  it('still leads to the course when the next step cannot be loaded', async () => {
    localStorage.setItem('username', 'reader');
    localStorage.setItem('curriculum.location.reader', 'half');
    cur.myCourses = [summary('half', { read_count: 1 })];
    render(tree('/curriculum'));
    await act(async () => {});
    expect(api.fetchCurriculumDetail).toHaveBeenCalled();
    expect(screen.getByRole('link', { name: '이어서 학습 · half' })).toHaveAttribute('href', '/curriculum?course=half');
    expect(screen.queryByText(/다음 논문/)).toBeNull();
  });

  it('does not offer to resume a finished course', () => {
    localStorage.setItem('username', 'reader');
    localStorage.setItem('curriculum.location.reader', 'done');
    cur.myCourses = [summary('done', { read_count: 3 })];
    render(tree('/curriculum'));
    expect(screen.getByRole('link', { name: 'done' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /이어서 학습/ })).toBeNull();
    expect(api.fetchCurriculumDetail).not.toHaveBeenCalled();
  });

  it('offers to resume only a course where a paper was opened', () => {
    localStorage.setItem('username', 'reader');
    cur.presetCourses = [summary('c1', { is_preset: true })];
    Object.assign(cur, { selectedCourseId: 'c1', courseDetail: course('c1', ['m1']) });
    render(tree('/curriculum?course=c1'));
    fireEvent.click(screen.getByRole('link', { name: '전체 코스' }));
    expect(screen.queryByRole('link', { name: /이어서 학습/ })).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: /^c1/ }));
    fireEvent.click(screen.getByRole('button', { name: 'pick paper' }));
    fireEvent.click(screen.getByRole('link', { name: '전체 코스' }));
    expect(screen.getByRole('link', { name: '이어서 학습 · c1' })).toBeInTheDocument();
  });

  it.each([
    ['공유 해제 · mine', () => cur.handleRevokeShare, '/curriculum?course=mine'],
    ['만들기 중단', () => cur.cancelGenerate, '/curriculum'],
  ])('asks before "%s"', (label, action, address) => {
    cur.myCourses = [summary('mine', { has_share: true })];
    Object.assign(cur, { generating: true, generateProgress: { step: 1, step_name: 'structure', progress: 10, message: '' } });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(tree(address));
    if (address === '/curriculum') fireEvent.click(screen.getByRole('button', { name: '+ 커리큘럼 만들기' }));
    const ask = () => screen.getAllByText(label.split(' · ')[0]).at(-1)!; // the dialog's, over the row behind it
    fireEvent.click(ask());
    expect(action()).not.toHaveBeenCalled();
    fireEvent.click(ask());
    expect(action()).toHaveBeenCalledOnce();
    confirm.mockRestore();
  });

  it('reopens on the run that failed, with its message and its topic', () => {
    render(<GenerateDialog generating={false} onGenerate={vi.fn()} onCancel={vi.fn()} onClose={vi.fn()}
      initial={{ topic: '강화학습', modules: 3 }} progress={{ step: -1, step_name: 'error', progress: 0, message: '만들지 못했습니다.' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('만들지 못했습니다.');
    expect(screen.getByRole('textbox', { name: '주제' })).toHaveValue('강화학습');
    expect(screen.getByRole('spinbutton')).toHaveValue(3);
  });

  it('says when the list or a course cannot be loaded', () => {
    cur.coursesError = true;
    const { unmount } = render(tree('/curriculum'));
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(cur.retryCourses).toHaveBeenCalledOnce();
    unmount();
    cur.courseError = true;
    render(tree('/curriculum?course=gone'));
    expect(screen.getByRole('alert')).toHaveTextContent('코스를 열지 못했습니다');
  });

  it('opens a paper in the viewer route in its own tab', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    Object.assign(cur, { selectedCourseId: 'c1', courseDetail: course('c1', ['m1']) });
    render(tree('/curriculum?course=c1&paper=p1'));
    fireEvent.click(screen.getByRole('button', { name: 'View Paper' }));
    expect(open).toHaveBeenCalledWith('/paper-viewer?title=Attention+Is+All+You+Need&authors=Vaswani&source=curriculum', '_blank', 'noopener,noreferrer');
    open.mockRestore();
  });
});
