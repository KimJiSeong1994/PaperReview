import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LandingSections from '../components/LandingSections';
import { copyToClipboard } from '../utils/clipboard';

vi.mock('../utils/clipboard', () => ({
  copyToClipboard: vi.fn(),
}));

function renderSections(locale: 'ko' | 'en') {
  return render(
    <MemoryRouter>
      <LandingSections locale={locale} />
    </MemoryRouter>,
  );
}

describe('LandingSections', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(copyToClipboard).mockResolvedValue();
  });

  it('leads with verifiable evidence and keeps the reviewed journey order', () => {
    const { container } = renderSections('ko');
    const sections = [...container.querySelectorAll<HTMLElement>('.intro-section')];

    expect(sections.map(section => section.id)).toEqual(['outputs', 'workflow', 'faq', 'claude']);
    expect(screen.getByRole('link', { name: '원문 4쪽 · 알고리즘 1 열기 ↗' })).toHaveAttribute(
      'href',
      'https://arxiv.org/pdf/2602.05143v2#page=4',
    );
    expect(screen.getByText(/빠른 리뷰는 핵심 내용을 요약합니다/)).toBeInTheDocument();
    expect(container.querySelector('#workflow')).not.toHaveTextContent('빠른 리뷰는 몇 분');
  });

  it('offers clear next actions after the FAQ', () => {
    const { container } = renderSections('ko');
    const faq = container.querySelector('#faq');
    const nextActions = faq?.querySelector('.landing-next-actions');

    expect(nextActions).not.toBeNull();
    expect(screen.getByRole('link', { name: '내 질문 작성하기' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: '공개 답변 보기' })).toHaveAttribute(
      'href',
      '/samples/graphrag-vs-rag',
    );
  });

  it('discloses Korean destinations and setup requirements in English', () => {
    renderSections('en');

    expect(screen.getByRole('link', { name: 'Read the full evidence review (in Korean) →' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Write a question (Korean interface)' })).toBeInTheDocument();
    expect(screen.getByText(/install uv and Claude Code first/)).toBeInTheDocument();
  });

  it('tells the user when clipboard copying fails', async () => {
    vi.mocked(copyToClipboard).mockRejectedValueOnce(new Error('blocked'));
    renderSections('ko');

    fireEvent.click(screen.getByRole('button', { name: '“집현전 agent 설치해줘” 복사' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '복사하지 못했습니다. 텍스트를 직접 선택해 주세요.',
    );
  });
});
