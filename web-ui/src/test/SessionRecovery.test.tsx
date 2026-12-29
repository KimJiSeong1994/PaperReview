import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { verifyToken } from '../api/client';
import { AuthProvider } from '../contexts/AuthContext';

vi.mock('../api/client', () => ({ verifyToken: vi.fn() }));
vi.mock('../components/LoginPage', () => ({
  default: ({ onLoginSuccess, onClose }: { onLoginSuccess: () => void; onClose: () => void }) => (
    <div role="dialog">
      <button onClick={onLoginSuccess}>인증 완료</button>
      <button onClick={onClose}>닫기</button>
    </div>
  ),
}));
vi.mock('../components/AnalyticsConsentBanner', () => ({ default: () => null }));
vi.mock('../components/SiteFooter', () => ({ default: () => null }));
vi.mock('../components/conversation/ConversationPage', () => ({ default: () => <p>내 대화</p> }));
vi.mock('../components/MyPage', () => ({ default: () => <p>내 보관함</p> }));
vi.mock('../components/CurriculumPage', () => ({ default: () => <p>내 강의</p> }));
vi.mock('../components/SearchPage', () => ({ default: () => <p>홈</p> }));

function CurrentUrl() {
  const { pathname, search, hash } = useLocation();
  return <output data-testid="url">{pathname}{search}{hash}</output>;
}

function renderAt(path: string) {
  render(<MemoryRouter initialEntries={[path]}><AuthProvider><App /><CurrentUrl /></AuthProvider></MemoryRouter>);
}

describe('protected route recovery', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', window.sessionStorage);
    localStorage.clear();
    vi.mocked(verifyToken).mockReset().mockResolvedValue({ username: 'alice', valid: true, role: 'user' });
  });
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it.each([
    ['/c/c0?paper=2#source', '내 대화'],
    ['/mypage?bookmark=b0', '내 보관함'],
    ['/curriculum?course=cs224n&module=4', '내 강의'],
  ])('preserves the link while signing in at %s', async (path, page) => {
    renderAt(path);
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.queryByText(page)).toBeNull();
    fireEvent.click(screen.getByText('닫기'));
    expect(screen.getByTestId('url')).toHaveTextContent(path);
    fireEvent.click(screen.getByRole('button', { name: '로그인' }));
    fireEvent.click(screen.getByText('인증 완료'));
    expect(await screen.findByText(page)).toBeTruthy();
    expect(screen.getByTestId('url')).toHaveTextContent(path);
  });

  it('keeps the account on a temporary verification failure and offers a retry', async () => {
    localStorage.setItem('access_token', 'tok');
    vi.mocked(verifyToken).mockRejectedValueOnce({ response: { status: 503 } });
    renderAt('/c/c0');
    expect(await screen.findByText('내 대화')).toBeTruthy();
    expect(localStorage.getItem('access_token')).toBe('tok');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: '다시 확인' }));
    await waitFor(() => expect(verifyToken).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: '다시 확인' })).toBeNull();
  });

  it('returns to the same URL after the session expires and clears only invalid credentials', async () => {
    localStorage.setItem('access_token', 'tok');
    vi.mocked(verifyToken).mockRejectedValueOnce({ response: { status: 401 } });
    renderAt('/c/c0');
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(localStorage.getItem('access_token')).toBeNull();
    expect(screen.getByTestId('url')).toHaveTextContent('/c/c0');
    await act(async () => fireEvent.click(screen.getByText('인증 완료')));
    expect(await screen.findByText('내 대화')).toBeTruthy();
  });
});
