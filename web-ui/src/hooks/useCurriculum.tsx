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
import type { CurriculumGenerateProgress } from '../api/client';
import type {
  CurriculumSummary,
  CurriculumCourse,
  CurriculumPaper,
} from '../components/curriculum/types';
import { useDeepReview } from './useDeepReview';
import { paperQuestion } from '../utils/blogPaperReference';

const LS_PREFIX = 'curriculum_progress_';

async function loadReadPapers(courseId: string): Promise<Set<string>> {
  if (localStorage.getItem('access_token')) {
    try {
      return new Set((await fetchCurriculumProgress(courseId)).read_papers || []);
    } catch { /* fall back to what this browser remembers */ }
  }
  try {
    return new Set(JSON.parse(localStorage.getItem(LS_PREFIX + courseId) || '[]'));
  } catch {
    return new Set();
  }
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
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return undefined;
    const timeout = window.setTimeout(() => setNotice(''), 4000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  // Selected course detail
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null);
  const [courseDetail, setCourseDetail] = useState<CurriculumCourse | null>(null);
  const [loadingCourse, setLoadingCourse] = useState(false);

  // Progress
  const [readPapers, setReadPapers] = useState<Set<string>>(new Set());

  // Generate / Fork
  const [generating, setGenerating] = useState(false);
  const [forking, setForking] = useState(false);
  const [generateProgress, setGenerateProgress] = useState<CurriculumGenerateProgress | null>(null);

  // The ref owns the current course ID used by async callbacks. Update it in
  // the same action as state so a request can safely inspect it immediately.
  const selectedCourseIdRef = useRef(selectedCourseId);
  const loadedCourseIdRef = useRef<string | null>(null);
  const generateAbortRef = useRef<AbortController | null>(null);

  const selectCourseId = useCallback((courseId: string | null) => {
    selectedCourseIdRef.current = courseId;
    setSelectedCourseId(courseId);
  }, []);

  // Auth state is checked at call sites via localStorage directly
  // to avoid stale closure issues

  const loadCourses = useCallback(async () => {
    setCoursesError(false);
    try {
      setCourses((await fetchCurricula()).curricula || []);
    } catch (err) {
      console.error('Failed to load curricula:', err);
      setCoursesError(true);
    } finally {
      setLoadingCourses(false);
    }
  }, []);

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
    selectCourseId(courseId);
    setCourseError(false);
    // Back before the next course arrived: this one is still here, with the latest read marks.
    if (loadedCourseIdRef.current === courseId) {
      setLoadingCourse(false);
      return;
    }
    setLoadingCourse(true);
    try {
      const [detail, read] = await Promise.all([fetchCurriculumDetail(courseId), loadReadPapers(courseId)]);
      if (courseId !== selectedCourseIdRef.current) return;
      loadedCourseIdRef.current = courseId;
      setCourseDetail(detail);
      setReadPapers(read);
    } catch (err) {
      if (courseId !== selectedCourseIdRef.current) return;
      console.error('Failed to load course:', err);
      loadedCourseIdRef.current = null;
      setCourseDetail(null);
      setCourseError(true);
    } finally {
      if (courseId === selectedCourseIdRef.current) setLoadingCourse(false);
    }
  }, [selectCourseId]);

  /** Back to the course list. A review that is running keeps running. */
  const handleCloseCourse = useCallback(() => {
    selectCourseId(null);
    loadedCourseIdRef.current = null;
    setCourseDetail(null);
    setCourseError(false);
    setLoadingCourse(false);
  }, [selectCourseId]);

  // Toggle paper read (optimistic update)
  const handleToggleRead = useCallback((paperId: string) => {
    setReadPapers((prev) => {
      const wasRead = prev.has(paperId);
      const next = new Set(prev);
      if (wasRead) {
        next.delete(paperId);
      } else {
        next.add(paperId);
      }

      // Save to localStorage
      const courseId = selectedCourseIdRef.current;
      if (courseId) {
        localStorage.setItem(LS_PREFIX + courseId, JSON.stringify([...next]));
      }

      // Sync to server if authenticated
      const authenticated = !!localStorage.getItem('access_token');
      if (authenticated && courseId) {
        updateCurriculumProgress(courseId, paperId, !wasRead).catch((err) => {
          console.error('Failed to sync progress:', err);
          setNotice('읽음 표시를 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.');
          // Rollback on error
          setReadPapers((rollbackPrev) => {
            const rollback = new Set(rollbackPrev);
            if (wasRead) {
              rollback.add(paperId);
            } else {
              rollback.delete(paperId);
            }
            return rollback;
          });
        });
      }

      return next;
    });
  }, []);

  const handleSearchPaper = useCallback((paper: CurriculumPaper) => {
    navigate('/', { state: { researchDraft: paperQuestion(paper) } });
  }, [navigate]);

  // Selected module data. No module in the address, or one this course does not have: the first.
  const selectedModule = useMemo(() => {
    const modules = courseDetail?.modules ?? [];
    return modules.find((m) => m.id === moduleId) ?? modules[0] ?? null;
  }, [courseDetail, moduleId]);
  const selectedModuleId = selectedModule?.id ?? null;

  // Selected paper data
  const selectedPaper = useMemo((): CurriculumPaper | null => {
    if (!courseDetail || !paperId) return null;
    for (const mod of courseDetail.modules) {
      for (const topic of mod.topics) {
        for (const paper of topic.papers) {
          if (paper.id === paperId) return paper;
        }
      }
    }
    return null;
  }, [courseDetail, paperId]);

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
      let total = 0;
      let read = 0;
      for (const topic of mod.topics) {
        for (const paper of topic.papers) {
          total++;
          if (readPapers.has(paper.id)) read++;
        }
      }
      map[mod.id] = { read, total };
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
  }, [loadCourses]);

  // Delete a user's own curriculum
  const handleDelete = useCallback(async (courseId: string) => {
    try {
      await deleteCurriculum(courseId);
      setCourses((prev) => prev.filter((c) => c.id !== courseId));
      setNotice('커리큘럼을 삭제했습니다.');
      return true;
    } catch (err) {
      console.error('Failed to delete curriculum:', err);
      setNotice('커리큘럼을 삭제하지 못했습니다. 잠시 후 다시 시도해 주세요.');
      return false;
    }
  }, []);

  // Generate custom curriculum (3-step pipeline with SSE streaming)
  const handleGenerate = useCallback(async (
    topic: string, difficulty: string, numModules: number,
    options?: { learning_goals?: string; paper_preference?: string },
    onReady?: (courseId: string) => void,
  ) => {
    // Abort any previous generation
    generateAbortRef.current?.abort();
    const abortController = new AbortController();
    generateAbortRef.current = abortController;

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
          setNotice('커리큘럼을 만들었습니다.');
          void loadCourses();
          if (result.course_id) onReady?.(result.course_id);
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
  }, [loadCourses]);

  // ── Deep Review & Bookmark integration ──
  const [reviewingPaperIds, setReviewingPaperIds] = useState<Set<string>>(new Set());
  const [reviewingModuleId, setReviewingModuleId] = useState<string | null>(null);
  type SaveInput = Parameters<typeof saveBookmark>[0];
  const reviewInput = useRef<Omit<SaveInput, 'session_id' | 'report_markdown'> | null>(null);
  const pendingSave = useRef<SaveInput | null>(null);
  const saving = useRef(false);
  const starting = useRef(false);
  const [saveNotice, setSaveNotice] = useState<{ status: 'saving' | 'saved' | 'failed' | 'startError'; id?: string } | null>(null);

  const saveReport = useCallback(async () => {
    const input = pendingSave.current;
    if (!input || saving.current) return;
    saving.current = true;
    setSaveNotice({ status: 'saving' });
    try {
      const result = await saveBookmark(input);
      if (!result?.id) throw new Error('Missing saved record');
      pendingSave.current = null;
      setSaveNotice({ status: 'saved', id: result.id });
    } catch {
      setSaveNotice({ status: 'failed' });
    } finally { saving.current = false; }
  }, []);

  const {
    reviewStatus, reviewProgress, startReview: startReviewHook, resetReview,
  } = useDeepReview({
    autoResetDelay: 0,
    onCompleted: (sessionId, reportMarkdown) => {
      const source = reviewInput.current;
      if (!source) return;
      pendingSave.current = { ...source, session_id: sessionId, report_markdown: reportMarkdown };
      void saveReport();
    },
    onFailed: () => setSaveNotice({ status: 'startError' }),
    onStatusError: status => {
      if (![401, 403, 404].includes(status)) return false;
      setSaveNotice({ status: 'startError' });
      return true;
    },
  });
  const dismissReview = () => {
    if (saving.current) return;
    pendingSave.current = null;
    setSaveNotice(null);
    setReviewingPaperIds(new Set());
    setReviewingModuleId(null);
    resetReview();
  };

  const beginReview = useCallback(async (input: CurriculumPaper[], moduleId: string | null) => {
    const papers = [...new Map(input.map(p => [p.id, p])).values()];
    // Capture the course and original paper ids before the user can move to a different lesson.
    if (!papers.length || starting.current || reviewStatus === 'processing' || pendingSave.current) return;
    starting.current = true;
    setSaveNotice(null);
    setReviewingPaperIds(new Set(papers.map(p => p.id)));
    setReviewingModuleId(moduleId);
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
      setReviewingModuleId(null);
      setReviewingPaperIds(new Set());
    } finally { starting.current = false; }
  }, [reviewStatus, startReviewHook, courseDetail, selectedModuleId]);

  const handleDeepReviewPaper = (paper: CurriculumPaper) => beginReview([paper], null);
  const handleDeepReviewModule = (moduleId: string) => {
    const module = courseDetail?.modules.find(item => item.id === moduleId);
    if (module) return beginReview(module.topics.flatMap(topic => topic.papers), moduleId);
  };

  // Polling is now handled by useDeepReview hook

  // ── Curriculum sharing ──
  const handleShare = useCallback(async (courseId: string) => {
    try {
      const info = await createCurriculumShareLink(courseId);
      // Build full URL from the returned path
      const fullUrl = `${window.location.origin}${info.share_url}`;
      // Copy share URL to clipboard (with fallback)
      try {
        await navigator.clipboard.writeText(fullUrl);
        setNotice('공유 링크를 복사했습니다. 링크를 아는 사람은 누구나 볼 수 있습니다.');
      } catch {
        // Clipboard API failed — show URL so user can copy manually
        window.prompt('아래 공유 링크를 복사하세요.', fullUrl);
        setNotice('공유 링크를 만들었습니다.');
      }
      // Update course list to reflect has_share
      setCourses((prev) =>
        prev.map((c) => (c.id === courseId ? { ...c, has_share: true } : c)),
      );
      return info;
    } catch (err) {
      console.error('Failed to create share link:', err);
      setNotice('공유 링크를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.');
    }
  }, []);

  const handleRevokeShare = useCallback(async (courseId: string) => {
    try {
      await revokeCurriculumShareLink(courseId);
      setCourses((prev) =>
        prev.map((c) => (c.id === courseId ? { ...c, has_share: false } : c)),
      );
      setNotice('공유를 해제했습니다.');
    } catch (err) {
      console.error('Failed to revoke share link:', err);
      setNotice('공유를 해제하지 못했습니다. 링크가 아직 열려 있습니다.');
    }
  }, []);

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
    progressStats,
    generating,
    forking,
    generateProgress,
    reviewStatus,
    saveNotice,
    saveReport,
    dismissReview,
    reviewProgress,
    reviewingPaperIds,
    reviewingModuleId,
    handleSelectCourse,
    handleToggleRead,
    handleSearchPaper,
    handleGenerate,
    handleFork,
    handleDelete,
    handleShare,
    handleRevokeShare,
    notice,
    coursesError, loadCourses,
    courseError, handleCloseCourse,
    handleDeepReviewPaper,
    handleDeepReviewModule,
    getModuleProgress,
  };
}
