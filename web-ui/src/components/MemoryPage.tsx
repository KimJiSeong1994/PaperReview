import { useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import axios from 'axios';
import {
  fetchSoul, forgetAllMemories, forgetConversationMemories, forgetMemory, saveSettings, saveUserMd,
  type Memory, type Soul,
} from '../api/memory';
import HomeSidebar from './home/HomeSidebar';
import { relativeLabel } from './home/homeTime';
import { saveProjectMarkdown } from './home/projectExport';
import { useModalDialog } from './home/useModalDialog';
import './MemoryPage.css';

const KIND_LABEL: Record<string, string> = {
  preference: '선호', topic: '관심 주제', paper: '논문', fact: '사실', research: '연구 내용', interest: '관심 분야',
};

interface Deletion {
  message: string;
  button: string;
  run: () => Promise<void>;
}

/** Newest first, grouped by the conversation each memory was learned in. */
function bySource(memories: Memory[]) {
  const groups = new Map<string, Memory[]>();
  for (const memory of [...memories].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))) {
    const source = memory.source_conversation_id ?? '';
    const group = groups.get(source);
    if (group) group.push(memory);
    else groups.set(source, [memory]);
  }
  return [...groups];
}

function ConfirmDialog({ deletion, onClose, onDone }: { deletion: Deletion; onClose: () => void; onDone: () => Promise<void> }) {
  const modal = useModalDialog();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const confirm = async (event: MouseEvent) => {
    // The second click of a double-click is not a decision to delete for good.
    if (event.detail > 1 || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await deletion.run();
    } catch {
      setBusy(false);
      setFailed(true);
      return;
    }
    await onDone();
  };

  return (
    <dialog ref={modal} className="thread-dialog memory-confirm" aria-labelledby="memory-confirm-message"
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
      {failed && <p role="alert">지우지 못했어요. 잠시 후 다시 시도해 주세요.</p>}
      <section>
        <p id="memory-confirm-message">{deletion.message}</p>
        <button type="button" data-autofocus disabled={busy} onClick={onClose}>취소</button>
        <button type="button" className="thread-delete" disabled={busy} onClick={confirm}>{deletion.button}</button>
      </section>
    </dialog>
  );
}

export default function MemoryPage() {
  const navigate = useNavigate();
  const [soul, setSoul] = useState<Soul | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // null: the field shows the stored text. A string is the reader's unsaved edit.
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [notice, setNotice] = useState('');
  const [deletion, setDeletion] = useState<Deletion | null>(null);
  // The switch position being saved; null when none is.
  const [switching, setSwitching] = useState<boolean | null>(null);
  const [switchFailed, setSwitchFailed] = useState(false);
  const learnBox = useRef<HTMLInputElement>(null);
  const focusSwitch = useRef(false);
  const request = useRef(0);
  const main = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterDelete = useRef(false);

  const load = useCallback(() => {
    const mine = ++request.current;
    return fetchSoul().then(
      next => { if (mine === request.current) { setSoul(next); setLoadFailed(false); } },
      // Never leave deleted or outdated memories on screen as if they were current.
      () => { if (mine === request.current) { setSoul(null); setLoadFailed(true); } },
    );
  }, []);
  useEffect(() => { void load(); }, [load]);

  // After the dialog has closed, so it cannot take the focus back.
  useEffect(() => {
    if (deletion || !focusAfterDelete.current) return;
    focusAfterDelete.current = false;
    (heading.current ?? main.current)?.focus();
  }, [deletion]);

  // A browser drops the focus of a control that gets disabled; give it back to keyboard users.
  useEffect(() => {
    if (switching !== null || !focusSwitch.current) return;
    focusSwitch.current = false;
    if (document.activeElement === document.body) learnBox.current?.focus();
  }, [switching]);

  const toggleLearning = async (autoLearn: boolean) => {
    focusSwitch.current = document.activeElement === learnBox.current;
    setSwitching(autoLearn);
    setSwitchFailed(false);
    setNotice('');
    try {
      const settings = await saveSettings(autoLearn);
      setSoul(current => current && { ...current, settings });
      setNotice('저장했어요.');
    } catch {
      setSwitchFailed(true);
      // A lost response can mean the change was applied: show what the server has.
      // Not load(): a failure here must leave the page as it is.
      const mine = ++request.current;
      await fetchSoul().then(next => { if (mine === request.current && next.settings) setSoul(next); }, () => {});
    } finally {
      setSwitching(null);
    }
  };

  const ask = (next: Deletion) => { setNotice(''); setDeletion(next); };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (draft === null || saving) return;
    setSaving(true);
    setSaveFailed(false);
    setNotice('');
    try {
      const stored = await saveUserMd(draft);
      setSoul(current => current && { ...current, user_md: stored });
      setDraft(null);
      setNotice(stored !== draft && /[<>]/.test(draft) ? '저장했어요. <와 >는 저장되지 않아요.' : '저장했어요.');
      await load(); // the download text includes what was just saved
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const text = draft ?? soul?.user_md ?? '';
  const count = soul?.memories.length ?? 0;

  return (
    <div className="home-shell">
      <HomeSidebar onNew={() => navigate('/')} onAsk={researchDraft => navigate('/', { state: { researchDraft } })} />
      <main ref={main} id="main" tabIndex={-1} className="ws-page memory-page" aria-label="내 기억">
        <div className="ws-page-top"><h1>내 기억</h1></div>
        <div className="memory-body">
          <p className="memory-notice" role="status">{notice}</p>
          {loadFailed ? (
            <div role="alert">
              <p>기억을 불러오지 못했어요.</p>
              <button type="button" onClick={() => { setLoadFailed(false); void load(); }}>다시 시도</button>
            </div>
          ) : !soul ? (
            <p role="status">기억을 불러오는 중…</p>
          ) : <>
            {soul.settings && (
              <section aria-labelledby="memory-settings">
                <h2 id="memory-settings">설정</h2>
                <label className="memory-switch">
                  {/* Also locked while USER.md saves: its reload could bring back the old position. */}
                  <input ref={learnBox} type="checkbox" aria-describedby="memory-switch-help"
                    checked={switching ?? soul.settings.auto_learn} disabled={switching !== null || saving}
                    onChange={event => void toggleLearning(event.target.checked)} />
                  자동 학습
                </label>
                <p id="memory-switch-help">끄면 대화에서 새로 기억하지 않아요. 이미 있는 기억은 답변에 계속 쓰여요. 쓰지 않게 하려면 지워 주세요. 대화 내용은 답변을 만들기 위해 지금처럼 AI 모델로 전달돼요.</p>
                {soul.settings.updated_at && (
                  <small>
                    마지막 변경:{' '}
                    <time dateTime={soul.settings.updated_at} title={new Date(soul.settings.updated_at).toLocaleString('ko-KR')}>
                      {relativeLabel(soul.settings.updated_at)}
                    </time>
                  </small>
                )}
                {switchFailed && <p role="alert">저장하지 못했어요. 잠시 후 다시 시도해 주세요.</p>}
              </section>
            )}
            <section aria-labelledby="memory-user">
              <h2 id="memory-user">내 소개(USER.md)</h2>
              <form onSubmit={save}>
                <textarea aria-labelledby="memory-user" rows={6} maxLength={2000} value={text} readOnly={saving}
                  onChange={event => setDraft(event.target.value)} />
                {saveFailed && <p role="alert">저장하지 못했어요. 잠시 후 다시 시도해 주세요.</p>}
                <div className="memory-row">
                  <span>{text.length.toLocaleString('ko-KR')} / 2,000</span>
                  <button type="submit" className="memory-primary" disabled={saving || switching !== null || draft === null}>저장</button>
                </div>
              </form>
            </section>

            <section aria-labelledby="memory-list">
              <h2 id="memory-list" ref={heading} tabIndex={-1}>기억한 것(MEMORY.md)</h2>
              <p>대화에서 직접 한 말, 검색한 주제, 대화에서 열거나 리뷰한 논문을 기억해요. 프로젝트 대화는 기억하지 않고, 대화에서 내 PDF를 쓰면 그때부터 기억하지 않아요. 기억한 관심 분야는 대화에서 논문 추천을 요청할 때 검색어로 쓰여요.</p>
              <p>기억을 지워도 그 말을 한 대화와, 검색으로 저장된 논문에 남은 검색어는 지워지지 않아요. 대화는 대화 목록에서 지울 수 있어요.</p>
              <div className="memory-row">
                <span>{count}건</span>
                <button type="button" onClick={() => saveProjectMarkdown(soul.markdown, '집현전-내-기억.txt')}>내려받기</button>
              </div>
              {count === 0 && (
                <p>{soul.settings?.auto_learn === false
                  ? '기억한 것이 없어요. 자동 학습이 꺼져 있어요.'
                  : '아직 기억한 것이 없어요. 대화하면 여기에 쌓여요.'}</p>
              )}
              {bySource(soul.memories).map(([source, memories], index) => (
                <div className="memory-group" key={source}>
                  <div className="memory-row">
                    <h3 id={`memory-source-${index}`}>
                      {source
                        ? <Link to={`/c/${encodeURIComponent(source)}`}>{memories[0].source_title || '제목을 확인할 수 없는 대화'}</Link>
                        : '출처 대화 없음'}
                    </h3>
                    {source && (
                      <button type="button" aria-describedby={`memory-source-${index}`} disabled={switching !== null} onClick={() => ask({
                        message: `이 대화에서 기억한 ${memories.length}건을 지울까요? 대화는 그대로 남고, 이 대화를 이어 가면 새로 기억할 수 있어요.`,
                        button: `${memories.length}건 지우기`,
                        run: () => forgetConversationMemories(source),
                      })}>이 대화에서 기억한 것 지우기</button>
                    )}
                  </div>
                  <ul>
                    {memories.map(memory => (
                      <li key={memory.id}>
                        <div>
                          <p id={`memory-${memory.id}`}>{memory.text}</p>
                          <small>
                            {KIND_LABEL[memory.kind] ?? memory.kind}{' · '}
                            <time dateTime={memory.created_at} title={new Date(memory.created_at).toLocaleString('ko-KR')}>
                              {relativeLabel(memory.created_at)}
                            </time>
                          </small>
                        </div>
                        <button type="button" aria-describedby={`memory-${memory.id}`} disabled={switching !== null} onClick={() => ask({
                          message: '이 기억을 지울까요? 되돌릴 수 없어요.',
                          button: '지우기',
                          // 404: already gone, which is what was asked for. Only here; the other deletes answer 200.
                          run: () => forgetMemory(memory.id).catch(error => {
                            if (!axios.isAxiosError(error) || error.response?.status !== 404) throw error;
                          }),
                        })}>지우기</button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </section>

            <section>
              <button type="button" className="memory-danger" disabled={saving || switching !== null} onClick={() => ask({
                message: `내 소개와 기억 ${count}건을 모두 지울까요? ${soul.settings ? '대화와 설정은' : '대화는'} 그대로 남아요.`,
                button: '전부 잊기',
                run: async () => { await forgetAllMemories(); setDraft(null); setSaveFailed(false); },
              })}>전부 잊기</button>
            </section>
          </>}
        </div>
        {deletion && (
          <ConfirmDialog deletion={deletion} onClose={() => setDeletion(null)} onDone={async () => {
            await load();
            focusAfterDelete.current = true;
            setNotice('지웠어요.');
            setDeletion(null);
          }} />
        )}
      </main>
    </div>
  );
}
