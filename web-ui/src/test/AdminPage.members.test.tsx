import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import AdminPage from '../components/AdminPage';

const members = vi.hoisted(() => vi.fn(({ days }: { days: number }) => <div data-testid="members-workspace">회원 {days}일</div>));
vi.mock('../components/AdminMembersWorkspace', () => ({ default: members }));
vi.mock('../components/AdminOverviewTab', () => ({ default: () => <div data-testid="overview" /> }));
vi.mock('../components/AdminConversationsTab', () => ({ default: () => <div /> }));
vi.mock('../components/AdminVisitsReport', () => ({ default: () => <div /> }));
vi.mock('../components/AdminContentTab', () => ({ default: () => <div /> }));
vi.mock('../components/AdminSystemTab', () => ({ default: () => <div /> }));

describe('AdminPage member workspace integration', () => {
  it('keeps the six Korean destinations and loads members only when selected', async () => {
    render(<MemoryRouter initialEntries={['/admin']}><AdminPage /></MemoryRouter>);
    expect(await screen.findByTestId('overview')).toBeInTheDocument();
    for (const label of ['대시보드', '대화', '성장', '회원', '콘텐츠', '시스템']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(members).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '회원' }));
    expect(await screen.findByTestId('members-workspace')).toHaveTextContent('회원 7일');
    expect(screen.queryByRole('button', { name: '새로고침' })).not.toBeInTheDocument();
  });
});
