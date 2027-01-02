import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  fetchCurricula,
  fetchCurriculumDetail,
  fetchCurriculumProgress,
  updateCurriculumProgress,
  forkCurriculum,
  deleteCurriculum,
  updateCurriculum,
  generateCurriculumStream,
  startDeepReview,
  saveBookmark,
  createCurriculumShareLink,
  revokeCurriculumShareLink,
} from '../api/client';
import { getBookmarks } from '../api/bookmarks';
import type { Bookmark } from '../components/mypage/types';
import type { ReviewState } from '../components/curriculum/ReviewAction';
import type { CurriculumGenerateProgress } from '../api/client';
import type {
  CurriculumSummary,
  CurriculumCourse,
  CurriculumPaper,
} from '../components/curriculum/types';
import { dateLabel } from '../components/curriculum/labels';
import { forgetSelection, rememberedReviews, rememberReviews, rememberStudied, savedReviewKey } from '../components/curriculum/memory';
import { useDeepReview } from './useDeepReview';
import { paperQuestion } from '../utils/blogPaperReference';

function hasAccount() {
  try { return Boolean(localStorage.getItem('access_token')); } catch { return false; }
}

function progressKey(course: string) {
  const username = localStorage.getItem('username');
  return 'curriculum.progress.' + JSON.stringify([username, course]);
}

function cachedProgress(course: string) {
  try {
    return new Set<string>(JSON.parse(localStorage.getItem(progressKey(course)) ?? '[]'));
  } catch { return new Set<string>(); }
}

async function loadReadPapers(courseId: string): Promise<{ read: Set<string>; elsewhere: Set<string> }> {
  try {
    if (hasAccount()) {
      const { read_papers, read_elsewhere } = await fetchCurriculumProgress(courseId);
      return { read: new Set(read_papers), elsewhere: new Set(read_elsewhere) };
    }
  } catch { /* The marks kept in this browser. */ }
  return { read: cachedProgress(courseId), elsewhere: new Set() };
}

/** `moduleId` and `paperId` come from the address, which alone decides what is open. */
export function useCurriculum(moduleId: string | null = null, paperId: string | null = null) {
  const navigate = useNavigate();

  // Course list
  const [courses, setCourses] = useState<CurriculumSummary[]>([]);
  const [loadingCourses, setLoadingCourses] = useState(true);
  const [coursesError, setCoursesError] = useState(false);
  const [courseError, setCourseError] = useState(false);

  // One short line about the last action, cleared after a few seconds.
  // An object, so the same line shown again starts its time again.
  const [notice, showNotice] = useState({ text: '' });
  const setNotice = useCallback((text: string) => showNotice({ text }), []);
  useEffect(() => {
    if (!notice.text) return undefined;
    const timeout = window.setTimeout(() => setNotice(''), 6000);
    return () => window.clearTimeout(timeout);
  }, [notice, setNotice]);

  // A course finished while the reader was elsewhere on the page: offered until opened or closed.
  const [readyCourse, setReadyCourse] = useState<string | null>(null);

  // Selected course detail
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null);
  const [courseDetail, setCourseDetail] = useState<CurriculumCourse | null>(null);
  const [loadingCourse, setLoadingCourse] = useState(false);

  // Progress
  const [readPapers, setReadPapers] = useState<Set<string>>(new Set());
  const [readElsewhere, setReadElsewhere] = useState<Set<string>>(new Set());

  // Generate / Fork
  const [generating, setGenerating] = useState(false);
  const [forking, setForking] = useState(false);
  const [generateProgress, setGenerateProgress] = useState<CurriculumGenerateProgress | null>(null);

  // The ref owns the current course ID used by async callbacks. Update it in
  // the same action as state so a request can safely inspect it immediately.
  const selectedCourseIdRef = useRef(selectedCourseId);
  const loadedCourseIdRef = useRef<string | null>(null);
  const courseRequest = useRef(0);
  const generateAbortRef = useRef<AbortController | null>(null);

  const selectCourseId = useCallback((courseId: string | null) => {
    selectedCourseIdRef.current = courseId;
    setSelectedCourseId(courseId);
  }, []);

  // Auth state is checked at call sites via localStorage directly
  // to avoid stale closure issues

  // Only the latest list counts: an older reply must not bring a deleted course back.
  const listRequest = useRef(0);
  /** A quiet refresh is stale once a later one was sent or the share state changed here. */
  const quietRequest = useRef(0);
  const loadCourses = useCallback(async () => {
    const request = ++listRequest.current;
    setCoursesError(false);
    try {
      const { curricula } = await fetchCurricula();
      if (request === listRequest.current) setCourses(curricula || []);
    } catch (err) {
      if (request !== listRequest.current) return;
      console.error('Failed to load curricula:', err);
      setCoursesError(true);
    } finally {
      setLoadingCourses(false);
    }
  }, []);

  const retryCourses = () => {
    setLoadingCourses(true);
    void loadCourses();
  };

  // eslint-disable-next-line react-hooks/set-state-in-effect -- the first load
  useEffect(() => { void loadCourses(); }, [loadCourses]);

  // Abort SSE stream on unmount
  useEffect(() => {
    return () => {
      generateAbortRef.current?.abort();
    };
  }, []);

  // Load a course together with its read marks, so one course's marks never show on another.
  const handleSelectCourse = useCallback(async (courseId: string) => {
    const request = ++courseRequest.current;
    selectCourseId(courseId);
    setCourseError(false);
    setReadyCourse(previous => previous === courseId ? null : previous);
    // Back before the next course arrived: this one is still here, with the latest read marks.
    if (loadedCourseIdRef.current === courseId) {
      setLoadingCourse(false);
      return;
    }
    setLoadingCourse(true);
    try {
      const [detail, marks] = await Promise.all([fetchCurriculumDetail(courseId), loadReadPapers(courseId)]);
      if (request !== courseRequest.current) return;
      loadedCourseIdRef.current = courseId;
      setCourseDetail(detail);
      setReadPapers(marks.read);
      setReadElsewhere(marks.elsewhere);
    } catch (err) {
      if (request !== courseRequest.current) return;
      console.error('Failed to load course:', err);
      loadedCourseIdRef.current = null;
      setCourseDetail(null);
      setCourseError(true);
    } finally {
      if (request === courseRequest.current) setLoadingCourse(false);
    }
  }, [selectCourseId]);

  /** Back to the course list. A review that is running keeps running. */
  const handleCloseCourse = useCallback(() => {
    courseRequest.current++;
    selectCourseId(null);
    loadedCourseIdRef.current = null;
    setCourseDetail(null);
    setCourseError(false);
    setLoadingCourse(false);
  }, [selectCourseId]);

  // The course and its marks are always set together, so they name the same course here.
  useEffect(() => {
    if (!courseDetail) return;
    try {
      localStorage.setItem(progressKey(courseDetail.id), JSON.stringify([...readPapers]));
    } catch { /* Server progress is still available if the browser blocks caching. */ }
  }, [courseDetail, readPapers]);

  // Keep the network request outside the updater, which React may invoke twice.
  const pendingReads = useRef(new Map<string, symbol>());
  const handleToggleRead = useCallback((paperId: string) => {
    const courseId = selectedCourseIdRef.current;
    if (!courseId || loadedCourseIdRef.current !== courseId) return;
    const wasRead = readPapers.has(paperId);
    const applyRead = (read: boolean) => setReadPapers(previous => {
      const next = new Set(previous);
      if (read) next.add(paperId);
      else next.delete(paperId);
      return next;
    });
    const required = courseDetail?.modules.some(mod => mod.topics.some(topic =>
      topic.papers.some(paper => paper.id === paperId && paper.category === 'required')));
    const countRead = (change: number) => setCourses(previous => previous.map(course =>
      course.id === courseId && typeof course.read_count === 'number' ? {
        ...course, read_count: Math.max(0, course.read_count + change),
        ...(required && course.required_read !== undefined && { required_read: Math.max(0, course.required_read + change) }),
      } : course));
    applyRead(!wasRead);
    countRead(wasRead ? -1 : 1);
    if (!wasRead) rememberStudied(courseId);
    if (!localStorage.getItem('access_token')) return;
    const request = Symbol();
    const key = JSON.stringify([courseId, paperId]); // a copied course has the same paper ids
    pendingReads.current.set(key, request);
    updateCurriculumProgress(courseId, paperId, !wasRead).then(() => {
      // Other courses count this paper too ("이미 읽은 논문"): once no mark is on its way, read the list again.
      // Quietly: a refresh that fails must not replace the list with an error.
      if (pendingReads.current.get(key) !== request) return;
      pendingReads.current.delete(key);
      if (pendingReads.current.size) return;
      const quiet = ++quietRequest.current;
      const seen = listRequest.current; // a reload that started later is newer than this answer
      fetchCurricula().then(({ curricula }) => {
        if (quiet === quietRequest.current && seen === listRequest.current && !pendingReads.current.size) setCourses(curricula || []);
      }).catch(() => {});
    }).catch(() => {
      if (pendingReads.current.get(key) !== request) return;
      setNotice('읽음 표시를 저장하지 못해 이전 상태로 되돌렸습니다. 다시 시도해 주세요.');
      countRead(wasRead ? 1 : -1);
      // The marks on hand can still be this course's while another one is loading.
      if (loadedCourseIdRef.current === courseId) applyRead(wasRead);
    }).finally(() => {
      if (pendingReads.current.get(key) === request) pendingReads.current.delete(key);
    });
  }, [readPapers, courseDetail, setNotice]);

  const handleSearchPaper = useCallback((paper: CurriculumPaper) => {
    navigate('/', { state: { researchDraft: paperQuestion(paper) } });
  }, [navigate]);

  // The module the address names; else the one its paper is in; else the first.
  const selectedModule = useMemo(() => {
    const modules = courseDetail?.modules ?? [];
    return modules.find(m => m.id === moduleId)
      ?? modules.find(m => paperId && m.topics?.some(topic => topic.papers.some(paper => paper.id === paperId)))
      ?? modules[0] ?? null;
  }, [courseDetail, moduleId, paperId]);
  const selectedModuleId = selectedModule?.id ?? null;

  // A paper from another module does not open under this one.
  const selectedPaper = useMemo((): CurriculumPaper | null =>
    (paperId && selectedModule?.topics?.flatMap(topic => topic.papers).find(paper => paper.id === paperId)) || null,
  [selectedModule, paperId]);

  // Pre-build a Set of all paper IDs in the course for O(1) lookups
  const coursePaperIds = useMemo(() => {
    if (!courseDetail) return new Set<string>();
    const ids = new Set<string>();
    for (const mod of courseDetail.modules) {
      for (const topic of mod.topics) {
        for (const paper of topic.papers) {
          ids.add(paper.id);
        }
      }
    }
    return ids;
  }, [courseDetail]);

  // Compute progress stats for current course — O(readPapers) with Set lookup
  const progressStats = useMemo(() => {
    if (!courseDetail) return { read: 0, total: 0, percent: 0, required: { read: 0, total: 0 } };
    const total = coursePaperIds.size;
    let read = 0;
    for (const id of readPapers) {
      if (coursePaperIds.has(id)) read++;
    }
    const required = [...new Set(courseDetail.modules.flatMap(mod => mod.topics.flatMap(topic =>
      topic.papers.filter(paper => paper.category === 'required').map(paper => paper.id))))];
    return {
      read, total, percent: total > 0 ? Math.round((read / total) * 100) : 0,
      required: { read: required.filter(id => readPapers.has(id)).length, total: required.length },
    };
  }, [courseDetail, readPapers, coursePaperIds]);

  // Module progress — memoized as a map
  const moduleProgressMap = useMemo(() => {
    const map: Record<string, { read: number; total: number }> = {};
    if (!courseDetail) return map;
    for (const mod of courseDetail.modules) {
      const ids = new Set(mod.topics.flatMap(topic => topic.papers.map(paper => paper.id)));
      let read = 0;
      for (const id of ids) if (readPapers.has(id)) read++;
      map[mod.id] = { read, total: ids.size };
    }
    return map;
  }, [courseDetail, readPapers]);

  const getModuleProgress = useCallback((moduleId: string) => {
    return moduleProgressMap[moduleId] || { read: 0, total: 0 };
  }, [moduleProgressMap]);

  // Derived lists: preset (featured) vs user's own
  const presetCourses = useMemo(() => courses.filter((c) => c.is_preset), [courses]);
  const myCourses = useMemo(() => courses.filter((c) => !c.is_preset), [courses]);

  // Fork a preset curriculum. Returns the copy's id; opening it is the page's decision.
  const handleFork = useCallback(async (courseId: string): Promise<string | null> => {
    setForking(true);
    try {
      const { course_id } = await forkCurriculum(courseId);
      setNotice('내 커리큘럼에 복사했습니다.');
      void loadCourses(); // reports its own failure: the copy exists either way
      return course_id || null;
    } catch (err) {
      console.error('Failed to fork curriculum:', err);
      setNotice('커리큘럼을 복사하지 못했습니다. 잠시 후 다시 시도해 주세요.');
      return null;
    } finally {
      setForking(false);
    }
  }, [loadCourses, setNotice]);

  // Delete a user's own curriculum
  const handleDelete = useCallback(async (courseId: string) => {
    try {
      await deleteCurriculum(courseId);
      forgetSelection(courseId);
      setReadyCourse(previous => previous === courseId ? null : previous);
      setCourses((prev) => prev.filter((c) => c.id !== courseId));
      void loadCourses(); // also drops an older reply that still has this course
      setNotice('커리큘럼을 삭제했습니다.');
      return true;
    } catch (err) {
      console.error('Failed to delete curriculum:', err);
      setNotice('커리큘럼을 삭제하지 못했습니다. 잠시 후 다시 시도해 주세요.');
      return false;
    }
  }, [loadCourses, setNotice]);

  /** New name and description of an own course. Rejects when they could not be saved. */
  const handleRename = useCallback(async (courseId: string, values: { name?: string; description?: string }) => {
    const { name, description } = await updateCurriculum(courseId, values);
    setCourses(previous => previous.map(course => course.id === courseId ? { ...course, name, description } : course));
    setCourseDetail(previous => previous?.id === courseId ? { ...previous, name, description } : previous);
    setNotice('커리큘럼 이름과 설명을 저장했습니다.');
    void loadCourses(); // also drops an older reply that still has the old name
  }, [loadCourses, setNotice]);

  // Generate custom curriculum (3-step pipeline with SSE streaming)
  const handleGenerate = useCallback(async (
    topic: string, difficulty: string, numModules: number,
    options?: { learning_goals?: string; paper_preference?: string },
    /** Says whether it opened the new course; if not, the notice links to it. */
    onReady?: (courseId: string) => boolean,
  ) => {
    // Abort any previous generation
    generateAbortRef.current?.abort();
    const abortController = new AbortController();
    generateAbortRef.current = abortController;

    const fail = (message: string) => {
      setGenerateProgress({ step: -1, step_name: 'error', progress: 0, message });
      setGenerating(false);
      // The catalogue says so in its own row; inside a course nothing else would.
      if (selectedCourseIdRef.current) setNotice('커리큘럼을 만들지 못했습니다. 전체 코스에서 다시 시도할 수 있습니다.');
    };
    setGenerating(true);
    setGenerateProgress({ step: 0, step_name: 'init', progress: 0, message: '준비하고 있습니다…' });
    try {
      await generateCurriculumStream(
        { topic, difficulty, num_modules: numModules, ...options },
        (progress) => {
          if (!abortController.signal.aborted) setGenerateProgress(progress);
        },
        (result) => {
          if (abortController.signal.aborted) return;
          setGenerateProgress(null);
          setGenerating(false);
          void loadCourses();
          if (onReady?.(result.course_id)) setNotice('커리큘럼을 만들었습니다.');
          else setReadyCourse(result.course_id);
        },
        (error) => {
          if (abortController.signal.aborted) return;
          console.error('Curriculum generation failed:', error);
          fail('커리큘럼을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.');
        },
        abortController.signal,
      );
    } catch (err) {
      if (abortController.signal.aborted) return;
      console.error('Failed to generate curriculum:', err);
      const errMsg = err instanceof TypeError && /network|fetch|failed/i.test(err.message)
        ? '서버 연결에 실패했습니다. 네트워크 상태를 확인하거나 잠시 후 다시 시도해주세요.'
        : '커리큘럼을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.';
      fail(errMsg);
    }
  }, [loadCourses, setNotice]);

  /** Step -1 keeps the dialog open on its form, with this line above it. */
  const cancelGenerate = useCallback(() => {
    generateAbortRef.current?.abort();
    setGenerating(false);
    setGenerateProgress({ step: -1, step_name: 'cancelled', progress: 0, message: '만들기를 중단했습니다.' });
    void loadCourses(); // the server may have saved the course while the confirm dialog was up
  }, [loadCourses]);

  /** Forgets how the last run ended, once the reader has seen it. */
  const dismissGenerate = useCallback(() => setGenerateProgress(null), []);

  // ── Deep Review & Bookmark integration ──
  const [savedReviews, setSavedReviews] = useState(rememberedReviews);
  const [reviewIndex, setReviewIndex] = useState<'loading' | 'ready' | 'failed'>(() =>
    hasAccount() ? 'loading' : 'ready');
  const [reviewIndexRequest, setReviewIndexRequest] = useState(0);
  const retryReviewIndex = () => {
    setReviewIndex('loading');
    setReviewIndexRequest(key => key + 1);
  };
  useEffect(() => {
    if (!hasAccount()) return;
    const controller = new AbortController();
    getBookmarks(controller.signal, true).then(({ bookmarks }: { bookmarks: Bookmark[] }) => {
      if (controller.signal.aborted) return;
      const index = new Map<string, string>();
      for (const row of [...bookmarks].sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))) {
        const origin = row.curriculum_origin;
        if (!origin?.course || !row.session_id || !row.id) continue;
        const key = savedReviewKey(origin.course, origin.module ?? null, origin.paper ?? null);
        if (!index.has(key)) index.set(key, row.id);
      }
      rememberReviews(index);
      setSavedReviews(index);
      setReviewIndex('ready');
    }).catch(() => {
      if (!controller.signal.aborted) setReviewIndex('failed');
    });
    return () => controller.abort();
  }, [reviewIndexRequest]);

  const [reviewTarget, setReviewTarget] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  type SaveInput = Parameters<typeof saveBookmark>[0];
  const reviewInput = useRef<Omit<SaveInput, 'session_id' | 'report_markdown'> | null>(null);
  const pendingSave = useRef<SaveInput | null>(null);
  const saving = useRef(false);
  const starting = useRef(false);
  const [saveNotice, setSaveNotice] = useState<{ status: NonNullable<ReviewState['saveStatus']>; id?: string } | null>(null);

  const saveReport = useCallback(async () => {
    const input = pendingSave.current;
    if (!input || saving.current) return;
    saving.current = true;
    setSaveNotice({ status: 'saving' });
    try {
      const result = await saveBookmark(input);
      if (!result?.id) throw new Error('Missing saved record');
      const origin = input.curriculum_origin;
      if (origin) {
        const key = savedReviewKey(origin.course, origin.module ?? null, origin.paper ?? null);
        const updated = new Map(savedReviews).set(key, result.id);
        rememberReviews(updated);
        setSavedReviews(updated);
      }
      pendingSave.current = null;
      setSaveNotice({ status: 'saved', id: result.id });
    } catch {
      setSaveNotice({ status: 'failed' });
    } finally { saving.current = false; }
  }, [savedReviews]);

  const {
    reviewStatus, reviewProgress, startReview: startReviewHook, resetReview, retryReport,
  } = useDeepReview({
    autoResetDelay: 0,
    onCompleted: (sessionId, reportMarkdown) => {
      const source = reviewInput.current;
      if (!source) return;
      pendingSave.current = { ...source, session_id: sessionId, report_markdown: reportMarkdown };
      void saveReport();
    },
    onReportError: () => setSaveNotice({ status: 'reportError' }),
    onFailed: () => setSaveNotice({ status: 'startError' }),
    onStatusError: status => {
      if (![401, 403, 404].includes(status)) return false;
      resetReview();
      setSaveNotice({ status: 'startError' });
      return true;
    },
  });
  const retryCompletedReport = () => {
    if (saveNotice?.status !== 'reportError') return;
    setSaveNotice({ status: 'reading' });
    retryReport();
  };

  const dismissReview = () => {
    if (pendingSave.current || saving.current || (reviewStatus === 'processing' || reviewStatus === 'reading')) return;
    setSaveNotice(null);
    setReviewTarget(null);
    resetReview();
  };

  const beginReview = useCallback(async (input: CurriculumPaper[], moduleId: string | null, rerun: boolean) => {
    const papers = [...new Map(input.map(p => [p.id, p])).values()];
    // Capture the course and original paper ids before the user can move to a different lesson.
    if (!courseDetail || !papers.length || starting.current || (reviewStatus === 'processing' || reviewStatus === 'reading') || pendingSave.current) return;
    const target = savedReviewKey(courseDetail.id, moduleId || selectedModuleId, moduleId ? null : papers[0].id);
    if (reviewIndex !== 'ready' || saveNotice?.status === 'reportError' || (savedReviews.has(target) && !rerun)) return;
    starting.current = true;
    setRequesting(true);
    setSaveNotice(null);
    setReviewTarget(target);
    const metadata = papers.map(paper => ({
      doc_id: paper.id, title: paper.title, authors: paper.authors, year: paper.year, venue: paper.venue,
      doi: paper.doi || undefined, arxiv_id: paper.arxiv_id || undefined,
      url: paper.arxiv_id ? 'https://arxiv.org/abs/' + paper.arxiv_id :
        paper.doi ? 'https://doi.org/' + paper.doi : undefined,
      context: paper.context,
    }));
    reviewInput.current = {
      title: papers.length === 1 ? papers[0].title : `${courseDetail?.name ?? '커리큘럼'} · ${courseDetail?.modules.find(m => m.id === moduleId)?.title ?? '모듈'}`,
      papers: metadata, query: '', tags: ['curriculum'], topic: 'Curriculum Papers',
      curriculum_origin: courseDetail ? {
        course: courseDetail.id, module: moduleId || selectedModuleId || undefined,
        paper: moduleId ? undefined : papers[0].id,
      } : undefined,
    };
    try {
      const result = await startDeepReview({ paper_ids: papers.map(p => p.id), papers: metadata });
      startReviewHook(result.session_id);
    } catch {
      setSaveNotice({ status: 'startError' });
    } finally {
      starting.current = false;
      setRequesting(false);
    }
  }, [reviewStatus, startReviewHook, courseDetail, selectedModuleId, savedReviews, reviewIndex, saveNotice]);

  const handleDeepReviewPaper = (paper: CurriculumPaper, rerun = false) => beginReview([paper], null, rerun);
  const handleDeepReviewModule = (moduleId: string, rerun = false) => {
    const module = courseDetail?.modules.find(item => item.id === moduleId);
    if (module) return beginReview(module.topics.flatMap(topic => topic.papers), moduleId, rerun);
  };

  const reviewFor = (paper: string | null) => {
    const target = savedReviewKey(selectedCourseId ?? '', selectedModuleId, paper);
    const active = target === reviewTarget;
    const running = requesting || (reviewStatus === 'processing' || reviewStatus === 'reading');
    return {
      savedId: savedReviews.get(target),
      running: active && running,
      blocked: reviewIndex !== 'ready' || saveNotice?.status === 'reportError' || running || saveNotice?.status === 'saving' || saveNotice?.status === 'failed',
      saveStatus: active ? saveNotice?.status : undefined,
      onSave: saveReport,
    };
  };

  // Polling is now handled by useDeepReview hook

  // ── Curriculum sharing ──
  const handleShare = useCallback(async (courseId: string) => {
    try {
      const info = await createCurriculumShareLink(courseId);
      // Build full URL from the returned path
      const fullUrl = `${window.location.origin}${info.share_url}`;
      const until = dateLabel(info.expires_at);
      // Copy share URL to clipboard (with fallback)
      try {
        await navigator.clipboard.writeText(fullUrl);
        setNotice(`공유 링크를 복사했습니다. 링크를 아는 사람은 누구나 ${until && `${until}까지 `}볼 수 있습니다.`);
      } catch {
        // Clipboard API failed — show URL so user can copy manually
        window.prompt('아래 공유 링크를 복사하세요.', fullUrl);
        setNotice(`공유 링크를 만들었습니다.${until && ` ${until}까지 열립니다.`}`);
      }
      // Update course list to reflect has_share
      quietRequest.current++;
      setCourses((prev) =>
        prev.map((c) => (c.id === courseId ? { ...c, has_share: true, share_expired: false, share_expires_at: info.expires_at } : c)),
      );
      return info;
    } catch (err) {
      console.error('Failed to create share link:', err);
      setNotice('공유 링크를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.');
    }
  }, [setNotice]);

  const handleRevokeShare = useCallback(async (courseId: string) => {
    try {
      await revokeCurriculumShareLink(courseId);
      quietRequest.current++;
      setCourses((prev) =>
        prev.map((c) => (c.id === courseId ? { ...c, has_share: false, share_expired: undefined, share_expires_at: undefined } : c)),
      );
      setNotice('공유를 해제했습니다.');
    } catch (err) {
      console.error('Failed to revoke share link:', err);
      setNotice('공유를 해제하지 못했습니다. 링크가 아직 열려 있습니다.');
    }
  }, [setNotice]);

  return {
    courses,
    presetCourses,
    myCourses,
    loadingCourses,
    courseDetail,
    loadingCourse,
    selectedCourseId,
    selectedModuleId,
    selectedModule,
    selectedPaper,
    readPapers,
    readElsewhere,
    progressStats,
    generating,
    forking,
    generateProgress,
    reviewStatus,
    saveNotice,
    saveReport,
    dismissReview,
    reviewProgress,
    reviewIndex,
    retryReviewIndex,
    retryCompletedReport,
    reviewFor,
    handleSelectCourse,
    handleToggleRead,
    handleSearchPaper,
    handleGenerate,
    cancelGenerate,
    dismissGenerate,
    handleFork,
    handleDelete,
    handleRename,
    handleShare,
    handleRevokeShare,
    notice: notice.text,
    readyCourse,
    dismissReady: () => setReadyCourse(null),
    coursesError, retryCourses,
    courseError, handleCloseCourse,
    handleDeepReviewPaper,
    handleDeepReviewModule,
    getModuleProgress,
  };
}
