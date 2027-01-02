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
