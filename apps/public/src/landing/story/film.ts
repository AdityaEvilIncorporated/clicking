/**
 * The film on the home page, locked by the owner on 30 December 2026. The file is compressed for the
 * web and must stay under 25 MB, the limit of Cloudflare Pages; the page rules allow it through
 * `media-src 'self'`. With `src: null` the page keeps its place with the poster and "Coming soon".
 */
export const FILM: { src: string | null; seconds: number } = { src: '/film/soma.mp4', seconds: 89 };

/** The film and the voice notes scene name two hospitals. This line stays with both. */
export const HOSPITAL_NOTE =
  'The hospitals named use other tools, not Soma, and have no link with AnAtom.';
