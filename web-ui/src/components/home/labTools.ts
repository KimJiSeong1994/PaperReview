import type { ComponentProps } from 'react';
import type { Mark } from './EvidenceArt';
import type { WorkspaceStart } from './ProjectWorkspace';

// The original excerpt stays fixed when the reader changes the working copy.
export const trialRuns: [number, number][] = [[74, 77], [78, 77], [76, 80]];

export type TrialKey = 'sources' | 'notes' | 'claim' | 'plan' | 'review' | 'runs' | 'logic' | 'benchmarks' | 'replay';

export type Tool = {
  id: TrialKey;
  label: string;
  hint: string;
  icon: ComponentProps<typeof Mark>['name'];
  start: WorkspaceStart;
};

export const groups: { title: string; tools: Tool[] }[] = [
  { title: '자료와 근거', tools: [
    { id: 'sources', label: '자료와 질문', hint: '논문과 PDF에서 근거 찾기', icon: 'quote', start: { tab: 0 } },
    { id: 'notes', label: '근거 노트', hint: '원문과 수치를 나란히 비교', icon: 'notebook', start: { tab: 1 } },
    { id: 'claim', label: '가설과 원문 대조', hint: '저장한 원문으로 가설 검토', icon: 'pen', start: { tab: 2, claim: true } },
  ] },
  { title: '실험 설계', tools: [
    { id: 'plan', label: '실험과 판단', hint: '비교 조건과 성공 기준 설정', icon: 'flask', start: { tab: 2 } },
    { id: 'review', label: '설계 제안', hint: '노트의 근거 2건으로 계획 검토', icon: 'spark', start: { tab: 3, panel: 'review' } },
    { id: 'runs', label: '반복 실험', hint: '예측 파일로 임계값 비교', icon: 'refresh', start: { tab: 3, panel: 'runs' } },
  ] },
  { title: '검증과 평가', tools: [
    { id: 'logic', label: '논증 검증', hint: 'Lean으로 전제와 결론 확인', icon: 'check', start: { tab: 3, panel: 'logic' } },
    { id: 'benchmarks', label: '검색 실측', hint: '문서와 질문 파일로 검색 평가', icon: 'grid', start: { tab: 3, panel: 'benchmarks' } },
    { id: 'replay', label: '파일 재평가', hint: '정답과 예측 파일을 다시 대조', icon: 'upload', start: { tab: 3, panel: 'replay' } },
  ] },
];
