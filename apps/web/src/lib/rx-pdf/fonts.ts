// Lazily registers self-hosted Noto Sans Devanagari for @react-pdf/renderer ONLY when Hindi PDF
// generation is requested (AGENTS A2: strictly one language at a time, zero external font CDNs).
let registered = false;
let registerPromise: Promise<void> | null = null;

export const PDF_DEVANAGARI_FONT = 'NotoSansDevanagari';
export const PDF_LATIN_FONT = 'Helvetica';

/** Returns the Devanagari font only when Hindi is selected and the text contains Devanagari glyphs. */
export function pdfFontForText(text: string, language: 'en' | 'hi'): string {
  if (language === 'hi' && /[\u0900-\u097F]/.test(text)) {
    return PDF_DEVANAGARI_FONT;
  }
  return PDF_LATIN_FONT;
}

export async function ensurePdfDevanagariFont(): Promise<void> {
  if (registered) return;
  if (!registerPromise) {
    registerPromise = (async () => {
      const [{ Font }, regularMod, boldMod] = await Promise.all([
        import('@react-pdf/renderer'),
        import(
          '@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-400-normal.woff'
        ),
        import(
          '@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-600-normal.woff'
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
