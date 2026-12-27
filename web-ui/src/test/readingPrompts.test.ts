import { describe, expect, it } from 'vitest';
import type { Paper } from '../types';
import { paperLabel, readingPrompt, readingSummary } from '../components/conversation/readingPrompts';

const paper = (title: string, abstract = '', extra: Partial<Paper> = {}): Paper => ({
  doc_id: title,
  title,
  abstract,
  authors: [],
  ...extra,
});

describe('paperLabel', () => {
  it('keeps a named method prefix and removes query-echo title words', () => {
    expect(paperLabel(paper('Relink: Constructing Query-Driven Evidence Graph On-the-Fly for GraphRAG'))).toBe('Relink');
    expect(paperLabel(paper('A Study of Retrieval Augmented Generation Systems'), ['retrieval', 'augmented', 'generation']))
      .toBe('Study Systems');
  });

  it('uses meaningful compact categories only when the source has supporting signals', () => {
    expect(paperLabel(paper(
      'How Significant Are the Real Performance Gains?',
      'We propose an unbiased evaluation framework and analyze evaluation bias in performance claims.',
    ))).toBe('성능 검증');
    expect(paperLabel(paper(
      'Empowering GraphRAG with Knowledge Filtering and Integration',
      'Filtering noisy irrelevant information removes distractor facts.',
    ))).toBe('지식 필터링');
  });
});

describe('readingPrompt', () => {
  it('grounds evaluation and filtering questions in multiple abstract signals', () => {
    expect(readingPrompt(paper(
      'How Significant Are the Real Performance Gains?',
      'Our evaluation framework identifies unrelated questions and evaluation biases that lead to wrong performance conclusions.',
    ), '성능이 정말 좋아졌어?')).toEqual({
      question: '성능 향상을 어떻게 검증할까?',
      hint: '질문 구성과 평가 편향이 성능 비교에 미치는 영향을 살펴봅니다.',
    });

    expect(readingPrompt(paper(
      'Empowering GraphRAG with Knowledge Filtering and Integration',
      'We filter noisy irrelevant information and combine external knowledge with the model intrinsic reasoning.',
    ), '무엇을 더 읽을까?')).toEqual({
      question: '검색 잡음을 어떻게 줄일까?',
      hint: '불필요한 지식을 걸러내고, 검색 근거와 모델의 자체 추론을 결합하는 방법을 다룹니다.',
    });
  });

  it('falls back to a transparent reading question without inventing a connection', () => {
    expect(readingPrompt(paper('Novel Method for Documents', 'We introduce a method.'), '관련 논문')).toEqual({
      question: '이 논문은 무엇을 해결할까?',
      hint: '제목과 초록에서 문제 설정, 제안 방법, 평가 범위를 확인합니다.',
    });
  });
});

describe('readingSummary', () => {
  it('prefers an existing Korean summary and safely summarizes supported English evidence', () => {
    expect(readingSummary(paper('T', '', { summary: '이미 제공된 한국어 설명입니다. 다음 문장입니다.' })))
      .toBe('이미 제공된 한국어 설명입니다.');
    expect(readingSummary(paper(
      'Relink: Evidence Graph',
      'The query-driven method constructs an evidence graph on-the-fly.',
    ))).toBe('질문에 맞춰 필요한 근거를 골라 그래프로 연결하는 방법을 살펴봅니다.');
  });

  it('does not translate unsupported English claims', () => {
    expect(readingSummary(paper('Unfamiliar Study', 'This paper introduces a system.')))
      .toBe('제목과 초록에서 문제 설정, 제안 방법, 평가 범위를 확인합니다.');
  });
});
