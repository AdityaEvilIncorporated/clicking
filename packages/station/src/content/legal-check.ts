// A legal page may not go live while it is unfinished (T-062): no blank left in square brackets
// and no draft warning. Every bracket counts, not only capitals: the drafts also have blanks in
// Hindi, numbers to confirm like [30], and notes for the lawyer.
import type { PageValue } from './items';

const BLANK = /\[[^[\]]*\]/g;
const DRAFT_LINE = /draft\s*,?\s*not\s+in\s+force/i;

/** What is still missing, each once, in the order it appears. Empty = ready to publish. */
export function missingInLegal({ title, body }: PageValue): string[] {
  const lines = [title];
  for (const block of body) {
    if (block.type === 'heading') lines.push(block.text);
    else {
      // Joined first: a blank may be split into spans, for example when half of it is bold.
      const spans = block.type === 'list' ? block.items : [block.content];
      for (const line of spans) lines.push(line.map((s) => s.text).join(''));
    }
  }
  const missing = new Set<string>();
  for (const line of lines) {
    if (DRAFT_LINE.test(line)) missing.add('DRAFT, not in force');
    for (const [blank] of line.matchAll(BLANK)) missing.add(blank);
    if (/[[\]]/.test(line.replace(BLANK, ''))) missing.add('a square bracket that is not closed');
  }
  return [...missing];
}
