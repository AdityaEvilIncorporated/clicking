import type { ObjectStorage } from '@clinic-os/station/storage';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runSweep } from '../api';
import { AUDIO_ROOT, parseAudioKey } from '../api/keys';
import { BusyError, DB_WAIT_MS, isDbTimeout, STORAGE_WAIT_MS, withLimit } from '../api/limits';
import type { ScribeRepo, SessionTx } from '../api/repo';
import { ENC_A, SESSION, discard, finish, harness, putChunk, type Harness } from './helpers';

/*
 * T-112: storage runs between database transactions. These check what that opens up: another
 * request getting in between, and a failure at any step.
 */

const MIN = 60_000;
const never = () => new Promise<never>(() => undefined);
const keepalive = (h: Harness) =>
  h.app.request(`/api/d/ambient-scribe/encounters/${ENC_A}/sessions/${SESSION}/keepalive`, {
    method: 'POST',
  });
const audio = (h: Harness) => h.storage.list(AUDIO_ROOT);
const kinds = async (h: Harness) => (await audio(h)).map((k) => parseAudioKey(k)?.kind).sort();
const seqs = async (h: Harness) => {
  const key = h.store.sessions.get(SESSION)?.objectKey ?? '';
  return (await h.frames(key)).map((f) => f.seq);
};

/** Runs `before` ahead of the nth session transaction from now (1 = the next). */
function onSession(h: Harness, nth: number, before: () => unknown) {
  const real = h.store.forRequest;
  let n = 0;
  h.store.forRequest = (ctx) => {
    const repo = real(ctx);
    const withSession: ScribeRepo['withSession'] = async (id, o, fn) => {
      n += 1;
      if (n === nth) await before();
      return repo.withSession(id, o, fn);
    };
    return { ...repo, withSession };
  };
  return () => void (h.store.forRequest = real);
}
const down = () => Promise.reject(new Error('db down'));

/** Runs `before` once, ahead of the next put. */
function onPut(h: Harness, before: (key: string) => unknown) {
  const put = h.storage.put.bind(h.storage);
  h.storage.put = async (...args) => {
    h.storage.put = put;
    await before(args[0]);
    return put(...args);
  };
}

/** Minutes from now until the every-minute sweeper has left nothing (null: not within 5). */
async function sweptAfter(h: Harness): Promise<number | null> {
  const t = h.clock.t;
  for (let m = 1; m <= 5; m += 1) {
    h.clock.t = t + m * MIN;
    await runSweep({ storage: h.storage, audit: h.store.sweepAudit, now: () => h.clock.t });
    if ((await audio(h)).length === 0) return m;
  }
  return null;
}

afterEach(() => vi.useRealTimers());

describe('storage is never called inside a session transaction', () => {
  it.each([
    ['upload', (h: Harness) => putChunk(h, 1)],
    ['Finish', (h: Harness) => finish(h, [0])],
    ['keepalive', (h: Harness) => keepalive(h)],
    ['Discard', (h: Harness) => discard(h)],
    ['refusal', (h: Harness) => (h.consent(false), putChunk(h, 1))],
  ])('%s', async (_name, call) => {
    const h = harness();
    await putChunk(h, 0);
    let open = 0;
    let calls = 0;
    let inside = 0; // counted, not thrown: a refusal swallows storage errors
    const real = h.store.forRequest;
    h.store.forRequest = (ctx) => {
      const repo = real(ctx);
      const withSession: ScribeRepo['withSession'] = (id, o, fn) =>
        repo.withSession(id, o, async (s: SessionTx) => {
          open += 1;
          try {
            return await fn(s);
          } finally {
            open -= 1;
          }
        });
      return { ...repo, withSession };
    };
    for (const m of ['put', 'get', 'delete', 'list'] as const) {
      const inner = (h.storage[m] as (...a: unknown[]) => Promise<unknown>).bind(h.storage);
      (h.storage as unknown as Record<string, unknown>)[m] = (...a: unknown[]) => {
        calls += 1;
        if (open > 0) inside += 1;
        return inner(...a);
      };
    }
    expect((await call(h)).status).toBeLessThan(404);
    expect(calls).toBeGreaterThan(0);
    expect(inside).toBe(0);
  });
});

describe('two requests at once', () => {
  it('an upload that lost the race starts again from the winner, and leaves no copy behind', async () => {
    const h = harness();
    await putChunk(h, 0);
    onPut(h, () => putChunk(h, 1));
    expect((await putChunk(h, 2)).status).toBe(201);
    expect(await seqs(h)).toEqual([0, 1, 2]);
    expect(await audio(h)).toHaveLength(1);
  });

  it('an upload whose bundle was replaced while it was reading looks again', async () => {
    const h = harness();
    await putChunk(h, 0);
    const get = h.storage.get.bind(h.storage);
    h.storage.get = async (key) => {
      h.storage.get = get;
      await putChunk(h, 1);
      return get(key);
    };
    expect((await putChunk(h, 2)).status).toBe(201);
    expect(await seqs(h)).toEqual([0, 1, 2]);
  });

  it.each([
    ['Finish', (h: Harness) => finish(h, [0])],
    ['Discard', (h: Harness) => discard(h)],
  ])('an upload written after %s wiped the session is refused and deleted', async (_n, close) => {
    const h = harness();
    await putChunk(h, 0);
    onPut(h, () => close(h));
    const res = await putChunk(h, 1);
    expect(res.status).toBe(409);
    expect(await audio(h)).toEqual([]);
  });

  it('even if that delete fails, the sweeper has it within 5 minutes of Finish', async () => {
    const h = harness();
    await putChunk(h, 0);
    onPut(h, async () => {
      h.clock.t += 20_000; // the upload was slow; Finish came in the middle of it
      await finish(h, [0]);
    });
    const del = h.storage.delete.bind(h.storage);
    // Session transactions: upload 1, Finish 2-4, upload 5. Deletes fail from the upload's last.
    onSession(h, 5, () => {
      h.storage.delete = () => Promise.reject(new Error('gcs 503'));
    });
    expect((await putChunk(h, 1)).status).toBe(409);
    expect(await kinds(h)).toEqual(['bundle']);
    h.storage.delete = del;
    expect(await sweptAfter(h)).not.toBeNull();
  });

  it('a keepalive that finds the session closed takes its marker back', async () => {
    const h = harness();
    await putChunk(h, 0);
    onPut(h, () => discard(h));
    expect((await keepalive(h)).status).toBe(409);
    expect(await audio(h)).toEqual([]);
  });

  it('two keepalives at once always leave the newest marker', async () => {
    const h = harness();
    await putChunk(h, 0);
    const list = h.storage.list.bind(h.storage);
    h.storage.list = async (p) => {
      h.storage.list = list;
      h.clock.t += 5;
      await keepalive(h);
      return list(p);
    };
    expect((await keepalive(h)).status).toBe(200);
    const alive = (await audio(h)).map(parseAudioKey).filter((k) => k?.kind === 'alive');
    expect(alive.map((k) => k?.atMs)).toEqual([h.clock.t]);
  });

  it('a refusal and a Discard at once audit the wipe once and leave no marker', async () => {
    const h = harness();
    await putChunk(h, 0);
    h.consent(false);
    onPut(h, () => discard(h));
    const res = await putChunk(h, 1);
    expect(res.status).toBe(403);
    expect(await audio(h)).toEqual([]);
    expect(h.store.audit).toHaveLength(1);
  });
});

describe('a failure at any step leaves the audio to the sweeper', () => {
  it('Finish stores its marker before the session counts as finished', async () => {
    const h = harness();
    await putChunk(h, 0);
    onPut(h, (key) => {
      expect(parseAudioKey(key)?.kind).toBe('finished');
      expect(h.store.sessions.get(SESSION)?.finishedAt).toBeNull();
    });
    onSession(h, 3, async () => {
      expect(await kinds(h)).toEqual(['bundle', 'finished']);
    });
    expect((await finish(h, [0])).status).toBe(200);
  });

  it('Finish that can not store its marker does not finish the session', async () => {
    const h = harness();
    await putChunk(h, 0);
    onPut(h, () => Promise.reject(new Error('gcs 503')));
    expect((await finish(h, [0])).status).toBeGreaterThanOrEqual(500);
    expect(h.store.sessions.get(SESSION)?.finishedAt).toBeNull();
    expect((await finish(h, [0])).status).toBe(200);
  });

  it.each([
    ['upload, before the row points at it', 2, (h: Harness) => putChunk(h, 1)],
    ['Finish, after its marker', 3, (h: Harness) => finish(h, [0])],
    ['Discard, after its marker', 2, (h: Harness) => discard(h)],
    ['keepalive, after its marker', 2, (h: Harness) => keepalive(h)],
    ['Discard, before its marker', 1, (h: Harness) => discard(h)],
  ])('%s', async (_name, nth, call) => {
    const h = harness();
    await putChunk(h, 0);
    onSession(h, nth, down);
    expect((await call(h)).status).toBe(500);
    expect((await kinds(h)).includes('bundle')).toBe(true);
    expect(await sweptAfter(h)).not.toBeNull();
  });

  it('a refusal whose close fails is still a refusal, and is swept', async () => {
    const h = harness();
    await putChunk(h, 0);
    h.consent(false);
    onSession(h, 2, down);
    const res = await putChunk(h, 1);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'consent_required', wiped: false });
    expect(await sweptAfter(h)).not.toBeNull();
  });

  it('an upload that failed half way can be sent again', async () => {
    const h = harness();
    await putChunk(h, 0);
    const undo = onSession(h, 2, down);
    expect((await putChunk(h, 1)).status).toBe(500);
    undo();
    expect((await putChunk(h, 1)).status).toBe(201);
    expect(await seqs(h)).toEqual([0, 1]);
    expect((await finish(h, [0, 1])).status).toBe(200);
    expect(await audio(h)).toEqual([]); // the unused copy too
  });
});

describe('no wait without a limit', () => {
  it('withLimit ends a wait, and check() stops late work', async () => {
    let late: Promise<void> = Promise.resolve();
    const run = withLimit(5, ({ check }) => {
      late = new Promise((r) => setTimeout(r, 20)).then(check);
      return late;
    });
    await expect(run).rejects.toBeInstanceOf(BusyError);
    await expect(late).rejects.toBeInstanceOf(BusyError);
    await expect(
      withLimit(5, async ({ stop }) => {
        stop();
        await new Promise((r) => setTimeout(r, 20));
        return 'ok';
      }),
    ).resolves.toBe('ok');
  });

  it('recognises a wrapped lock or statement timeout only', () => {
    expect(isDbTimeout({ cause: { code: '55P03' } })).toBe(true);
    expect(isDbTimeout({ code: '57014' })).toBe(true);
    expect(isDbTimeout({ code: '42501' })).toBe(false);
    expect(isDbTimeout(null)).toBe(false);
  });

  it.each([
    ['upload', 'put', (h: Harness) => putChunk(h, 1)],
    ['Finish', 'put', (h: Harness) => finish(h, [0])],
    ['keepalive', 'put', (h: Harness) => keepalive(h)],
    ['Discard', 'put', (h: Harness) => discard(h)],
  ] as const)('%s: storage that never answers is a 504 busy', async (_name, method, call) => {
    const h = harness();
    await putChunk(h, 0);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let asked: () => void = () => undefined;
    const isAsked = new Promise<void>((r) => (asked = r));
    (h.storage as { -readonly [K in keyof ObjectStorage]: ObjectStorage[K] })[method] = () => {
      asked();
      return never();
    };
    const res = call(h);
    await isAsked; // locking the bundle takes real time
    await vi.advanceTimersByTimeAsync(STORAGE_WAIT_MS);
    expect((await res).status).toBe(504);
    expect(await (await res).json()).toEqual({ error: 'busy' });
  });

  it('a scribe gate that never answers is refused as unreadable', async () => {
    const { readScribeLive } = await import('../api/gate');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ctx = (port?: () => Promise<boolean>) =>
      ({ get: () => port }) as unknown as Parameters<typeof readScribeLive>[0];
    const waiting = expect(readScribeLive(ctx(never))).rejects.toBeInstanceOf(BusyError);
    await vi.advanceTimersByTimeAsync(DB_WAIT_MS);
    await waiting;
    await expect(readScribeLive(ctx())).rejects.toThrow('not available');
    await expect(readScribeLive(ctx(() => Promise.resolve(false)))).resolves.toBe(false);
  });
});
