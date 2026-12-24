// The published texts of the site (T-071 routes). A page starts with its built-in words and only
// changes for something that was published, so nothing moves while the API is away.
import { useEffect, useState } from 'react';

export type ContentLang = 'en' | 'hi';

export interface Span {
  text: string;
  bold?: true;
  href?: string;
}
export type Block =
  | { type: 'heading'; level: 2 | 3; text: string }
  | { type: 'paragraph'; content: Span[] }
  | { type: 'list'; ordered: boolean; items: Span[][] };

export interface PageText {
  title: string;
  body: Block[];
}

export interface Published<T> {
  value: T | null;
  lang: ContentLang;
  /** null = not published. */
  version: number | null;
  published_at: string | null;
}

export interface PublishedImage {
  url: string;
  width: number;
  height: number;
}

export interface SiteContent {
  items: Record<string, Published<unknown>>;
  pages: { key: string; title: string; lang: ContentLang; version: number | null }[];
}

export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** null until the answer is here, and for good when it never comes. */
export function useSiteContent(lang: ContentLang = 'en', initial?: SiteContent) {
  const [site, setSite] = useState<SiteContent | null>(initial ?? null);
  useEffect(() => {
    let stale = false;
    getJson<SiteContent>(`/api/public/content?lang=${lang}`)
      .then((found) => {
        if (!stale && found.items && found.pages) setSite(found);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [lang]);
  return site;
}

/** A published short text, or null. */
export function publishedText(site: SiteContent | null, key: string): string | null {
  const item = site?.items[key];
  const value = item?.version ? (item.value as { text?: unknown } | null) : null;
  return typeof value?.text === 'string' ? value.text : null;
}

export function publishedImage(site: SiteContent | null, key: string): PublishedImage | null {
  const item = site?.items[key];
  return item?.version ? ((item.value as PublishedImage | null) ?? null) : null;
}

export const isPublished = (site: SiteContent | null, key: string) =>
  site?.pages.some((p) => p.key === key && p.version !== null) ?? false;

/** A page in full, fetched only when it is published. */
export function usePublishedPage(site: SiteContent | null, key: string): PageText | null {
  const published = isPublished(site, key);
  const [page, setPage] = useState<PageText | null>(null);
  useEffect(() => {
    if (!published) return;
    let stale = false;
    getJson<Published<PageText>>(`/api/public/content/${key}?lang=en`)
      .then((found) => {
        if (!stale && found.version && found.value) setPage(found.value);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [key, published]);
  return page;
}
