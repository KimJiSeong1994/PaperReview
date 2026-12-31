import { MemoryRouter, useLocation } from 'react-router-dom';
import { AxiosError, type AxiosResponse } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from '../App';
import { AuthProvider, useAuth } from '../contexts/AuthContext';
import { verifyToken } from '../api/client';

vi.mock('../api/client', async () => ({
  ...await vi.importActual<typeof import('../api/client')>('../api/client'),
  verifyToken: vi.fn(),
}));
vi.mock('../components/CurriculumPage', () => ({ default: () => <h1>커리큘럼 본문</h1> }));
vi.mock('../components/home/ResearchLibrary', () => ({ default: () => <h1>내 연구 본문</h1> }));
vi.mock('../components/SearchPage', () => ({ default: () => <h1>홈 화면</h1> }));

const rejection = (status?: number) => new AxiosError('x', undefined, undefined, undefined,
  status ? { status } as AxiosResponse : undefined);

function Probe() {
  const { login, logout } = useAuth();
  const { pathname, search } = useLocation();
  return <>
    <output>{pathname + search}</output>
    <button onClick={login}>probe login</button>
    <button onClick={logout}>probe logout</button>
  </>;
}
const open = (path: string) => render(
  <MemoryRouter initialEntries={[path]}><AuthProvider><Probe /><App /></AuthProvider></MemoryRouter>,
);

describe('session and routing', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    });
    vi.mocked(verifyToken).mockReset().mockResolvedValue({ valid: true, username: 'u', role: 'user' });
  });

  it.each([502, 429, undefined])('keeps the session and the page when verification fails with %s', async status => {
    localStorage.setItem('access_token', 't');
    vi.mocked(verifyToken).mockRejectedValue(rejection(status));
    open('/curriculum?course=cs224w');
    expect(await screen.findByText('커리큘럼 본문')).toBeInTheDocument();
    await act(async () => {});
    expect(localStorage.getItem('access_token')).toBe('t');
    expect(screen.getByText('/curriculum?course=cs224w')).toBeInTheDocument();
  });

  it('ends a rejected session but keeps the address, and signing in opens that page', async () => {
    localStorage.setItem('access_token', 'expired');
    vi.mocked(verifyToken).mockRejectedValue(rejection(401));
    open('/curriculum?course=cs224w');
    expect(await screen.findByRole('heading', { name: '로그인하면 이어서 볼 수 있어요' })).toBeInTheDocument();
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(localStorage.getItem('access_token')).toBeNull();
    fireEvent.click(screen.getByText('probe login'));
    expect(await screen.findByText('커리큘럼 본문')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('/curriculum?course=cs224w')).toBeInTheDocument();
  });

  it('goes home on sign-out without asking to sign in again', async () => {
    localStorage.setItem('access_token', 't');
    open('/curriculum');
    await screen.findByText('커리큘럼 본문');
    fireEvent.click(screen.getByText('probe logout'));
    expect(await screen.findByText('홈 화면')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the library at the address with a trailing slash too', async () => {
    localStorage.setItem('access_token', 't');
    open('/mypage/?library=history');
    expect(await screen.findByText('내 연구 본문')).toBeInTheDocument();
  });

  it('says an unknown address does not exist and titles each page', async () => {
    const page = open('/no-such-page');
    expect(await screen.findByRole('heading', { name: '페이지를 찾을 수 없어요' })).toBeInTheDocument();
    expect(document.querySelector('meta[name=robots]')).toHaveAttribute('content', 'noindex,follow');
    page.unmount();
    localStorage.setItem('access_token', 't');
    open('/curriculum');
    await waitFor(() => expect(document.title).toBe('커리큘럼 | 집현전'));
  });
});
