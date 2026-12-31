import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, useLocation } from 'react-router-dom';
import CurriculumPage from '../components/CurriculumPage';
import { paramsWithSelection } from '../components/curriculum/params';

// The hook is the data layer; this tests the page's wiring: what the URL seeds,
// what a selection writes back, and where "View Paper" goes.
const cur = {
  presetCourses: [] as unknown[], myCourses: [] as unknown[], loadingCourses: false, coursesError: false, courseError: false, loadingCourse: false,
  courseDetail: null as null | { id: string },
  selectedCourseId: null as string | null, selectedModuleId: null as string | null, selectedPaperId: null as string | null,
  selectedModule: null, selectedPaper: null as unknown, readPapers: new Set<string>(), progressStats: { read: 0, total: 0, percent: 0 },
  generating: false, forking: false, generateProgress: null, reviewStatus: 'idle', reviewProgress: null,
  reviewingPaperIds: new Set<string>(), reviewingModuleId: null, notice: '',
  handleSelectCourse: vi.fn(), handleCloseCourse: vi.fn(), loadCourses: vi.fn(), setSelectedModuleId: vi.fn(), setSelectedPaperId: vi.fn(),
  handleToggleRead: vi.fn(), handleSearchPaper: vi.fn(), handleGenerate: vi.fn(), handleFork: vi.fn(),
  handleDelete: vi.fn(), handleShare: vi.fn(), handleRevokeShare: vi.fn(),
  handleDeepReviewPaper: vi.fn(), handleDeepReviewModule: vi.fn(), getModuleProgress: () => ({ read: 0, total: 0 }),
};
vi.mock('../hooks/useCurriculum', () => ({ useCurriculum: () => cur }));
vi.mock('../components/home/HomeSidebar', () => ({ default: () => null }));
vi.mock('../components/curriculum/ModuleView', () => ({
  default: ({ onSelectPaper }: { onSelectPaper: (id: string) => void }) => (
    <button type="button" onClick={() => onSelectPaper('p7')}>pick paper</button>
  ),
}));
vi.mock('../components/curriculum/CurriculumDetailPanel', () => ({
  default: ({ onViewPaper, onClose }: { onViewPaper: (paper: { title: string; authors: string[] }) => void; onClose: () => void }) => (
    <>
      <button type="button" onClick={() => onViewPaper({ title: 'Attention Is All You Need', authors: ['Vaswani'] })}>View Paper</button>
      <button type="button" onClick={onClose}>close paper</button>
    </>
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
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(cur, {
    courseDetail: null, selectedCourseId: null, selectedModuleId: null, selectedPaper: null,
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
    <MemoryRouter initialEntries={[entry]}><CurriculumPage /><Link to="/curriculum?course=c2">sidebar c2</Link><Probe /></MemoryRouter>
  );

  it("opens the course the address names, and its module and paper after the hook's own auto-select", async () => {
    // The real hook loads the detail and then selects the first module; the
    // URL's module must land after that, or it would be overwritten.
    cur.handleSelectCourse.mockImplementationOnce((id: string) => {
      cur.courseDetail = course(id, ['m1', 'm2']);
      cur.selectedCourseId = id;
      cur.setSelectedModuleId('m1');
    });
    const entry = '/curriculum?course=c1&module=m2&paper=p3';
    const { rerender } = render(tree(entry));
    expect(cur.handleSelectCourse).toHaveBeenCalledWith('c1');
    rerender(tree(entry));
    await waitFor(() => expect(cur.setSelectedModuleId).toHaveBeenLastCalledWith('m2'));
    expect(cur.setSelectedModuleId.mock.calls.map((call) => call[0])).toEqual(['m1', 'm2']);
    expect(cur.setSelectedPaperId).toHaveBeenCalledWith('p3');
    expect(cur.handleSelectCourse).toHaveBeenCalledTimes(1);
  });

  it('writes module and paper to the URL so a reload lands on the same paper', () => {
    Object.assign(cur, { selectedCourseId: 'c2', courseDetail: course('c2', ['m8', 'm9']) });
    const { rerender } = render(tree('/curriculum?course=c2'));
    fireEvent.click(screen.getByRole('button', { name: /2주차 m9/ }));
    expect(screen.getByTestId('probe')).toHaveTextContent('/curriculum?course=c2&module=m9');
    expect(cur.setSelectedPaperId).toHaveBeenLastCalledWith(null);
    cur.selectedModuleId = 'm9';
    rerender(tree('/curriculum?course=c2'));
    fireEvent.click(screen.getByRole('button', { name: 'pick paper' }));
    expect(screen.getByTestId('probe')).toHaveTextContent('/curriculum?course=c2&module=m9&paper=p7');
    cur.selectedPaper = { id: 'p7' };
    rerender(tree('/curriculum?course=c2'));
    fireEvent.click(screen.getByRole('button', { name: 'close paper' }));
    expect(screen.getByTestId('probe').textContent).toBe('/curriculum?course=c2&module=m9');
    expect(cur.handleSelectCourse).toHaveBeenCalledTimes(1);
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

  it('puts a course the hook opened by itself, a copy or a new one, in the address', () => {
    const { rerender } = render(tree('/curriculum'));
    cur.selectedCourseId = 'copy1';
    rerender(tree('/curriculum'));
    expect(screen.getByTestId('probe')).toHaveTextContent('/curriculum?course=copy1');
    expect(cur.handleSelectCourse).not.toHaveBeenCalled();
  });

  it('offers copy on presets and share and delete on own courses, and leaves a deleted course', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    cur.handleDelete.mockResolvedValue(true);
    cur.presetCourses = [summary('pre', { is_preset: true })];
    cur.myCourses = [summary('mine')];
    const { unmount } = render(tree('/curriculum'));
    fireEvent.click(screen.getByRole('button', { name: '내 커리큘럼으로 복사 · pre' }));
    expect(cur.handleFork).toHaveBeenCalledWith('pre');
    expect(screen.queryByRole('button', { name: '커리큘럼 삭제 · pre' })).toBeNull();
    unmount();
    render(tree('/curriculum?course=mine'));
    fireEvent.click(screen.getByRole('button', { name: '커리큘럼 삭제 · mine' }));
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('/curriculum'));
  });

  it('says when the list or a course cannot be loaded', () => {
    cur.coursesError = true;
    const { unmount } = render(tree('/curriculum'));
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(cur.loadCourses).toHaveBeenCalledOnce();
    unmount();
    cur.courseError = true;
    render(tree('/curriculum?course=gone'));
    expect(screen.getByRole('alert')).toHaveTextContent('코스를 열지 못했습니다');
  });

  it('opens a paper in the viewer route in its own tab', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    Object.assign(cur, { selectedCourseId: 'c1', courseDetail: course('c1', ['m1']), selectedPaper: { id: 'p1' } });
    render(tree('/curriculum?course=c1'));
    fireEvent.click(screen.getByRole('button', { name: 'View Paper' }));
    expect(open).toHaveBeenCalledWith('/paper-viewer?title=Attention+Is+All+You+Need&authors=Vaswani&source=curriculum', '_blank', 'noopener,noreferrer');
    open.mockRestore();
  });
});
