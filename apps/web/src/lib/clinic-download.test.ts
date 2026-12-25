import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import { downloadClinic, type DownloadOptions } from './clinic-download';

/** Answers by address without the query, in turn when there are several. */
function api(answers: Record<string, (() => Response)[]>) {
  const calls: string[] = [];
  const fetch = vi.fn((input: RequestInfo | URL) => {
    const url = input as string;
    calls.push(url);
    const queue = answers[url.split('?')[0] ?? ''] ?? [];
    const answer = queue.length > 1 ? queue.shift() : queue[0];
    if (!answer) throw new Error(`no answer for ${url}`);
    return Promise.resolve(answer());
  });
  return { fetch, calls };
}
const json =
  (body: unknown, status = 200) =>
  () =>
    Response.json(body, { status });

const START = json({
  id: 'x1',
  parts: [
    { id: 'patients', title: 'Patients' },
    { id: 'bills', title: 'Bills' },
  ],
});
const NO_BILLS = json({ columns: [], rows: [], next: null });
const NO_FILES = json({ files: [], next: null });

const run = (fetch: DownloadOptions['fetch'], more: Partial<DownloadOptions> = {}) =>
  downloadClinic({
    clinicName: 'Test: Clinic/1',
    signal: new AbortController().signal,
    onStep: () => undefined,
    wait: () => Promise.resolve(),
    now: new Date('2026-12-25T20:00:00Z'),
    ...(fetch ? { fetch } : {}),
    ...more,
  });
const open = async (file: Blob) => unzipSync(new Uint8Array(await file.arrayBuffer()));

describe('downloadClinic', () => {
  it('puts all pages and files into one zip, and says which files were never saved', async () => {
    const { fetch, calls } = api({
      '/api/clinic-export': [START],
      '/api/clinic-export/parts/patients': [
        json({ columns: ['Name', 'Phone'], rows: [['रवि <A&B>', '+919000000001']], next: 'a+b~1' }),
        json({ columns: ['Name', 'Phone'], rows: [['=1+1', null]], next: null }),
      ],
      '/api/clinic-export/parts/bills': [NO_BILLS],
      '/api/clinic-export/files': [
        json({
          files: [
            { id: 'f1', name: 'Prescriptions/रवि 1.pdf' },
            { id: 'f2', name: 'Prescriptions/old.pdf' },
          ],
          next: null,
        }),
      ],
      '/api/clinic-export/files/f1': [() => new Response('PDF')],
      '/api/clinic-export/files/f2': [json({}, 404)],
    });
    const result = await run(fetch);
    // 25 December 20:00 UTC is the 26th in India.
    expect(result).toMatchObject({
      name: 'Test Clinic 1 data 2026-12-26.zip',
      sheets: [{ title: 'Patients', rows: 2 }],
      files: 1,
      missing: 1,
    });
    expect(calls).toContain('/api/clinic-export/parts/patients?export=x1&cursor=a%2Bb%7E1');

    const zip = await open(result.file);
    expect(Object.keys(zip).sort()).toEqual([
      'Clinic records.xlsx',
      'Prescriptions/रवि 1.pdf',
      'Read me.txt',
    ]);
    expect(strFromU8(zip['Prescriptions/रवि 1.pdf'] ?? new Uint8Array())).toBe('PDF');
    const readMe = strFromU8(zip['Read me.txt'] ?? new Uint8Array());
    expect(readMe).toContain('- Patients: 2');
    expect(readMe).toContain('- Prescriptions/old.pdf');

    const book = unzipSync(zip['Clinic records.xlsx'] ?? new Uint8Array());
    const sheet = strFromU8(book['xl/worksheets/sheet1.xml'] ?? new Uint8Array());
    expect(sheet).toContain('रवि &lt;A&amp;B&gt;');
    expect(sheet).toContain('t="inlineStr" s="1"><is><t xml:space="preserve">+919000000001<');
    expect(sheet).toContain('<t xml:space="preserve">=1+1</t>');
    expect(sheet).not.toContain('<f>');
  });

  it('tries again after a lost connection', async () => {
    const { fetch } = api({
      '/api/clinic-export': [START],
      '/api/clinic-export/parts/patients': [
        json({}, 502),
        () => {
          throw new TypeError('network');
        },
        json({ columns: ['Name'], rows: [['A']], next: null }),
      ],
      '/api/clinic-export/parts/bills': [NO_BILLS],
      '/api/clinic-export/files': [NO_FILES],
    });
    expect((await run(fetch)).sheets).toEqual([{ title: 'Patients', rows: 1 }]);
  });

  it('gives no file at all when a part never arrives', async () => {
    const { fetch } = api({
      '/api/clinic-export': [START],
      '/api/clinic-export/parts/patients': [json({}, 500)],
    });
    await expect(run(fetch)).rejects.toThrow('the connection was lost');
  });

  it('says which code is needed, and passes on that it was too often', async () => {
    const code = api({ '/api/clinic-export': [json({ code: 'CODE_NEEDED', method: 'app' }, 403)] });
    await expect(run(code.fetch)).rejects.toMatchObject({ name: 'CodeNeeded', method: 'app' });
    const often = api({
      '/api/clinic-export': [json({ code: 'TOO_MANY_DOWNLOADS', error: 'Too often.' }, 429)],
    });
    await expect(run(often.fetch)).rejects.toThrow('Too often.');
    expect(often.fetch).toHaveBeenCalledTimes(1);
  });

  it('does not try again after a refusal', async () => {
    const { fetch } = api({ '/api/clinic-export': [json({}, 403)] });
    await expect(run(fetch)).rejects.toThrow('Only the clinic’s owner');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('stops when asked', async () => {
    const stop = new AbortController();
    const { fetch } = api({
      '/api/clinic-export': [
        () => {
          stop.abort();
          return START();
        },
      ],
    });
    await expect(run(fetch, { signal: stop.signal })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
