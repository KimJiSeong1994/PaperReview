import { api } from './base';
import type { Category } from '../components/home/libraryConnections';

export interface ProjectLink {
  kind: Category;
  id: string;
}
export interface ProjectBody {
  name: string;
  goal: string;
  findings: string;
  conflicts: string;
  questions: string;
  entries: ProjectLink[];
}
export interface Project extends ProjectBody {
  id: string;
  revision: number;
  updated_at: string;
}
const path = '/api/me/research-projects';

export async function listProjects(signal: AbortSignal): Promise<Project[]> {
  return (await api.get<Project[]>(path, { signal })).data;
}

export async function saveProject(body: ProjectBody, current?: Project): Promise<Project> {
  if (!current) return (await api.post<Project>(path, body)).data;
  return (await api.put<Project>(path + '/' + encodeURIComponent(current.id), body, {
    params: { revision: current.revision },
  })).data;
}

export async function deleteProject(project: Project) {
  await api.delete(path + '/' + encodeURIComponent(project.id), { params: { revision: project.revision } });
}
