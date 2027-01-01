import type { CreatedConversation } from './conversations';
import type { Project } from './researchProjects';
import { api } from './base';

export type FirstMode = 'auto' | 'discuss' | 'search';
export type ThreadProject = Pick<Project, 'id' | 'name' | 'revision'>;
const base = '/api/me/research-projects';

export async function startProjectThread(project: Project | undefined, message: string, mode: FirstMode, signal: AbortSignal) {
  const target = project ? { project_id: project.id, project_revision: project.revision } : { new_project: true };
  return (await api.post<CreatedConversation & { project_id: string; project_revision: number }>(
    base + '/conversations', { ...target, message, mode }, { signal },
  )).data;
}

export async function addProjectPapers(project: ThreadProject, conversation: string, seq: number, ranks: number[], signal: AbortSignal) {
  return (await api.post<{ bookmark_ids: string[]; project_revision: number }>(
    base + '/' + encodeURIComponent(project.id) + '/papers', {
      project_revision: project.revision, conversation_id: conversation, search_seq: seq, paper_indices: ranks,
    }, { signal },
  )).data;
}
