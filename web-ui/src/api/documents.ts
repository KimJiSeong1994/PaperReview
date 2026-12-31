import type { LocalPdfText } from '../utils/pdfText';
import { api } from './base';

/** Text of the user's own PDF kept on the server, 30 days after its last use. */
export interface StoredDocument {
  id: string;
  title: string;
  page_count: number;
  char_count: number;
  created_at: string;
  last_used_at: string;
}

export const createDocument = async (document: LocalPdfText): Promise<StoredDocument> => (
  (await api.post<StoredDocument>('/api/documents', document)).data
);

export const fetchMyDocuments = async (signal?: AbortSignal): Promise<StoredDocument[]> => {
  const { data } = await api.get<StoredDocument[]>('/api/me/documents', { signal });
  return Array.isArray(data) ? data : [];
};

export const deleteDocument = async (id: string): Promise<void> => {
  await api.delete(`/api/documents/${encodeURIComponent(id)}`);
};

export async function getDocumentPage(id: string, page: number, signal: AbortSignal) {
  const response = await api.get<{ page: number; text: string; page_count: number }>(
    `/api/documents/${encodeURIComponent(id)}/pages/${page}`, { signal },
  );
  return response.data;
}
