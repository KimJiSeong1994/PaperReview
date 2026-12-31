import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import EvidenceScope from '../components/conversation/EvidenceScope';
import type { EvidenceScopeBlock, SearchResultsBlock } from '../types';

const search: SearchResultsBlock = {
  type: 'search_results', query: '검색 비교', query_hash: 's', partial: false, degraded: [], total: 4,
  papers: ['Dense retrieval', 'Title only', 'Graph retrieval', 'Earlier study'].map((title, i) => ({
    doc_id: String(i), title, authors: [], abstract: i === 1 ? undefined : 'Abstract',
  })),
};
const scope: EvidenceScopeBlock = {
  type: 'evidence_scope', scope: 'selection', total: 4, paper_indices: [3, 1, 2],
  abstract_indices: [3, 1], full_text_indices: [],
};
const props = { search, cited: [1], onShow: vi.fn(), compare: vi.fn() };
const excerpt = { rank: 3, text: 'Graph retrieval was evaluated on 60 questions.' };

describe('condition excerpts in the answer’s own search scope', () => {
  it('preserves the existing controls on older answers and drops unrelated or empty excerpts', () => {
    const { rerender } = render(<EvidenceScope {...props} />);
    expect(screen.queryByRole('button', { name: '비교 조건' })).toBeNull();
    rerender(<EvidenceScope {...props} scope={scope} />);
    expect(screen.getByText('답변 자료 3/4편')).toBeVisible();
    expect(screen.getByRole('button', { name: '비교표 열기' })).toBeVisible();
    rerender(<EvidenceScope {...props} scope={{ ...scope, condition_excerpts: [
      { rank: 4, text: 'Out of scope' }, { rank: 2, text: 'Title only' }, { rank: 1, text: '  ' },
      { rank: 500, text: 'Invalid' },
    ] }} />);
    expect(screen.queryByRole('button', { name: '비교 조건' })).toBeNull();
  });

  it('groups source sentences in rank selection order and opens the exact paper by keyboard', async () => {
    const user = userEvent.setup();
    const onShow = vi.fn();
    const quoted = '<em>Dense retrieval</em> was the baseline.';
    render(<EvidenceScope {...props} onShow={onShow} scope={{ ...scope, condition_excerpts: [
      { rank: 1, text: quoted }, excerpt, { rank: 3, text: 'The full dataset had 500 questions.' }, excerpt,
    ] }} />);
    const toggle = screen.getByRole('button', { name: '비교 조건' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: '비교 조건 원문' })).toBeNull();
    toggle.focus();
    await user.keyboard('{Enter}');
    const panel = screen.getByRole('region', { name: '비교 조건 원문' });
    expect(toggle).toHaveAttribute('aria-controls', panel.id);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const details = within(panel);
    expect(details.getAllByText(excerpt.text)).toHaveLength(1);
    expect(details.getByText('The full dataset had 500 questions.')).toBeVisible();
    expect(details.getByText(quoted)).toBeVisible();
    expect(panel.querySelector('em')).toBeNull();
    const links = details.getAllByRole('button');
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAccessibleName(/3번.*Graph retrieval/);
    expect(links[1]).toHaveAccessibleName(/1번.*Dense retrieval/);
    links[0].focus();
    await user.keyboard('{Enter}');
    expect(onShow).toHaveBeenCalledExactlyOnceWith(3);
    expect(props.compare).not.toHaveBeenCalled();
    toggle.focus();
    await user.keyboard(' ');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: '비교 조건 원문' })).toBeNull();
  });
});
