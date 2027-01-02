import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { CurriculumGenerateProgress } from '../../api/client';
import { useModalDialog } from '../home/useModalDialog';

export interface GenerateOptions { learning_goals?: string; paper_preference?: string }

interface GenerateDialogProps {
  generating: boolean;
  progress: CurriculumGenerateProgress | null;
  onGenerate: (topic: string, difficulty: string, modules: number, options: GenerateOptions) => Promise<void>;
  onCancel: () => void;
  onClose: () => void;
}

const STEPS: Record<string, string> = {
  structure: '구조 설계', search: '논문 검색', assembly: '커리큘럼 구성', review: '품질 검토와 다듬기',
};

/** Asks for a topic, then shows the four build steps. Closes by itself when the course is ready. */
export default function GenerateDialog({ generating, progress, onGenerate, onCancel, onClose }: GenerateDialogProps) {
  const modal = useModalDialog();
  const [topic, setTopic] = useState('');
  const [difficulty, setDifficulty] = useState('intermediate');
  const [modules, setModules] = useState(5);
  const [goals, setGoals] = useState('');
  const [preference, setPreference] = useState('balanced');
  const started = useRef(false);
  const [stale] = useState(progress); // left over from before this dialog was opened

  // The hook clears the progress on success and leaves step -1 behind on failure.
  useEffect(() => {
    if (generating) started.current = true;
    else if (started.current) {
      started.current = false;
      if (!progress) onClose();
      // The pressed button is gone with the progress view.
      else modal.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    }
  }, [generating, progress, onClose, modal]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!topic.trim() || generating) return;
    void onGenerate(topic.trim(), difficulty, Math.min(10, Math.max(2, modules || 5)), {
      ...(goals.trim() && { learning_goals: goals.trim() }),
      ...(preference !== 'balanced' && { paper_preference: preference }),
    });
  };
  const failed = !generating && progress?.step === -1 && progress !== stale;
  const percent = progress ? Math.max(0, Math.min(100, Math.round((progress.step - 1) * 25 + progress.progress / 4))) : 0;

  return (
    <dialog ref={modal} className="thread-dialog curriculum-generate" aria-labelledby="generate-title"
      onCancel={event => { event.preventDefault(); if (!generating) onClose(); }}>
      <header>
        <h2 id="generate-title">커리큘럼 만들기</h2>
        <button type="button" aria-label="닫기" disabled={generating} onClick={onClose}>×</button>
      </header>
      {generating && progress ? (
        <div className="curriculum-generate-progress">
          <p role="status">{progress.step > 0 && `${Math.min(progress.step, 4)}/4단계 · `}{STEPS[progress.step_name] ?? '준비 중'}</p>
          <progress max={100} value={percent} aria-label="만들기 진행률" />
          <p>{progress.message}</p>
          {progress.detail?.modules && <ul>{progress.detail.modules.map((item: string, index: number) => <li key={index}>{item}</li>)}</ul>}
          {progress.detail?.reference_courses && (
            <>
              <p>참고한 강의</p>
              <ul>{progress.detail.reference_courses.map((item: { university: string; course_code: string; course_name: string }, index: number) =>
                <li key={index}>{item.university} {item.course_code}: {item.course_name}</li>)}</ul>
            </>
          )}
          <p>이 화면을 떠나면 만들기가 중단됩니다.</p>
          <button type="button" onClick={() => {
            if (window.confirm('커리큘럼 만들기를 중단할까요?')) onCancel();
          }}>만들기 중단</button>
        </div>
      ) : (
        <form onSubmit={submit}>
          {failed && <p role="alert">{progress.message}</p>}
          <label>주제
            <input value={topic} placeholder="예: 강화학습, 그래프 신경망" data-autofocus onChange={e => setTopic(e.target.value)} />
          </label>
          <label>난이도
            <select value={difficulty} onChange={e => setDifficulty(e.target.value)}>
              <option value="beginner">입문</option>
              <option value="intermediate">중급</option>
              <option value="advanced">고급</option>
            </select>
          </label>
          <label>모듈 수 (2~10개)
            <input type="number" min={2} max={10} value={modules} onChange={e => setModules(Number(e.target.value))} />
          </label>
          <details>
            <summary>고급 옵션</summary>
            <label>학습 목표 (선택)
              <textarea rows={2} value={goals} placeholder="예: GNN 구조를 이해하고 PyTorch로 구현하기" onChange={e => setGoals(e.target.value)} />
            </label>
            <label>논문 선호
              <select value={preference} onChange={e => setPreference(e.target.value)}>
                <option value="balanced">균형 (기본)</option>
                <option value="survey_heavy">서베이·튜토리얼 위주</option>
                <option value="cutting_edge">최신 연구 (2022년 이후)</option>
              </select>
            </label>
          </details>
          <p>만드는 동안에는 이 화면에 머물러 주세요. 다른 화면으로 가면 만들기가 중단됩니다.</p>
          <button type="submit" disabled={!topic.trim()}>만들기</button>
        </form>
      )}
    </dialog>
  );
}
