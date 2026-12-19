let devanagariLoadPromise: Promise<void> | null = null;

/**
 * Dynamically loads self-hosted Noto Sans Devanagari ONLY when Hindi is selected.
 * Keeps English clinical views lightweight and avoids mixing fonts/languages.
 */
export function loadDevanagariFont(): Promise<void> {
  if (!devanagariLoadPromise) {
    devanagariLoadPromise = import('./styles/devanagari.css')
      .then(() => undefined)
      .catch((err: unknown) => {
        devanagariLoadPromise = null;
        throw err;
      });
  }
  return devanagariLoadPromise;
}
