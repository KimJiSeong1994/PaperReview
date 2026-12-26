import type { PropsWithChildren } from 'react';
import { act, renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { fetchCurricula } from '../api/client';
import { useCurriculum } from '../hooks/useCurriculum';

vi.mock('../api/client', async () => ({
  ...await vi.importActual<typeof import('../api/client')>('../api/client'),
  fetchCurricula: vi.fn(),
}));

const wrapper = ({ children }: PropsWithChildren) => <MemoryRouter>{children}</MemoryRouter>;

describe('useCurriculum loading', () => {
  it('keeps the initial loading state until the first course request settles', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof fetchCurricula>>) => void;
    vi.mocked(fetchCurricula).mockReturnValue(new Promise(done => { resolve = done; }));
    const { result } = renderHook(() => useCurriculum(), { wrapper });

    expect(result.current.loadingCourses).toBe(true);
    await act(async () => { resolve({ curricula: [] }); });
    expect(result.current.loadingCourses).toBe(false);
  });
});
