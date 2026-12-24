// The pharmacist's review sheet (T-057): a CSV that opens in any spreadsheet. We fill in the
// substances; a registered pharmacist fills in the facts and their sources and marks each row they
// sign. Only signed rows are read back. Pure, so the admin page runs it in the browser.
import { parseCsv } from './csv';

export interface SheetRow {
  salt: string;
  examples: readonly string[];
  schedule: string | null;
  schedule_source: string | null;
  allergy_groups: readonly string[] | null;
  allergy_words: readonly string[] | null;
  allergy_source: string | null;
  dose_reviewed: boolean | null;
  max_daily_mg: number | null;
  dose_source: string | null;
  pharmacist_name: string | null;
  signed_on: string | null;
}

export interface SignedRow {
  salt: string;
  schedule: 'OTC' | 'H' | 'H1' | 'X' | null;
  schedule_source: string | null;
  allergy_groups: string[] | null;
  allergy_words: string[];
  allergy_source: string | null;
  dose_reviewed: boolean;
  max_daily_mg: number | null;
  dose_source: string | null;
}

const COLUMNS = [
  'substance',
  'example_brands',
  'schedule',
  'schedule_source',
  'allergy_group',
  'allergy_words',
  'allergy_source',
  'highest_daily_dose_mg',
  'dose_source',
  'signed',
  'signed_before',
] as const;

const HELP = [
  '# One row per substance. Fill in only what you have checked, always with its source.',
  '# schedule: OTC, H, H1 or X (Drugs Rules 1945).',
  '# allergy_group: for example penicillins. Several with ; between them. none = no allergy group.',
  '# allergy_words: words a patient record may use for that group, for example penicillin; penicillins.',
  '# highest_daily_dose_mg: for an adult, in mg, digits only. none = no daily limit applies.',
  '# An empty cell means not known: Soma then tells the doctor that it is not checked.',
  '# signed: write yes in every row you sign. Rows without yes are not used.',
];

const norm = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase();
const list = (s: string): string[] => [
  ...new Set(
    s
      .split(';')
      .map(norm)
      .filter((x) => x !== ''),
  ),
];

function cell(value: string): string {
  // A leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@\t]/.test(value) ? `'${value}` : value;
  return /[",\n\r]|^#/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
const uncell = (s: string): string => (/^'[=+\-@]/.test(s) ? s.slice(1) : s);

export function writeReviewSheet(rows: readonly SheetRow[]): string {
  const orNone = (known: boolean, value: string): string => (known ? value || 'none' : '');
  const lines = rows.map((r) =>
    [
      r.salt,
      r.examples.join('; '),
      r.schedule ?? '',
      r.schedule_source ?? '',
      orNone(r.allergy_groups !== null, (r.allergy_groups ?? []).join('; ')),
      (r.allergy_words ?? []).join('; '),
      r.allergy_source ?? '',
      orNone(r.dose_reviewed === true, r.max_daily_mg === null ? '' : String(r.max_daily_mg)),
      r.dose_source ?? '',
      '',
      r.pharmacist_name && r.signed_on ? `${r.pharmacist_name}, ${r.signed_on}` : '',
    ]
      .map(cell)
      .join(','),
  );

  return `\uFEFF${[...HELP, COLUMNS.join(','), ...lines].join('\r\n')}\r\n`;
}
export interface SheetProblem {
  line: number;
  salt: string;
  problem: string;
}

/** Reads the filled-in sheet. Any problem in a signed row is listed; nothing is corrected. */
export function readReviewSheet(text: string): {
  signed: SignedRow[];
  unsigned: number;
  problems: SheetProblem[];
} {
  // A spreadsheet may put quotes and empty cells around the help lines when it saves the file.
  const body = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => !/^"?#/.test(l))
    .join('\n');
  const signed: SignedRow[] = [];
  const problems: SheetProblem[] = [];
  const seen = new Set<string>();
  let unsigned = 0;
  for (const { line, fields } of parseCsv(
    body,
    COLUMNS.filter((c) => c !== 'example_brands' && c !== 'signed_before'),
  )) {
    const f = (name: (typeof COLUMNS)[number]): string => uncell(fields[name] ?? '').trim();
    const salt = norm(f('substance'));
    if (norm(f('signed')) !== 'yes') {
      unsigned += 1;
      continue;
    }
    const bad = (problem: string): void => {
      problems.push({ line, salt, problem });
    };
    if (salt === '') bad('no substance');
    if (seen.has(salt)) bad('the substance is in the sheet twice');
    seen.add(salt);

    const schedule = f('schedule').toUpperCase();
    if (!['', 'OTC', 'H', 'H1', 'X'].includes(schedule)) bad('schedule must be OTC, H, H1 or X');
    const group = f('allergy_group');
    const groups = group === '' ? null : norm(group) === 'none' ? [] : list(group);
    const words = list(f('allergy_words'));
    if (words.length > 0 && (groups ?? []).length === 0) bad('allergy words without a group');
    const dose = norm(f('highest_daily_dose_mg'));
    if (dose !== '' && dose !== 'none' && !(/^\d+(\.\d+)?$/.test(dose) && Number(dose) > 0)) {
      bad('the highest daily dose must be a plain number of mg, or none');
    }
    const source = (name: 'schedule_source' | 'allergy_source' | 'dose_source') => f(name) || null;
    if (schedule !== '' && source('schedule_source') === null) bad('schedule has no source');
    if (groups !== null && source('allergy_source') === null) bad('allergy group has no source');
    if (dose !== '' && source('dose_source') === null) bad('highest daily dose has no source');
    signed.push({
      salt,
      schedule: schedule === '' ? null : (schedule as SignedRow['schedule']),
      schedule_source: source('schedule_source'),
      allergy_groups: groups,
      allergy_words: words,
      allergy_source: source('allergy_source'),
      dose_reviewed: dose !== '',
      max_daily_mg: dose === '' || dose === 'none' ? null : Number(dose),
      dose_source: source('dose_source'),
    });
  }
  return { signed, unsigned, problems };
}
