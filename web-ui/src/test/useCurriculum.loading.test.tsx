import type { PropsWithChildren } from 'react';
import { act, renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteCurriculum, fetchCurricula, fetchCurriculumDetail, fetchCurriculumProgress, forkCurriculum } from '../api/client';
import { useCurriculum } from '../hooks/useCurriculum';

vi.mock('../api/client', async () => ({
  ...await vi.importActual<typeof import('../api/client')>('../api/client'),
  fetchCurricula: vi.fn(), fetchCurriculumDetail: vi.fn(), fetchCurriculumProgress: vi.fn(), forkCurriculum: vi.fn(), deleteCurriculum: vi.fn(),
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
});
