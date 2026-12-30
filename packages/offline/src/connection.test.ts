import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* The shared answer to "is there internet?" (docs/OFFLINE.md). Each test loads the module anew. */

const ORIGIN = 'http://soma.test';
let answers: (path: string) => Promise<Response> | Response;
let asked: string[];
let page: EventTarget & { fetch: typeof fetch; location: { origin: string } };

async function start() {
  vi.resetModules();
  const c = await import('./connection');
  c.installConnection();
  return c;
}

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  answers = () => Response.json({ ok: true });
  page = Object.assign(new EventTarget(), {
    location: { origin: ORIGIN },
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input), ORIGIN);
      asked.push(pathname);
      const given = Promise.resolve(answers(pathname));
      const { signal } = init ?? {};
      if (!signal) return given;
      return Promise.race([
        given,
        new Promise<never>((_, no) =>
          signal.addEventListener('abort', () => no(signal.reason as Error)),
        ),
      ]);
    }) as typeof fetch,
  });
  vi.stubGlobal('window', page);
  vi.stubGlobal('navigator', { onLine: true });
  // Fake timers do not reach the real one.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(new DOMException('late', 'TimeoutError')), ms);
    return stop.signal;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const gone = () => Promise.reject(new TypeError('Failed to fetch'));

describe('connection', () => {
  it('Wi-Fi without internet: a hanging call is known within 10 seconds, and it goes away by itself', async () => {
    const c = await start();
    answers = () => new Promise<Response>(() => undefined);
    void page.fetch('/api/me');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(c.isOffline()).toBe(false);
    await vi.advanceTimersByTimeAsync(6_500);
    expect(c.isOffline()).toBe(true);
    const back = vi.fn();
    c.onBackOnline(back);
    answers = () => Response.json({ ok: true });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(c.isOffline()).toBe(false);
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('asks again after 5, 10, 20, 40, 60 and 60 seconds', async () => {
    await start();
    answers = gone;
    await page.fetch('/api/me').catch(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    asked = [];
    for (const seconds of [5, 10, 20, 40, 60, 60]) {
      await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
      expect(asked).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(asked).toEqual(['/api/health']);
      asked = [];
    }
  });

  it('one address that fails is not "no internet"', async () => {
    const c = await start();
    answers = (path) => (path === '/api/me' ? gone() : Response.json({ ok: true }));
    await expect(page.fetch('/api/me')).rejects.toThrow('Failed to fetch');
    await vi.advanceTimersByTimeAsync(0);
    expect(c.isOffline()).toBe(false);
  });

  it.each([
    [502, 'x', true],
    [504, 'x', true],
    [521, 'x', true],
    [503, 'x', true],
    [503, '{"error":"not set up"}', false],
    [500, 'x', false],
    [401, '{}', false],
  ])('%i with %s from everything: offline is %s', async (status, body, offline) => {
    const c = await start();
    answers = () => new Response(body, { status });
    await page.fetch('/api/me');
    await vi.advanceTimersByTimeAsync(0);
    expect(c.isOffline()).toBe(offline);
  });

  it('the browser says it is back: that counts only when the server answers', async () => {
    const c = await start();
    answers = gone;
    vi.stubGlobal('navigator', { onLine: false });
    page.dispatchEvent(new Event('offline'));
    await vi.advanceTimersByTimeAsync(0);
    vi.stubGlobal('navigator', { onLine: true });
    page.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(c.isOffline()).toBe(true);
    answers = () => Response.json({ ok: true });
    page.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(c.isOffline()).toBe(false);
  });

  it('leaves calls to other places alone', async () => {
    const c = await start();
    answers = gone;
    await expect(page.fetch('https://example.org/x')).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual(['/x']);
    expect(c.isOffline()).toBe(false);
  });
});
