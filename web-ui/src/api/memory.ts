import { api } from './base';

export interface Memory {
  id: string;
  kind: string;
  text: string;
  created_at: string;
  hits: number;
  /** Absent from a server that is older than this page, during a deploy. */
  source_conversation_id?: string | null;
  source_title?: string | null;
}

export interface Settings {
  auto_learn: boolean;
  updated_at: string | null;
}

export interface Soul {
  user_md: string;
  memories: Memory[];
  markdown: string;
  /** Absent from a server without the switch. */
  settings?: Settings;
}

export const fetchSoul = async (): Promise<Soul> => (await api.get<Soul>('/api/me/soul')).data;

/** Returns the text as stored: the server strips `<` and `>`. */
export const saveUserMd = async (user_md: string): Promise<string> =>
  (await api.put<{ user_md: string }>('/api/me/soul', { user_md })).data.user_md;

export const saveSettings = async (auto_learn: boolean): Promise<Settings> =>
  (await api.put<Settings>('/api/me/memory/settings', { auto_learn })).data;

export const forgetMemory = async (id: string): Promise<void> => {
  await api.delete(`/api/me/soul/memories/${encodeURIComponent(id)}`);
};

export const forgetConversationMemories = async (conversationId: string): Promise<void> => {
  await api.delete(`/api/me/memory/sources/${encodeURIComponent(conversationId)}`);
};

export const forgetAllMemories = async (): Promise<void> => {
  await api.delete('/api/me/soul');
};
