import { Font } from '@react-pdf/renderer';
// Lazily registers self-hosted Noto Sans Devanagari for @react-pdf/renderer ONLY when Hindi PDF
// generation is requested (AGENTS A2: strictly one language at a time, zero external font CDNs).
let registered = false;
let registerPromise: Promise<void> | null = null;

export const PDF_DEVANAGARI_FONT = 'NotoSansDevanagari';
export const PDF_LATIN_FONT = 'Helvetica';

const DEVANAGARI_CHAR_RE = /[\u0900-\u097F\u20B9]/;
const DEVANAGARI_RUN_RE = /([\u0900-\u097F\u20B9]+)/g;

export interface PdfScriptRun {
  text: string;
  fontFamily: string;
}

/** Returns the Devanagari font only when Hindi is selected and the text contains Devanagari glyphs. */
export function pdfFontForText(text: string, language: 'en' | 'hi'): string {
  if (language === 'hi' && DEVANAGARI_CHAR_RE.test(text)) {
    return PDF_DEVANAGARI_FONT;
  }
  return PDF_LATIN_FONT;
}

/**
 * Splits mixed Devanagari + Latin/digit/whitespace strings into per-script runs because the
 * self-hosted Noto Sans Devanagari subset covers U+0900..097F while Helvetica covers Basic Latin.
 */
export function splitPdfScriptRuns(text: string, language: 'en' | 'hi'): PdfScriptRun[] {
  if (language !== 'hi' || !DEVANAGARI_CHAR_RE.test(text)) {
    return [{ text, fontFamily: PDF_LATIN_FONT }];
  }
  const runs: PdfScriptRun[] = [];
  for (const part of text.split(DEVANAGARI_RUN_RE)) {
    if (!part) continue;
    runs.push({
      text: part,
      fontFamily: DEVANAGARI_CHAR_RE.test(part) ? PDF_DEVANAGARI_FONT : PDF_LATIN_FONT,
    });
  }
  return runs.length > 0 ? runs : [{ text, fontFamily: PDF_LATIN_FONT }];
}

export async function ensurePdfDevanagariFont(): Promise<void> {
  if (registered) return;
  if (!registerPromise) {
    registerPromise = (async () => {
      const [regularMod, boldMod] = await Promise.all([
        import(
          '@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-400-normal.woff?inline'
        ),
        import(
          '@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-600-normal.woff?inline'
        ),
      ]);
      Font.register({
        family: PDF_DEVANAGARI_FONT,
        fonts: [
          { src: regularMod.default, fontWeight: 400 },
          { src: boldMod.default, fontWeight: 600 },
        ],
      });
      registered = true;
    })().catch((err: unknown) => {
      registerPromise = null;
      throw err;
    });
  }
  return registerPromise;
}
