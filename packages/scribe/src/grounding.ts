// Step 1 of the deterministic post-processor (docs/04 §3.2): is a source_quote really in the
// transcript, and who said it? Pure TypeScript, no LLM.
import { tokenize } from './tokens';
import type { Speaker, TranscriptLine } from './transcript';

/** Below this share of quote words found (in order) in one transcript line, a row is UNGROUNDED. */
export const GROUNDING_MIN = 0.7;
/** Max skipped transcript tokens allowed inside a matched quote's contiguous window. */
export const GROUNDING_MAX_GAP = 1;

export interface Grounding {
  /** Share of the quote's words found in order inside the best line (0..1). */
  overlap: number;
  grounded: boolean;
  /** Index of the best line, or null when nothing overlaps. */
  line: number | null;
  /** Speaker of the best line ('unknown' when ungrounded). */
  speaker: Speaker;
  /**
   * The quote words that really occur in that line, in order. Later checks read numbers only from
   * these, so a number the model inserted into its own quote is not evidence.
   */
  evidence: string[];
}

const NONE: Grounding = {
  overlap: 0,
  grounded: false,
  line: null,
  speaker: 'unknown',
  evidence: [],
};

/** Longest common subsequence of two token lists; returns the matched tokens of `a` in order. */
export function lcsTokens(a: readonly string[], b: readonly string[]): string[] {
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0) return [];
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    const row = dp[i] as number[];
    const below = dp[i + 1] as number[];
    for (let j = m - 1; j >= 0; j -= 1) {
      row[j] =
        a[i] === b[j]
          ? (below[j + 1] as number) + 1
          : Math.max(below[j] as number, row[j + 1] as number);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push(a[i] as string);
      i += 1;
      j += 1;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return out;
}

/**
 * Finds the longest ordered subsequence of `q` inside a contiguous window of `lineTokens`
 * containing at most `maxGap` unmatched transcript tokens between the first and last match.
 */
export function windowedLcsTokens(
  q: readonly string[],
  lineTokens: readonly string[],
  maxGap = GROUNDING_MAX_GAP,
): string[] {
  const n = q.length;
  const m = lineTokens.length;
  if (n === 0 || m === 0) return [];
  const qSet = new Set(q);
  let best: string[] = [];

  for (let start = 0; start < m; start += 1) {
    if (!qSet.has(lineTokens[start] as string)) continue;
    let prevRow = new Array<number>(n + 1).fill(0);
    let bestEnd = start - 1;
    let bestLen = 0;

    for (let end = start; end < m; end += 1) {
      const tok = lineTokens[end] as string;
      const curRow = new Array<number>(n + 1).fill(0);
      for (let i = 1; i <= n; i += 1) {
        curRow[i] =
          q[i - 1] === tok
            ? (prevRow[i - 1] as number) + 1
            : Math.max(prevRow[i] as number, curRow[i - 1] as number);
      }
      prevRow = curRow;
      const len = curRow[n] as number;
      if (end - start + 1 - len > maxGap) break;
      if (len > bestLen) {
        bestLen = len;
        bestEnd = end;
      }
    }

    if (bestLen > best.length && bestEnd >= start) {
      best = lcsTokens(q, lineTokens.slice(start, bestEnd + 1));
      if (best.length === n) break;
    }
  }
  return best;
}

/**
 * Finds the transcript line that best supports `quote` (contiguous window with small gap).
 * Ties go to a line NOT spoken by the doctor, so an ambiguous quote never becomes a doctor's order.
 */
export function groundQuote(quote: string | null, lines: readonly TranscriptLine[]): Grounding {
  if (quote === null) return NONE;
  const q = tokenize(quote);
  if (q.length === 0) return NONE;
  let best: Grounding = NONE;
  lines.forEach((line, index) => {
    const evidence = windowedLcsTokens(q, line.tokens);
    const overlap = evidence.length / q.length;
    if (overlap === 0) return;
    const better =
      overlap > best.overlap ||
      (overlap === best.overlap && best.speaker === 'doctor' && line.speaker !== 'doctor');
    if (better) {
      best = {
        overlap,
        grounded: overlap >= GROUNDING_MIN,
        line: index,
        speaker: line.speaker,
        evidence,
      };
    }
  });
  return best;
}
