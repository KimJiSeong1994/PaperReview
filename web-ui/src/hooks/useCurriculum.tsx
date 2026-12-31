import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  fetchCurricula,
  fetchCurriculumDetail,
  fetchCurriculumProgress,
  updateCurriculumProgress,
  forkCurriculum,
  deleteCurriculum,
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
import { forgetSelection, rememberedReviews, rememberReviews, savedReviewKey } from '../components/curriculum/memory';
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

export function useCurriculum() {
  const navigate = useNavigate();

  // Course list
  const [courses, setCourses] = useState<CurriculumSummary[]>([]);
  const [loadingCourses, setLoadingCourses] = useState(true);
  const [listError, setListError] = useState(false);
  const [listRequest, setListRequest] = useState(0);
  const [courseError, setCourseError] = useState(false);
  const [progressError, setProgressError] = useState(false);
  const retryList = () => {
    setLoadingCourses(true);
    setListError(false);
    setListRequest(value => value + 1);
  };

  // Selected course detail
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null);
  const [courseDetail, setCourseDetail] = useState<CurriculumCourse | null>(null);
  const [loadingCourse, setLoadingCourse] = useState(false);

  // Navigation within course
  const [selectedModuleId, setSelectedModuleId] = useState<string | null>(null);
  const [selectedPaperId, setSelectedPaperId] = useState<string | null>(null);

  // Progress
  const [readPapers, setReadPapers] = useState<Set<string>>(new Set());

  // Generate / Fork
  const [generating, setGenerating] = useState(false);
  const [forking, setForking] = useState(false);
  const [generateProgress, setGenerateProgress] = useState<CurriculumGenerateProgress | null>(null);

  // The ref owns the current course ID used by async callbacks. Update it in
  // the same action as state so a request can safely inspect it immediately.
  const selectedCourseIdRef = useRef(selectedCourseId);
  const generateAbortRef = useRef<AbortController | null>(null);

  const selectCourseId = useCallback((courseId: string | null) => {
    selectedCourseIdRef.current = courseId;
    setSelectedCourseId(courseId);
  }, []);

  // Auth state is checked at call sites via localStorage directly
  // to avoid stale closure issues

  // Load course list on mount
  useEffect(() => {
    let ignore = false;
    fetchCurricula()
      .then((data) => { if (!ignore) setCourses(data.curricula || []); })
      .catch(() => { if (!ignore) setListError(true); })
      .finally(() => { if (!ignore) setLoadingCourses(false); });
    return () => { ignore = true; };
  }, [listRequest]);

  // Abort SSE stream on unmount
  useEffect(() => {
    return () => {
      generateAbortRef.current?.abort();
    };
  }, []);

  // Load course detail when selected
  const handleSelectCourse = useCallback(async (courseId: string) => {
    if (courseId === selectedCourseIdRef.current && courseDetail) return;

    selectCourseId(courseId);
    setCourseDetail(null);
    setCourseError(false);
    setProgressError(false);
    setReadPapers(new Set());
    setSelectedModuleId(null);
    setSelectedPaperId(null);
    setLoadingCourse(true);

    try {
      const detail = await fetchCurriculumDetail(courseId);

      // Guard against stale response
      if (courseId !== selectedCourseIdRef.current) return;

      setCourseDetail(detail);

      // Auto-select first module
      if (detail.modules?.length > 0) {
        setSelectedModuleId(detail.modules[0].id);
      }

      if (localStorage.getItem('access_token')) {
        try {
          const progress = await fetchCurriculumProgress(courseId);
          if (courseId === selectedCourseIdRef.current) setReadPapers(new Set(progress.read_papers || []));
        } catch {
          if (courseId === selectedCourseIdRef.current) setReadPapers(cachedProgress(courseId));
        }
      } else {
        setReadPapers(cachedProgress(courseId));
      }
    } catch {
      if (courseId !== selectedCourseIdRef.current) return;
      setCourseError(true);
      setCourseDetail(null);
    } finally {
      if (courseId === selectedCourseIdRef.current) setLoadingCourse(false);
    }
  }, [courseDetail, selectCourseId]);

  useEffect(() => {
    if (!selectedCourseId || !courseDetail || loadingCourse) return;
    try {
      localStorage.setItem(progressKey(selectedCourseId), JSON.stringify([...readPapers]));
    } catch { /* Server progress is still available if the browser blocks caching. */ }
  }, [selectedCourseId, courseDetail, loadingCourse, readPapers]);

  // Keep the network request outside the updater, which React may invoke twice.
  const pendingReads = useRef(new Map<string, symbol>());
  const handleToggleRead = useCallback((paperId: string) => {
    const courseId = selectedCourseIdRef.current;
    if (!courseId || loadingCourse) return;
    const wasRead = readPapers.has(paperId);
    const applyRead = (read: boolean) => setReadPapers(previous => {
      const next = new Set(previous);
      if (read) next.add(paperId);
      else next.delete(paperId);
      return next;
    });
    setProgressError(false);
    applyRead(!wasRead);
    if (!localStorage.getItem('access_token')) return;
    const request = Symbol();
    pendingReads.current.set(paperId, request);
    updateCurriculumProgress(courseId, paperId, !wasRead).catch(() => {
      if (courseId !== selectedCourseIdRef.current || pendingReads.current.get(paperId) !== request) return;
      setProgressError(true);
      applyRead(wasRead);
    }).finally(() => {
      if (pendingReads.current.get(paperId) === request) pendingReads.current.delete(paperId);
    });
  }, [readPapers, loadingCourse]);

  const handleSearchPaper = useCallback((paper: CurriculumPaper) => {
    navigate('/', { state: { researchDraft: paperQuestion(paper) } });
  }, [navigate]);

  // Selected module data
  const selectedModule = useMemo(() => {
    if (!courseDetail || !selectedModuleId) return null;
    return courseDetail.modules.find((m) => m.id === selectedModuleId) || null;
  }, [courseDetail, selectedModuleId]);

  // Selected paper data
  const selectedPaper = useMemo((): CurriculumPaper | null => {
    if (!selectedModule || !selectedPaperId) return null;
    for (const topic of selectedModule.topics) {
      const paper = topic.papers.find(item => item.id === selectedPaperId);
      if (paper) return paper;
    }
    return null;
  }, [selectedModule, selectedPaperId]);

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
    if (!courseDetail) return { read: 0, total: 0, percent: 0 };
    const total = coursePaperIds.size;
    let read = 0;
    for (const id of readPapers) {
      if (coursePaperIds.has(id)) read++;
    }
    return { read, total, percent: total > 0 ? Math.round((read / total) * 100) : 0 };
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

  // Fork a preset curriculum
  const handleFork = useCallback(async (courseId: string) => {
    setForking(true);
    try {
      const result = await forkCurriculum(courseId);
      // Refresh course list
      const data = await fetchCurricula();
      setCourses(data.curricula || []);
      // Auto-select the forked course
      if (result.course_id) {
        await handleSelectCourse(result.course_id);
      }
      return result;
    } catch (err) {
      console.error('Failed to fork curriculum:', err);
      throw err;
    } finally {
      setForking(false);
    }
  }, [handleSelectCourse]);

  // Delete a user's own curriculum
  const handleDelete = useCallback(async (courseId: string) => {
    try {
      await deleteCurriculum(courseId);
      forgetSelection(courseId);
      // Refresh course list
      const data = await fetchCurricula();
      setCourses(data.curricula || []);
      // Clear selection if deleted course was selected
      if (selectedCourseIdRef.current === courseId) {
        selectCourseId(null);
        setCourseDetail(null);
        setSelectedModuleId(null);
        setSelectedPaperId(null);
      }
    } catch (err) {
      console.error('Failed to delete curriculum:', err);
      throw err;
    }
  }, [selectCourseId]);

  // Generate custom curriculum (3-step pipeline with SSE streaming)
  const handleGenerate = useCallback(async (
    topic: string, difficulty: string, numModules: number,
    options?: { learning_goals?: string; paper_preference?: string },
  ) => {
    // Abort any previous generation
    generateAbortRef.current?.abort();
    const abortController = new AbortController();
    generateAbortRef.current = abortController;

    setGenerating(true);
    setGenerateProgress({ step: 0, step_name: 'init', progress: 0, message: '커리큘럼을 준비하고 있습니다.' });
    try {
      await generateCurriculumStream(
        { topic, difficulty, num_modules: numModules, ...options },
        (progress) => {
          if (!abortController.signal.aborted) setGenerateProgress(progress);
        },
        async (result) => {
          if (abortController.signal.aborted) return;
          try {
            setGenerateProgress({ step: 5, step_name: 'done', progress: 100, message: '커리큘럼을 만들었습니다.' });
            const data = await fetchCurricula();
            setCourses(data.curricula || []);
            if (result.course_id) {
              await handleSelectCourse(result.course_id);
            }
          } finally {
            setGenerateProgress(null);
            setGenerating(false);
          }
        },
        (error) => {
          if (abortController.signal.aborted) return;
          console.error('Curriculum generation failed:', error);
          setGenerateProgress({ step: -1, step_name: 'error', progress: 0, message: '커리큘럼을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.' });
          setGenerating(false);
        },
        abortController.signal,
      );
    } catch (err) {
      if (abortController.signal.aborted) return;
      console.error('Failed to generate curriculum:', err);
      const errMsg = err instanceof TypeError && /network|fetch|failed/i.test(err.message)
        ? '서버 연결에 실패했습니다. 네트워크 상태를 확인하거나 잠시 후 다시 시도해주세요.'
        : '커리큘럼을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.';
      setGenerateProgress({ step: -1, step_name: 'error', progress: 0, message: errMsg });
      setGenerating(false);
    }
  }, [handleSelectCourse]);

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
  const [shareMessage, setShareMessage] = useState<string | null>(null);

  const handleShare = useCallback(async (courseId: string) => {
    try {
      const info = await createCurriculumShareLink(courseId);
      // Build full URL from the returned path
      const fullUrl = `${window.location.origin}${info.share_url}`;
      // Copy share URL to clipboard (with fallback)
      try {
        await navigator.clipboard.writeText(fullUrl);
        setShareMessage('공유 링크를 복사했습니다.');
      } catch {
        // Clipboard API failed — show URL so user can copy manually
        window.prompt('링크를 복사해 공유하세요.', fullUrl);
        setShareMessage('공유 링크를 만들었습니다.');
      }
      setTimeout(() => setShareMessage(null), 3000);
      // Update course list to reflect has_share
      setCourses((prev) =>
        prev.map((c) => (c.id === courseId ? { ...c, has_share: true } : c)),
      );
      return info;
    } catch (err) {
      console.error('Failed to create share link:', err);
      setShareMessage('공유 링크를 만들지 못했습니다.');
      setTimeout(() => setShareMessage(null), 3000);
    }
  }, []);

  const handleRevokeShare = useCallback(async (courseId: string) => {
    try {
      await revokeCurriculumShareLink(courseId);
      setCourses((prev) =>
        prev.map((c) => (c.id === courseId ? { ...c, has_share: false } : c)),
      );
      setShareMessage('공유 링크를 해제했습니다.');
      setTimeout(() => setShareMessage(null), 3000);
    } catch (err) {
      console.error('Failed to revoke share link:', err);
      setShareMessage('공유 링크를 해제하지 못했습니다.');
      setTimeout(() => setShareMessage(null), 3000);
    }
  }, []);

  return {
    courses,
    presetCourses,
    myCourses,
    loadingCourses,
    listError,
    retryList,
    courseError,
    progressError,
    courseDetail,
    loadingCourse,
    selectedCourseId,
    selectedModuleId,
    selectedPaperId,
    selectedModule,
    selectedPaper,
    readPapers,
    progressStats,
    generating,
    forking,
    generateProgress,
    reviewStatus,
    saveNotice,
    reviewIndex,
    retryReviewIndex,
    retryCompletedReport,
    saveReport,
    dismissReview,
    reviewProgress,
    reviewFor,
    handleSelectCourse,
    setSelectedModuleId,
    setSelectedPaperId,
    handleToggleRead,
    handleSearchPaper,
    handleGenerate,
    handleFork,
    handleDelete,
    handleShare,
    handleRevokeShare,
    shareMessage,
    handleDeepReviewPaper,
    handleDeepReviewModule,
    getModuleProgress,
  };
}
