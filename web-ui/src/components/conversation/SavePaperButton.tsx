import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { getBookmarkDetail, getBookmarks, saveBookmarkFromPaper, setBookmarkConversation } from '../../api/bookmarks';
import { useAuth } from '../../contexts/AuthContext';
import type { Paper } from '../../types';
import type { Bookmark } from '../mypage/types';
import { paperYear } from './conversationBlocks';
import { paperKey } from './readingGraphData';

interface Saves {
  requestLogin: () => void;
  authenticated: boolean;
  entries: Map<string, string>;
  save: (paper: Paper) => void;
}
const SavedPapers = createContext<Saves | null>(null);

// Matching titles alone can describe different papers. Verify the source
// identifier on demand, before creating another standalone paper bookmark.
// The same arXiv paper may be stored as 2612.00001 or 2612.00001v2.
const unversioned = (id: unknown) => String(id).replace(/(\d)v\d+$/, '$1');

async function savePaper(paper: Paper, conversationId?: string): Promise<string> {
  const title = paper.title.trim().slice(0, 500);
  const data = await getBookmarks();
  const items: Bookmark[] = Array.isArray(data) ? data : data.bookmarks ?? [];
  const candidates = items.filter(item => !item.session_id && item.num_papers === 1 && item.title === title);
  for (const candidate of candidates) {
    const existing = (await getBookmarkDetail(candidate.id)).papers?.[0];
    const identity = ['doi', 'arxiv_id', 'openalex_id', 'semantic_scholar_id', 'pmid', 'url', 'pdf_url']
      .find(k => paper[k] && existing?.[k]);
    if (identity && unversioned(existing[identity]) === unversioned(paper[identity])) {
      if (conversationId) await setBookmarkConversation(candidate.id, conversationId, 'save');
      return candidate.id;
    }
  }
  const year = paperYear(paper.year);
  const result = await saveBookmarkFromPaper({
    title, authors: paper.authors?.slice(0, 200) ?? [], year: year ? Number(year) : undefined,
    venue: (paper.journal || paper.venue)?.slice(0, 500),
    doi: paper.doi, arxiv_id: paper.arxiv_id, openalex_id: paper.openalex_id,
    semantic_scholar_id: paper.semantic_scholar_id, pmid: paper.pmid,
    pdf_url: paper.pdf_url, url: paper.url, topic: '저장한 논문', conversation_id: conversationId,
  });
  if (!result?.id) throw new Error('No bookmark id');
  return result.id;
}

export function SavePaperProvider({ children, onLogin, conversationId }: {
  children: ReactNode;
  onLogin: () => void;
  /** Only live, private conversations supply this. Public samples never create links. */
  conversationId?: string;
}) {
  const auth = useAuth();
  const [entries, setEntries] = useState(new Map<string, string>());
  const pending = useRef(new Set<string>());
  const save = async (paper: Paper) => {
    const key = paperKey(paper);
    if (pending.current.has(key)) return;
    pending.current.add(key);
    const update = (value: string) => setEntries(prev => new Map(prev).set(key, value));
    update('pending');
    try { update(await savePaper(paper, conversationId)); }
    catch { update('error'); }
    finally { pending.current.delete(key); }
  };
  const requestLogin = () => {
    onLogin();
    auth.setShowLoginModal(true);
  };
  return <SavedPapers.Provider value={{ entries, save, requestLogin, authenticated: auth.isAuthenticated }}>{children}</SavedPapers.Provider>;
}

export default function SavePaperButton({ paper }: { paper: Paper }) {
  const saves = useContext(SavedPapers);
  if (!saves) return null;
  const { authenticated } = saves;
  const value = saves.entries.get(paperKey(paper));
  const saved = value && value !== 'pending' && value !== 'error';
  const icon = <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"
    stroke="currentColor" fill={saved ? 'currentColor' : 'none'} strokeWidth="1.7" strokeLinejoin="round">
    <path d="M7 3h10a2 2 0 0 1 2 2v16l-7-4.5L5 21V5q0-2 2-2Z" />
  </svg>;
  if (saved) return <Link className="ws-save-paper is-saved" to={`/mypage?bookmark=${encodeURIComponent(value)}`}
    aria-label={`저장한 논문 열기 · ${paper.title}`} title="저장한 논문 열기">{icon}</Link>;
  const label = value === 'error' ? '저장 실패 · 다시 시도' : authenticated ? '논문 저장' : '로그인 후 논문 저장';
  return <button type="button" className="ws-save-paper" aria-label={`${label} · ${paper.title}`} title={label}
    disabled={value === 'pending'} onClick={() => authenticated ? saves.save(paper) : saves.requestLogin()}>
    {value === 'pending' ? '…' : value === 'error' ? <span role="alert">재시도</span> : icon}
  </button>;
}
