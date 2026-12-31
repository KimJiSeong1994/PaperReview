import axios from 'axios';
import { api, API_BASE_URL } from './base';
import type { HighlightItem } from './base';

export interface ShareSettings {
  mode: 'snapshot' | 'live';
  expires_in_days: number;
  include_report: boolean;
  include_papers: boolean;
  include_highlights: boolean;
  include_highlight_memos: boolean;
  include_notes: boolean;
}

export interface ShareInfo extends Partial<ShareSettings> {
  token: string;
  share_url: string;
  created_at: string;
  expires_at: string;
}

export interface SharedBookmarkData {
  title: string;
  papers: { title?: string; authors?: string[]; year?: number | string; doi?: string; url?: string; pdf_url?: string }[];
  num_papers: number;
  report_markdown?: string;
  created_at: string;
  notes?: string;
  highlights?: (Pick<HighlightItem, 'id' | 'text'> & Partial<HighlightItem>)[];
}

export interface SharePreview {
  content: SharedBookmarkData;
  revision: string;
}

export type ConfirmedShare = ShareSettings & { preview_revision: string };
const sharePath = (id: string) => `/api/bookmarks/${encodeURIComponent(id)}/share`;

export async function previewShare(bookmarkId: string, options: ShareSettings): Promise<SharePreview> {
  return (await api.post<SharePreview>(sharePath(bookmarkId) + '/preview', options)).data;
}

export async function createShareLink(bookmarkId: string, options: ConfirmedShare): Promise<ShareInfo> {
  return (await api.post<ShareInfo>(sharePath(bookmarkId), options)).data;
}

export const revokeShareLink = async (bookmarkId: string) => {
  const response = await api.delete(sharePath(bookmarkId));
  return response.data;
};

export const getSharedBookmark = async (token: string): Promise<SharedBookmarkData> => {
  // Public links never need the reader's credentials.
  return (await axios.get<SharedBookmarkData>(`${API_BASE_URL}/api/shared/${encodeURIComponent(token)}`)).data;
};
