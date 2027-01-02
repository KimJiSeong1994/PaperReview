import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  handleToggleRead: vi.fn(), handleSearchPaper: vi.fn(), handleGenerate: vi.fn(), cancelGenerate: vi.fn(), handleFork: vi.fn(),
  handleDelete: vi.fn(), handleShare: vi.fn(), handleRevokeShare: vi.fn(),
  handleDeepReviewPaper: vi.fn(), handleDeepReviewModule: vi.fn(), getModuleProgress: () => ({ read: 0, total: 0 }),
};
const useCurriculum = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useCurriculum', () => ({ useCurriculum }));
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

  it('shows how far the reader got on the cards', () => {
    localStorage.setItem('username', 'reader');
    localStorage.setItem('curriculum.location.reader', 'new');
    cur.myCourses = [summary('half', { read_count: 2 }), summary('done', { read_count: 9 }), summary('new', { read_count: 0 })];
    render(tree('/curriculum'));
    expect(screen.getByRole('link', { name: /^half/ })).toHaveTextContent('2/3편 읽음');
    expect(screen.getByRole('link', { name: /^done/ })).toHaveTextContent('모두 읽음');
    expect(screen.getByRole('link', { name: /^new/ })).not.toHaveTextContent('읽음');
    expect(screen.getByRole('link', { name: '이어서 학습 · new' })).toBeInTheDocument();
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
    fireEvent.click(screen.getByText(label.split(' · ')[0]));
    expect(action()).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(label.split(' · ')[0]));
    expect(action()).toHaveBeenCalledOnce();
    confirm.mockRestore();
  });

  it('shows a failed run only when it happened after the dialog opened', () => {
    const failure = (message: string) => ({ step: -1, step_name: 'error', progress: 0, message });
    const props = { generating: false, onGenerate: vi.fn(), onCancel: vi.fn(), onClose: vi.fn() };
    const { rerender } = render(<GenerateDialog {...props} progress={failure('old failure')} />);
    expect(screen.queryByText('old failure')).toBeNull();
    rerender(<GenerateDialog {...props} progress={failure('new failure')} />);
    expect(screen.getByText('new failure')).toBeInTheDocument();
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
