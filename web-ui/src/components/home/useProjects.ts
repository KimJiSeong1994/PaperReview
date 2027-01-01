import { useEffect, useState } from 'react';
import { listProjects, type Project } from '../../api/researchProjects';

export function useProjects(id?: string, browse = false) {
  const [projects, setProjects] = useState<Project[]>();
  const [picker, setPicker] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const requested = browse || picker || Boolean(id);
  useEffect(() => {
    if (!requested || projects) return;
    const controller = new AbortController();
    listProjects(controller.signal).then(list => {
      if (!controller.signal.aborted) setProjects(list);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [requested, projects, attempt]);
  return {
    projects, setProjects, picker, setPicker, failed,
    retry: () => { setFailed(false); setProjects(undefined); setAttempt(n => n + 1); },
    active: browse && !id ? projects?.[0] : projects?.find(item => item.id === id),
  };
}
