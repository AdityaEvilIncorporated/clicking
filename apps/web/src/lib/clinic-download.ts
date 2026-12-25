// "Download all data" (T-145): asks the API for one page after another and makes the file here, so a
// big clinic doesn't hold up the server. Nothing is saved unless every record arrived.
import { strToU8, Zip, ZipPassThrough } from 'fflate';
import { makeXlsx, type Cell, type Sheet } from './xlsx';

export interface ClinicDownload {
  file: Blob;
  name: string;
  /** Rows in the Excel file, by sheet. */
  sheets: { title: string; rows: number }[];
  files: number;
  /** Prescriptions and reports whose file was never saved. Their contents are in the Excel file. */
  missing: number;
}

export interface DownloadOptions {
  clinicName: string;
  signal: AbortSignal;
  /** What is being fetched, in words. */
  onStep: (step: string) => void;
  fetch?: typeof fetch;
  /** Waits before a try again; tests make it short. */
  wait?: (ms: number) => Promise<void>;
  now?: Date;
}

/** Files fetched at the same time. */
const AT_ONCE = 4;
const TRIES = 4;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

class NotThere extends Error {}

/** Says what went wrong in words for the screen. */
export class DownloadError extends Error {
  override readonly name = 'DownloadError';
}

/** The server wants a new code first: from the authenticator app, or from an email. */
export class CodeNeeded extends Error {
  override readonly name = 'CodeNeeded';
  constructor(readonly method: 'app' | 'email') {
    super('Enter a new code first');
  }
}

interface Refusal {
  code?: string;
  error?: string;
  method?: 'app' | 'email';
}

export async function downloadClinic(options: DownloadOptions): Promise<ClinicDownload> {
  const { clinicName, signal, onStep } = options;
  const send = options.fetch ?? ((input, init) => fetch(input, init));
  const wait = options.wait ?? pause;
  const now = options.now ?? new Date();

  /** A lost connection or a busy server is tried again; a refusal is not. */
  async function get<T>(
    path: string,
    read: (res: Response) => Promise<T>,
    method = 'GET',
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      signal.throwIfAborted();
      let refused: Error | null = null;
      try {
        const res = await send(path, { method, credentials: 'include', signal });
        if (res.ok) return await read(res);
        if (res.status === 404) throw new NotThere();
        if (res.status === 401) {
          refused = new DownloadError('You were signed out. Sign in and try again.');
        } else if (res.status < 500) {
          const body = (await res.json().catch(() => ({}))) as Refusal;
          if (body.code === 'CODE_NEEDED') refused = new CodeNeeded(body.method ?? 'email');
          else if (body.code === 'TOO_MANY_DOWNLOADS') refused = new DownloadError(body.error);
          else if (res.status === 403)
            refused = new DownloadError('Only the clinic’s owner can download all data.');
          else refused = new DownloadError('The download could not be finished. Try again.');
        }
      } catch (err) {
        if (err instanceof NotThere) throw err;
        signal.throwIfAborted();
      }
      if (refused) throw refused;
      if (attempt === TRIES)
        throw new DownloadError('The download stopped because the connection was lost. Try again.');
      await wait(1000 * 2 ** (attempt - 1));
    }
  }
  const json = <T>(res: Response) => res.json() as Promise<T>;

  onStep('Starting');
  const started = await get(
    '/api/clinic-export',
    json<{ id: string; parts: { id: string; title: string }[] }>,
    'POST',
  );

  /** Every page of one list. */
  async function all<P extends { next: string | null }>(path: string, take: (page: P) => void) {
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams({ export: started.id, ...(cursor ? { cursor } : {}) });
      const page: P = await get(`${path}?${query.toString()}`, json<P>);
      take(page);
      cursor = page.next;
    } while (cursor);
  }

  const sheets: Sheet[] = [];
  for (const part of started.parts) {
    onStep(`Collecting: ${part.title}`);
    let columns: string[] = [];
    const rows: Cell[][] = [];
    await all<{ columns: string[]; rows: Cell[][]; next: string | null }>(
      `/api/clinic-export/parts/${part.id}`,
      (page) => {
        if (columns.length === 0) columns = page.columns;
        for (const row of page.rows) rows.push(row);
      },
    );
    if (rows.length > 0) sheets.push({ title: part.title, columns, rows });
  }

  const list: { id: string; name: string }[] = [];
  await all<{ files: { id: string; name: string }[]; next: string | null }>(
    '/api/clinic-export/files',
    (page) => {
      list.push(...page.files);
    },
  );

  const pieces: BlobPart[] = [];
  let failed: Error | null = null;
  const zip = new Zip((err, chunk) => {
    if (err) failed = err;
    else pieces.push(chunk as Uint8Array<ArrayBuffer>);
  });
  // Stored as they are: PDFs, pictures and the Excel file are compressed already.
  const add = (name: string, bytes: Uint8Array) => {
    const entry = new ZipPassThrough(name);
    entry.mtime = now;
    zip.add(entry);
    entry.push(bytes, true);
  };

  const missing: string[] = [];
  let done = 0;
  let nextFile = 0;
  const step = () => {
    if (list.length > 0) onStep(`Collecting files: ${done} of ${list.length}`);
  };
  step();
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let file = list[nextFile++]; file; file = list[nextFile++]) {
        const query = new URLSearchParams({ export: started.id }).toString();
        try {
          const bytes = await get(`/api/clinic-export/files/${file.id}?${query}`, (res) =>
            res.arrayBuffer(),
          );
          add(file.name, new Uint8Array(bytes));
        } catch (err) {
          if (!(err instanceof NotThere)) throw err;
          missing.push(file.name);
        }
        done += 1;
        step();
      }
    }),
  );

  onStep('Making the file');
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
  if (sheets.length > 0) add('Clinic records.xlsx', makeXlsx(sheets));
  const counts = sheets.map(({ title, rows }) => ({ title, rows: rows.length }));
  add('Read me.txt', strToU8(readMe({ clinicName, day, counts, files: list.length, missing })));
  zip.end();
  if (failed) throw new DownloadError('The file could not be made. Try again.');
  signal.throwIfAborted();

  const safeName = clinicName.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim() || 'Clinic';
  return {
    file: new Blob(pieces, { type: 'application/zip' }),
    name: `${safeName} data ${day}.zip`,
    sheets: counts,
    files: list.length - missing.length,
    missing: missing.length,
  };
}

function readMe(about: {
  clinicName: string;
  day: string;
  counts: { title: string; rows: number }[];
  files: number;
  missing: string[];
}): string {
  const lines = [
    `${about.clinicName}: all clinic data, downloaded on ${about.day}`,
    '',
    'This holds private patient records. Keep it where only you can open it.',
    '',
    'Clinic records.xlsx opens in Excel or Google Sheets. It holds:',
    ...about.counts.map(({ title, rows }) => `- ${title}: ${rows}`),
    ...(about.counts.length === 0 ? ['- nothing yet'] : []),
    '',
    `The folders hold the prescription PDFs and lab reports: ${about.files - about.missing.length}`,
    '',
    'Not in here: recordings (they are deleted within 5 minutes), the activity log, sign-in details,',
    'settings, check-in requests that reception never confirmed, and the list of WhatsApp messages.',
  ];
  if (about.missing.length > 0) {
    lines.push(
      '',
      'These were never saved as a file. What they say is in Clinic records.xlsx:',
      ...about.missing.map((name) => `- ${name}`),
    );
  }
  // Notepad on older Windows needs both characters.
  return lines.join('\r\n');
}

/** Hands the file to the browser's own download. */
export function saveFile(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // Safari still reads it after the click.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
