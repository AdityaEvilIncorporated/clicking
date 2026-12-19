// Minimal RFC 4180 CSV reader (no dependency). Lines starting with '#' are comments, blank
// lines are skipped. Quoted fields may hold commas, doubled quotes and newlines.

export interface CsvRecord {
  /** 1-based line number where the record starts, for error messages. */
  line: number;
  fields: Record<string, string>;
}

function splitRows(text: string): { line: number; cells: string[] }[] {
  const rows: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  let atRowStart = true;
  let comment = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (atRowStart) {
      atRowStart = false;
      start = line;
      comment = ch === '#';
    }
    if (comment) {
      if (ch === '\n') {
        line++;
        atRowStart = true;
        comment = false;
      }
      continue;
    }
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        if (ch === '\n') line++;
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') {
      cells.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      cells.push(cell);
      if (cells.some((c) => c.trim() !== '')) rows.push({ line: start, cells });
      cells = [];
      cell = '';
      line++;
      atRowStart = true;
    } else cell += ch;
  }
  if (quoted) throw new Error(`line ${String(start)}: unterminated quoted field`);
  if (!comment) {
    cells.push(cell);
    if (cells.some((c) => c.trim() !== '')) rows.push({ line: start, cells });
  }
  return rows;
}

/** Parses CSV text with a header row. Throws if a row has a different number of fields. */
export function parseCsv(text: string, required: readonly string[]): CsvRecord[] {
  const [header, ...rows] = splitRows(text);
  if (header === undefined) throw new Error('CSV is empty');
  const names = header.cells.map((h) => h.trim().toLowerCase());
  const missing = required.filter((r) => !names.includes(r));
  if (missing.length > 0) throw new Error(`CSV header is missing: ${missing.join(', ')}`);
  return rows.map((r) => {
    if (r.cells.length !== names.length) {
      throw new Error(
        `line ${String(r.line)}: expected ${String(names.length)} fields, got ${String(r.cells.length)}`,
      );
    }
    return {
      line: r.line,
      fields: Object.fromEntries(names.map((n, i) => [n, (r.cells[i] ?? '').trim()])),
    };
  });
}
