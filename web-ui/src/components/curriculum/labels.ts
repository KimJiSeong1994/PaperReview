import type { CurriculumGenerateProgress } from '../../api/client';
import type { CurriculumSummary } from './types';

// The API speaks in enum values; the screen should not.
export const CATEGORY_LABEL: Record<string, string> = {
  required: '필수',
  optional: '선택',
  supplementary: '보충',
};

export const DIFFICULTY_LABEL: Record<string, string> = {
  beginner: '입문',
  intermediate: '중급',
  advanced: '고급',
};

/** Where a course comes from: a generated course's university and instructor are placeholders. */
export function courseSource({ is_preset, forked_from, university, instructor }: CurriculumSummary) {
  if (is_preset) return [university, instructor].filter(Boolean).join(' · ');
  return forked_from ? '복사한 코스' : '직접 만든 코스';
}

/** "1월 2일" on the reader's own clock, with the year when it is not this one. Empty without a usable date. */
export function dateLabel(iso = '') {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const day = `${date.getMonth() + 1}월 ${date.getDate()}일`;
  return date.getFullYear() === new Date().getFullYear() ? day : `${date.getFullYear()}년 ${day}`;
}

const STEPS: Record<string, string> = {
  structure: '구조 설계', search: '논문 검색', assembly: '커리큘럼 구성', review: '품질 검토와 다듬기',
};

/** How far a course being made has come. */
export function buildState({ step, step_name, progress }: CurriculumGenerateProgress) {
  return {
    text: `${step > 0 ? `${Math.min(step, 4)}/4단계 · ` : ''}${STEPS[step_name] ?? '준비 중'}`,
    percent: Math.max(0, Math.min(100, Math.round((step - 1) * 25 + progress / 4))),
  };
}
