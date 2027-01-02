import type { PropsWithChildren } from 'react';
import { act, renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteCurriculum, generateCurriculumStream, fetchCurricula, fetchCurriculumDetail, fetchCurriculumProgress, forkCurriculum, updateCurriculumProgress } from '../api/client';
import { useCurriculum } from '../hooks/useCurriculum';

vi.mock('../api/client', async () => ({
  ...await vi.importActual<typeof import('../api/client')>('../api/client'),
  fetchCurricula: vi.fn(), fetchCurriculumDetail: vi.fn(), fetchCurriculumProgress: vi.fn(), forkCurriculum: vi.fn(), deleteCurriculum: vi.fn(),
  updateCurriculumProgress: vi.fn(), generateCurriculumStream: vi.fn(),
}));

const wrapper = ({ children }: PropsWithChildren) => <MemoryRouter>{children}</MemoryRouter>;

describe('useCurriculum loading', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('keeps the initial loading state until the first course request settles', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof fetchCurricula>>) => void;
    vi.mocked(fetchCurricula).mockReturnValue(new Promise(done => { resolve = done; }));
    const { result } = renderHook(() => useCurriculum(), { wrapper });

    expect(result.current.loadingCourses).toBe(true);
    await act(async () => { resolve({ curricula: [] }); });
    expect(result.current.loadingCourses).toBe(false);
  });

  it('reports a copy and a deletion as done even when the list cannot be refreshed', async () => {
    const mine = { id: 'mine', name: 'mine' };
    vi.mocked(fetchCurricula).mockResolvedValueOnce({ curricula: [mine] } as never).mockRejectedValue(new Error('503'));
    vi.mocked(forkCurriculum).mockResolvedValue({ success: true, course_id: 'copy', forked_from: 'pre' });
    vi.mocked(deleteCurriculum).mockResolvedValue({ success: true, deleted: 'mine' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => useCurriculum(), { wrapper });
    await act(async () => {});
    await act(async () => { expect(await result.current.handleFork('pre')).toBe('copy'); });
    expect(result.current.notice).toBe('내 커리큘럼에 복사했습니다.');
    await act(async () => { expect(await result.current.handleDelete('mine')).toBe(true); });
    expect(result.current.notice).toBe('커리큘럼을 삭제했습니다.');
    expect(result.current.courses).toEqual([]);
  });

  it("follows the module it is given and never shows one course's read marks on another", async () => {
    vi.stubGlobal('localStorage', { getItem: () => 't' });
    vi.mocked(fetchCurricula).mockResolvedValue({ curricula: [] });
    vi.mocked(fetchCurriculumDetail).mockImplementation(async (id: string) => ({
      id, name: id, modules: [{ id: 'm1', topics: [] }, { id: 'm2', topics: [] }],
    }) as never);
    let arrive!: (value: { read_papers: string[] }) => void;
    vi.mocked(fetchCurriculumProgress).mockResolvedValueOnce({ read_papers: ['a1'] } as never)
      .mockReturnValue(new Promise(done => { arrive = done; }) as never);
    const { result, rerender } = renderHook(({ module }) => useCurriculum(module), { wrapper, initialProps: { module: 'm2' } });
    await act(async () => { await result.current.handleSelectCourse('a'); });
    expect(result.current.selectedModuleId).toBe('m2');
    rerender({ module: 'no-such-module' });
    expect(result.current.selectedModuleId).toBe('m1');
    expect([...result.current.readPapers]).toEqual(['a1']);
    await act(async () => { void result.current.handleSelectCourse('b'); });
    expect(result.current.courseDetail?.id).toBe('a'); // b appears only together with its own marks
    await act(async () => { void result.current.handleSelectCourse('a'); }); // back before b arrived
    expect(fetchCurriculumDetail).toHaveBeenCalledTimes(2);
    expect(result.current.loadingCourse).toBe(false);
    await act(async () => { void result.current.handleSelectCourse('b'); });
    await act(async () => arrive({ read_papers: ['b1'] }));
    expect(result.current.courseDetail?.id).toBe('b');
    expect([...result.current.readPapers]).toEqual(['b1']);
  });

  it('says it is loading again while a failed list is retried', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(fetchCurricula).mockReset().mockRejectedValueOnce(new Error('503')).mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useCurriculum(), { wrapper });
    await act(async () => {});
    expect(result.current.coursesError).toBe(true);
    act(() => result.current.retryCourses());
    expect(result.current).toMatchObject({ coursesError: false, loadingCourses: true });
  });

  it('undoes a read mark whose save fails while another course is loading, and ignores an older load', async () => {
    vi.stubGlobal('localStorage', { getItem: () => 't' });
    vi.mocked(fetchCurricula).mockReset().mockResolvedValue({ curricula: [] });
    const replies: (() => void)[] = [];
    vi.mocked(fetchCurriculumDetail).mockReset().mockImplementation(id => new Promise(done => {
      replies.push(() => done({ id, name: id, modules: [{ id: 'm', topics: [] }] } as never));
    }));
    vi.mocked(fetchCurriculumProgress).mockReset().mockResolvedValue({ read_papers: [] } as never);
    const { result } = renderHook(() => useCurriculum(), { wrapper });
    await act(async () => { void result.current.handleSelectCourse('a'); });
    act(() => result.current.handleCloseCourse());
    await act(async () => { void result.current.handleSelectCourse('a'); });
    await act(async () => replies[1]());
    let fail!: (reason: Error) => void;
    vi.mocked(updateCurriculumProgress).mockResolvedValueOnce({} as never).mockReturnValue(new Promise((_, no) => { fail = no; }));
    await act(async () => result.current.handleToggleRead('kept'));
    await act(async () => replies[0]()); // the first request for the same course, arriving last
    expect([...result.current.readPapers]).toEqual(['kept']);

    act(() => result.current.handleToggleRead('lost'));
    await act(async () => { void result.current.handleSelectCourse('b'); });
    await act(async () => fail(new Error('offline')));
    expect(result.current.notice).toContain('이전 상태로 되돌렸습니다');
    await act(async () => { void result.current.handleSelectCourse('a'); });
    expect([...result.current.readPapers]).toEqual(['kept']);
  });

  it('counts a read mark on the course card at once and takes it back when the save fails elsewhere', async () => {
    const stored = new Map([['access_token', 't'], ['username', 'reader']]);
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
    vi.mocked(fetchCurricula).mockReset().mockResolvedValue({ curricula: [{ id: 'a', read_count: 1, required_read: 1 }, { id: 'b', read_count: 4 }, { id: 'c' }] } as never);
    const papers = [{ id: 'p1', category: 'required' }, { id: 'p2', category: 'required' }, { id: 'p3', category: 'optional' }];
    vi.mocked(fetchCurriculumDetail).mockReset().mockImplementation(async id => ({
      id, name: id, modules: [{ id: 'm', topics: [{ papers }, { papers: papers.slice(0, 1) }] }],
    }) as never);
    vi.mocked(fetchCurriculumProgress).mockReset().mockResolvedValue({ read_papers: ['p1'] } as never);
    let fail!: (reason: Error) => void;
    vi.mocked(updateCurriculumProgress).mockReset().mockReturnValueOnce(new Promise((_, no) => { fail = no; })).mockResolvedValue({} as never);
    const { result } = renderHook(() => useCurriculum(), { wrapper });
    await act(async () => { await result.current.handleSelectCourse('a'); });
    expect(result.current.progressStats).toMatchObject({ read: 1, total: 3, required: { read: 1, total: 2 } });
    const counts = () => result.current.courses.map(item => item.read_count);

    act(() => result.current.handleToggleRead('p2'));
    expect(counts()).toEqual([2, 4, undefined]);
    expect(result.current.courses[0].required_read).toBe(2);
    expect(stored.get('curriculum.location.reader')).toBe('a');
    await act(async () => { await result.current.handleSelectCourse('b'); });
    await act(async () => result.current.handleToggleRead('p2')); // the same paper in another course
    expect(counts()).toEqual([2, 5, undefined]);
    await act(async () => fail(new Error('offline')));
    expect(counts()).toEqual([1, 5, undefined]);
    expect(result.current.courses[0].required_read).toBe(1);
    expect([...result.current.readPapers]).toEqual(['p1', 'p2']);
  });

  it('stops a running build and keeps the form open with a line about it', async () => {
    vi.mocked(fetchCurricula).mockReset().mockResolvedValue({ curricula: [] });
    let signal: AbortSignal | undefined;
    vi.mocked(generateCurriculumStream).mockImplementation((_input, _progress, _done, _error, given) => {
      signal = given;
      return new Promise((_, no) => given?.addEventListener('abort', () => no(new Error('aborted'))));
    });
    const { result } = renderHook(() => useCurriculum(), { wrapper });
    await act(async () => { void result.current.handleGenerate('GNN', 'beginner', 3); });
    expect(result.current.generating).toBe(true);
    expect(fetchCurricula).toHaveBeenCalledTimes(1);
    await act(async () => result.current.cancelGenerate());
    expect(fetchCurricula).toHaveBeenCalledTimes(2); // the server may have saved it anyway
    expect(signal?.aborted).toBe(true);
    expect(result.current.generating).toBe(false);
    expect(result.current.generateProgress).toMatchObject({ step: -1, message: '만들기를 중단했습니다.' });
  });
});
