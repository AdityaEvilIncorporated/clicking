// The content store routes (T-071), as the Website and Legal pages screens use them.
import { requestJson } from '../../lib/admin-api/client';
import type { RichBlock } from './rich';

export type ContentLang = 'en' | 'hi';
export type ContentKind = 'text' | 'page' | 'legal' | 'image';

export interface TextValue {
  text: string;
}
export interface PageValue {
  title: string;
  body: RichBlock[];
}
export interface ImageValue {
  type: string;
  width: number;
  height: number;
  data: string;
}
export type ContentValue = TextValue | PageValue | ImageValue;

export interface LanguageState {
  lang: ContentLang;
  draft_saved_at: string | null;
  version: number | null;
  published_at: string | null;
}

export interface ContentListItem {
  key: string;
  kind: ContentKind;
  label: string;
  max: number;
  languages: LanguageState[];
}

export interface ContentListResponse {
  can_publish: boolean;
  items: ContentListItem[];
}

export interface ContentDetail {
  can_publish: boolean;
  key: string;
  lang: ContentLang;
  kind: ContentKind;
  label: string;
  max: number;
  built_in: ContentValue | null;
  draft: { value: ContentValue; revision: string; updated_at: string } | null;
  version: { version: number; published_at: string; value: ContentValue } | null;
  versions: { version: number; published_at: string; restored_from: number | null }[];
  /** What a legal text still needs before it may go live. */
  missing: string[];
}

export interface SavedDraft {
  revision: string;
  value: ContentValue;
  /** Parts of a picture that were left out. */
  removed: string[];
  missing: string[];
}

const path = (key: string) => `/api/admin/content/${encodeURIComponent(key)}`;
const send = <T>(method: string, url: string, body: object) =>
  requestJson<T>(url, { method, body: JSON.stringify(body) });

export const listContent = () => requestJson<ContentListResponse>('/api/admin/content');

export const openContent = (key: string, lang: ContentLang, version?: number) =>
  requestJson<ContentDetail>(
    `${path(key)}?lang=${lang}${version === undefined ? '' : `&version=${version}`}`,
  );

export const saveDraft = (
  key: string,
  lang: ContentLang,
  revision: string | null,
  value: unknown,
) => send<SavedDraft>('PUT', `${path(key)}/draft`, { lang, revision, value });

export const publishDraft = (key: string, lang: ContentLang, revision: string) =>
  send<{ version: number }>('POST', `${path(key)}/publish`, { lang, revision });

export const restoreVersion = (key: string, lang: ContentLang, version: number) =>
  send<{ version: number }>('POST', `${path(key)}/restore`, { lang, version });
