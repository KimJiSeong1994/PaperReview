import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { startProjectThread, type FirstMode } from '../../api/projectDialogue';
import type { Project } from '../../api/researchProjects';
import type { ProjectItems } from './projectSources';
import { LabIcon } from './LabIcon';
import './LabDialogue.css';

const modes = [
  ['auto', '자동', '연구 질문을 함께 다듬거나 관련 논문을 찾아보세요.'],
  ['discuss', '연구 논의', '예를 들어, 이 가설의 대조군과 측정 기준을 같이 정해 줘.'],
  ['search', '논문 검색', '검색할 주제나 키워드를 입력하세요. 예) multilingual retrieval benchmarks'],
] as const;

export default function LabDialogue({ project, history }: { project?: Project; history: ProjectItems['history'] }) {
  const navigate = useNavigate();
  const [message, setMessage] = useState('');
  const [mode, setMode] = useState<FirstMode>('auto');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const question = project?.questions.trim() || project?.goal.trim();
  const historyIds = new Set(project?.entries.filter(link => link.kind === 'history').map(link => link.id));
  const threads = history.filter(item => historyIds.has(item.id));
  const text = message.trim();

  async function submit() {
    if (request.current || !text || text.length > 2000) return;
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setBusy(true);
    try {
      const result = await startProjectThread(project, text, mode, controller.signal);
      if (!controller.signal.aborted) navigate('/c/' + encodeURIComponent(result.id), { state: { run: true } });
    } catch (err) {
      if (controller.signal.aborted) return;
      const response = (err as { response?: { status?: number; data?: { detail?: unknown } } }).response;
      const detail = response?.data?.detail;
      setError(typeof detail === 'string' ? detail : !response
        ? '저장 여부를 확인할 수 없어요. 다시 보내기 전에 내 연구에서 최근 대화를 확인하세요.'
        : '대화를 시작하지 못했습니다. 프로젝트와 로그인 상태를 확인하세요.');
      request.current = null;
      setBusy(false);
    }
  }

  return <section className="lab-talk" aria-label="연구 대화">
    <div className="lt-heading">
      <h2>연구 대화</h2>
      {question && question.length <= 2000 && <button type="button" disabled={!!text || busy}
        onClick={() => { setMessage(question); input.current?.focus(); }}>
        {project?.questions.trim() ? '프로젝트 질문 가져오기' : '연구 목표 가져오기'}
      </button>}
    </div>
    <form onSubmit={e => { e.preventDefault(); void submit(); }}>
      <textarea rows={2} ref={input} value={message} aria-label="연구 질문 입력" disabled={busy}
        placeholder={modes.find(([id]) => id === mode)?.[2]} aria-describedby="lt-notice"
        onChange={event => { setMessage(event.target.value); setError(''); }}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            void submit();
          }
        }} />
      <div className="lt-row">
        <div role="group" aria-label="첫 질문 방식">
          {modes.map(([id, label]) => <button type="button" key={id} disabled={busy} aria-pressed={mode === id}
            onClick={() => { setMode(id); input.current?.focus(); }}>{label}</button>)}
        </div>
        <button className="lt-send" disabled={busy || !text || text.length > 2000} type="submit">
          {busy ? '연결 중…' : project ? '대화 시작' : '프로젝트 만들고 질문'}<LabIcon name="arrow" size={16} />
        </button>
      </div>
    </form>
    <p id="lt-notice">{mode === 'search' ? '첫 질문의 키워드로 논문을 검색합니다.'
      : mode === 'discuss' ? '첫 질문에서는 논문 검색 없이 연구 방향을 논의합니다.' : '질문에 따라 대화하거나 논문을 검색합니다.'}
      {' '}{project ? '이 프로젝트에 대화가 저장됩니다.' : '첫 질문을 새 프로젝트의 연구 질문으로 저장합니다.'}
      {' '}입력한 내용은 AI 답변과 검색에 사용될 수 있습니다.</p>
    {text.length > 2000 && <p role="alert">질문은 2,000자까지 입력할 수 있어요.</p>}
    {error && <p role="alert">{error}</p>}
    {!!threads.length && <div className="lt-recent">
      <strong>이어서 대화</strong>
      <div>{threads.slice(0, 3).map(thread =>
        <Link key={thread.id} to={'/c/' + encodeURIComponent(thread.id)}>{thread.title}<LabIcon name="arrow" size={15} /></Link>)}
      </div>
    </div>}
  </section>;
}
