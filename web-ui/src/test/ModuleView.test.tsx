import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import CourseOutline from '../components/curriculum/CourseOutline';
import CurriculumDetailPanel from '../components/curriculum/CurriculumDetailPanel';
import ModuleView from '../components/curriculum/ModuleView';
import type { CurriculumCourse, CurriculumModule } from '../components/curriculum/types';

const module: CurriculumModule = {
  id: 'm1', week: 1, title: 'Attention', description: 'Week one',
  topics: [{
    id: 't1', title: 'Transformers',
    papers: [{ id: 'p1', title: 'Attention Is All You Need', authors: ['Vaswani'], year: 2017, venue: 'NeurIPS', category: 'required', context: 'The starting point.' }],
  }],
};
const props = {
  module, readPapers: new Set<string>(), selectedPaperId: null,
  onSelectPaper: vi.fn(), onReadPaper: vi.fn(), onToggleRead: vi.fn(), getModuleProgress: () => ({ read: 0, total: 1 }),
};

beforeEach(() => vi.clearAllMocks());

describe('ModuleView paper card', () => {
  it('opens a paper from the keyboard and exposes the read mark as a checkbox', () => {
    render(<ModuleView {...props} />);
    const card = screen.getByRole('button', { name: 'Attention Is All You Need 열기' });
    expect(card).toHaveAttribute('tabindex', '0');
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(props.onSelectPaper).toHaveBeenCalledWith('p1');

    const read = screen.getByRole('checkbox', { name: 'Attention Is All You Need 읽음 표시' });
    expect(read).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(read);
    expect(props.onToggleRead).toHaveBeenCalledWith('p1');
    // The mark is not nested inside any button-role element.
    expect(read.closest('[role="button"]')).toBeNull();
    expect(card.querySelector('[role="checkbox"]')).toBeNull();
  });

  it('reads the first unread paper from the header', () => {
    const [topic] = module.topics;
    const second = { ...topic.papers[0], id: 'p2', title: 'BERT' };
    render(<ModuleView {...props} module={{ ...module, topics: [{ ...topic, papers: [topic.papers[0], second] }] }}
      readPapers={new Set(['p1'])} getModuleProgress={() => ({ read: 1, total: 2 })} />);
    fireEvent.click(screen.getByRole('button', { name: '이어서 읽기' }));
    expect(props.onReadPaper).toHaveBeenCalledExactlyOnceWith(second);
  });

  it('numbers the unread papers and moves the next-paper cue along as they are read', () => {
    const [topic] = module.topics;
    const papers = ['p1', 'p2', 'p3'].map(id => ({ ...topic.papers[0], id, title: id }));
    const reading = (...read: string[]) => (
      <ModuleView {...props} module={{ ...module, topics: [{ ...topic, papers: papers.slice(0, 2) }, { ...topic, id: 't2', papers: papers.slice(2) }] }}
        readPapers={new Set(read)} getModuleProgress={() => ({ read: read.length, total: 3 })} />
    );
    const next = () => screen.getByText('다음 읽을 논문').closest('[role="button"]');
    const { rerender } = render(reading());
    expect(screen.getAllByRole('checkbox').map(mark => mark.textContent)).toEqual(['1', '2', '3']);
    expect(next()).toHaveAccessibleName('p1 열기');
    expect(next()).toHaveAccessibleDescription(/다음 읽을 논문/);
    rerender(reading('p1', 'p2'));
    expect(screen.getAllByRole('checkbox').map(mark => mark.textContent)).toEqual(['', '', '3']);
    expect(next()).toHaveAccessibleName('p3 열기');
    rerender(reading('p1', 'p2', 'p3'));
    expect(screen.queryByText('다음 읽을 논문')).toBeNull();
  });

  it('asks before analysing a whole module', () => {
    const onDeepReviewModule = vi.fn();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<ModuleView {...props} onDeepReviewModule={onDeepReviewModule} review={{ running: false, blocked: false, onSave: vi.fn() }} />);
    const start = screen.getByRole('button', { name: '논문 전체 분석 (1편)' });
    fireEvent.click(start);
    expect(onDeepReviewModule).not.toHaveBeenCalled();
    fireEvent.click(start);
    expect(onDeepReviewModule).toHaveBeenCalledExactlyOnceWith('m1', false);
    confirm.mockRestore();
  });

  it('says a paper was read in another course, until it is marked here', () => {
    const elsewhere = new Set(['p1']);
    const { rerender } = render(<ModuleView {...props} readElsewhere={elsewhere} />);
    expect(screen.getByText('다른 코스에서 읽음')).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toHaveAttribute('aria-checked', 'false');
    rerender(<ModuleView {...props} readElsewhere={elsewhere} readPapers={elsewhere} />);
    expect(screen.queryByText('다른 코스에서 읽음')).toBeNull();
  });

  it('starts the meta line with the category', () => {
    render(<ModuleView {...props} />);
    expect(screen.getByText('필수').closest('.curriculum-paper-meta')).toHaveTextContent('필수 다음 읽을 논문 Vaswani · 2017 · NeurIPS');
  });
});

describe('CourseOutline', () => {
  it('draws finished, partly read and empty weeks, and names an own course as such', () => {
    const modules = [1, 2, 3].map(week => ({ ...module, id: `m${week}`, week }));
    const course: CurriculumCourse = {
      id: 'c', name: 'Mine', university: 'Custom Curriculum', instructor: 'AI Generated', difficulty: 'beginner',
      prerequisites: [], description: '', url: '', total_papers: 3, total_modules: 3, modules,
      reference_courses: [
        { university: 'Stanford', course_code: 'CS224W', course_name: 'Graphs', url: 'https://cs224w.stanford.edu' },
        { university: 'MIT', course_code: '6.S898', course_name: 'Deep Learning', url: 'javascript:alert(1)' },
      ],
    };
    const weeks: Record<string, { read: number; total: number }> = {
      m1: { read: 2, total: 2 }, m2: { read: 1, total: 2 }, m3: { read: 0, total: 0 },
    };
    const { container } = render(<CourseOutline course={course} summary={course} selectedModuleId="m1"
      progress={{ read: 3, total: 4, percent: 75, required: { read: 3, total: 4 } }}
      getModuleProgress={id => weeks[id]} onSelectModule={vi.fn()} />);
    expect(screen.getAllByRole('button')).toHaveLength(3);
    const references = screen.getByText('참고한 강의').nextElementSibling!;
    expect(references).toHaveTextContent('Stanford · CS224W · Graphs ↗MIT · 6.S898 · Deep Learning');
    expect([...references.querySelectorAll('a')].map(link => link.href)).toEqual(['https://cs224w.stanford.edu/']);
    const styles = [...container.querySelectorAll('[style]')].map(element => element.getAttribute('style'));
    expect(styles).toHaveLength(3);
    expect(styles.join()).not.toContain('NaN');
    expect(screen.getByText('직접 만든 코스')).toBeInTheDocument();
    expect(screen.queryByText(/Custom Curriculum/)).toBeNull();
  });
});

describe('CurriculumDetailPanel', () => {
  const panel = {
    paper: module.topics[0].papers[0], week: 1, position: 1, total: 2,
    onClose: vi.fn(), onSearchPaper: vi.fn(), onViewPaper: vi.fn(), onToggleRead: vi.fn(), onNext: vi.fn(),
  };

  it('leads with the paper and goes on after the read mark', () => {
    render(<CurriculumDetailPanel {...panel} />);
    expect(screen.getByText('1주차 · 1/2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '논문 보기' })).toHaveClass('primary');
    expect(screen.getByRole('button', { name: '이 논문으로 질문 작성' })).not.toHaveClass('primary');
    expect(screen.getByRole('button', { name: '이전 논문' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '읽음으로 표시하고 다음 논문' }));
    expect(panel.onToggleRead).toHaveBeenCalledExactlyOnceWith('p1');
    expect(panel.onNext).toHaveBeenCalledOnce();
    expect(panel.onToggleRead.mock.invocationCallOrder[0]).toBeLessThan(panel.onNext.mock.invocationCallOrder[0]);
  });

  it('ignores the second click of a double-click', () => {
    render(<CurriculumDetailPanel {...panel} />);
    fireEvent.click(screen.getByRole('button', { name: '읽음으로 표시하고 다음 논문' }), { detail: 2 });
    expect(panel.onToggleRead).not.toHaveBeenCalled();
  });

  it('takes a read mark back without moving, and ends the module at the next week', () => {
    const onSelect = vi.fn();
    const { rerender } = render(<CurriculumDetailPanel {...panel} read />);
    const unread = screen.getByRole('button', { name: '읽음 표시 취소' });
    expect(unread).not.toHaveAttribute('aria-pressed');
    fireEvent.click(unread);
    expect(panel.onToggleRead).toHaveBeenCalledOnce();
    expect(panel.onNext).not.toHaveBeenCalled();
    rerender(<CurriculumDetailPanel {...panel} onNext={undefined} nextModule={{ week: 2, onSelect }} />);
    expect(screen.getByRole('button', { name: '읽음으로 표시' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '2주차로 이동' }));
    expect(onSelect).toHaveBeenCalledOnce();
  });
});
