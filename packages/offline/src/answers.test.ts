import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* What an approved computer keeps of the day (docs/OFFLINE.md). Made-up names only. */

const ORIGIN = 'http://soma.test';
const CLINIC = '00000000-0000-4000-8000-00000000000a';
const VISIT = '00000000-0000-4000-8000-0000000000e1';
const OLD_VISIT = '00000000-0000-4000-8000-0000000000e2';
const DOCTOR = { clinicId: CLINIC, userId: '00000000-0000-4000-8000-0000000000d1' };
const NURSE = { clinicId: CLINIC, userId: '00000000-0000-4000-8000-0000000000d2' };
const NAME = 'Test Kavya Rao';
/** 11:30 in India. */
const MORNING = Date.parse('2026-12-30T06:00:00Z');

let down: boolean;
let asked: string[];
let page: EventTarget & { fetch: typeof fetch; location: { origin: string } };

async function start({ approved = true } = {}) {
  vi.resetModules();
  const o = await import('./index');
  if (approved) o.rememberComputer(CLINIC, 'c1');
  o.installConnection();
  o.installKeptAnswers({
    always: [/^\/api\/queue$/],
    ofToday: [/^\/api\/visit\/(.+)$/],
    shortened: [],
  });
  return o;
}
/** The copy is written after the answer is given. */
const written = () => new Promise((r) => setTimeout(r, 20));
const at = (time: number) => vi.spyOn(Date, 'now').mockReturnValue(time);
const read = async (path: string) => (await page.fetch(path)).text();

async function rawRows(): Promise<unknown[]> {
  if ((await indexedDB.databases()).length === 0) return [];
  const { openStore } = await import('./store');
  const db = await openStore();
  return Promise.all(
    [...db.objectStoreNames].map(
      (name) =>
        new Promise((resolve) => {
          const r = db.transaction(name).objectStore(name).getAll();
          r.onsuccess = () => resolve(r.result);
        }),
    ),
  );
}

beforeEach(() => {
  down = false;
  asked = [];
  const saved = new Map<string, string>();
  page = Object.assign(new EventTarget(), {
    location: { origin: ORIGIN },
    localStorage: {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => void saved.set(k, v),
      removeItem: (k: string) => void saved.delete(k),
    },
    fetch: (async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), ORIGIN);
      asked.push(pathname);
      if (down) throw new TypeError('Failed to fetch');
      return Response.json({ path: pathname, name: NAME });
    }) as typeof fetch,
  });
  vi.stubGlobal('window', page);
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('indexedDB', new IDBFactory());
  at(MORNING);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the kept day', () => {
  it('gives the last answer, with its time, when the server is gone', async () => {
    const o = await start();
    await o.personConfirmed(DOCTOR);
    await read('/api/queue');
    await written();
    down = true;
    at(MORNING + 60_000);
    const res = await page.fetch('/api/queue');
    expect(await res.text()).toContain(NAME);
    expect(res.headers.get(o.AS_OF_HEADER)).toBe('2026-12-30T06:00:00.000Z');
    // Known to be gone: the next one does not even try.
    asked = [];
    await read('/api/queue');
    expect(asked).toEqual([]);
  });

  it('is unreadable on the disk', async () => {
    const o = await start();
    await o.personConfirmed(DOCTOR);
    await read('/api/queue');
    await written();
    const rows = await rawRows();
    const words = JSON.stringify(rows, (_k, v: unknown) =>
      v instanceof ArrayBuffer ? Buffer.from(v).toString('latin1') : v,
    );
    expect(words).toContain('/api/queue');
    expect(words).not.toMatch(/Kavya|Rao/);
    const keys = rows.flat().filter((r) => r instanceof CryptoKey);
    expect(keys.map((k) => k.extractable)).toEqual([false]);
  });

  it('keeps nothing before the server confirmed the person, or on a computer that is not approved', async () => {
    const o = await start();
    await read('/api/queue');
    await written();
    expect(await rawRows()).toEqual([]);
    const other = await start({ approved: false });
    other.forgetComputer(CLINIC);
    await read('/api/queue');
    await other.forgetDay();
    await written();
    expect(await rawRows()).toEqual([]);
    expect(o.anyComputer()).toBe(false);
    down = true;
    await expect(page.fetch('/api/queue')).rejects.toThrow('Failed to fetch');
  });

  it('keeps the visits of today only', async () => {
    const o = await start();
    await o.personConfirmed(DOCTOR);
    o.setTodaysIds([VISIT]);
    await read(`/api/visit/${VISIT}`);
    await read(`/api/visit/${OLD_VISIT}`);
    await written();
    expect([...(await o.keptPaths(DOCTOR)).keys()]).toEqual([`/api/visit/${VISIT}`]);
  });

  it.each([
    ['the next day in India', Date.parse('2026-12-30T18:31:00Z')],
    ['a clock set back', MORNING - 60 * 60_000],
  ])('is deleted: %s', async (_what, later) => {
    const o = await start();
    await o.personConfirmed(DOCTOR);
    await read('/api/queue');
    await written();
    down = true;
    at(later);
    await expect(page.fetch('/api/queue')).rejects.toThrow('Failed to fetch');
    expect((await rawRows()).flat()).toEqual([]);
  });

  it('is locked after 24 hours, whatever the day', async () => {
    const { stillUsable } = await import('./answers');
    expect(stillUsable(MORNING, MORNING + 60_000)).toBe(true);
    expect(stillUsable(MORNING, MORNING + 24 * 60 * 60_000)).toBe(false);
  });

  it('goes at sign-out and when someone else signs in', async () => {
    const o = await start();
    await o.personConfirmed(DOCTOR);
    await read('/api/queue');
    await written();
    await o.personConfirmed(NURSE);
    expect((await o.keptPaths(DOCTOR)).size).toBe(0);
    await read('/api/queue');
    await written();
    expect((await o.keptPaths(NURSE)).size).toBe(1);
    await o.forgetDay();
    expect((await rawRows()).flat()).toEqual([]);
  });

  it('an answer that arrives after the sign-out is not kept', async () => {
    const o = await start();
    await o.personConfirmed(DOCTOR);
    const { writeAnswer } = await import('./store');
    await o.forgetDay();
    await writeAnswer(DOCTOR, '/api/queue', NAME, MORNING);
    expect((await o.keptPaths(DOCTOR)).size).toBe(0);
  });

  it('does not cover up one address that fails while the server is there', async () => {
    const o = await start();
    await o.personConfirmed(DOCTOR);
    await read('/api/queue');
    await written();
    const real = page.fetch;
    expect(real).toBeDefined();
    vi.resetModules();
    const again = await import('./index');
    page.fetch = (async (input: RequestInfo | URL) =>
      String(input).includes('health')
        ? Response.json({ ok: true })
        : new Response('bad gateway', { status: 502 })) as typeof fetch;
    again.installConnection();
    again.installKeptAnswers({ always: [/^\/api\/queue$/], ofToday: [], shortened: [] });
    expect((await page.fetch('/api/queue')).status).toBe(502);
  });
});
