import { createMemoryStorage } from '@clinic-os/station/storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUDIO_ROOT, bundleKey } from '../api/keys';
import { createScribeExtractor } from '../api/extraction';
import { createMemoryScribeStore } from '../api/repo';
import { runSweep } from '../api/wipe';
import { createFetchTransport } from '../ui/capture/transport';
import { CLINIC_A, ENC_A, SESSION, USER_A, discard, finish, harness, putChunk } from './helpers';

/*
 * AGENTS A1.3: no audio, transcript or patient data in logs. Every path below runs with audio
 * bytes and error messages that carry a marker; nothing printed may contain it, nor any id.
 */

const MARKER = 'SYNTHAUDIO';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
let printed: string[] = [];

beforeEach(() => {
  printed = [];
  for (const m of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
    vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
      printed.push(
        args
          .map((a) => (a instanceof Error ? `${a.message} ${a.stack ?? ''}` : String(a)))
          .join(' '),
      );
    });
  }
});
afterEach(() => vi.restoreAllMocks());

function assertClean(bodies: string[]) {
  for (const p of [...printed, ...bodies]) {
    expect(p).not.toContain(MARKER);
    expect(p).not.toContain('transcript');
  }
  for (const p of printed) expect(p).not.toMatch(UUID);
}

describe('no audio or patient data in logs or error bodies', () => {
  it('server: upload, failed extraction, failed storage, discard, sweeper', async () => {
    const bodies: string[] = [];
    const h = harness({
      extractor: {
        id: 'leaky',
        extract: () =>
          Promise.reject(new Error(`${MARKER} DOCTOR: Dolo 650 transcript ${SESSION}`)),
      },
    });
    bodies.push(await (await putChunk(h, 0)).text());
    bodies.push(await (await putChunk(h, 1, { type: 'text/plain' })).text());
    bodies.push(await (await finish(h, [0, 5])).text());
    bodies.push(await (await finish(h, [0])).text());
    bodies.push(await (await discard(h)).text());

    const s2 = '00000000-0000-4000-8000-00000005e552';
    const broken = harness();
    await putChunk(broken, 0, { session: s2 });
    broken.storage.get = () => Promise.reject(new Error(`gcs said ${MARKER}`));
    bodies.push(await (await finish(broken, [0], { session: s2 })).text());

    const memStore = createMemoryScribeStore();
    memStore.encounters.add(`${CLINIC_A}/${ENC_A}`);
    const scribeH = harness({
      extractor: createScribeExtractor({
        resolveProvider: () => ({
          id: 'leaky-vertex',
          network: true,
          transcribe: () => Promise.reject(new Error(`${MARKER} transcript ${SESSION}`)),
          extract: () => Promise.reject(new Error(`${MARKER} transcript ${SESSION}`)),
        }),
        repo: memStore.forRequest({ clinicId: CLINIC_A, userId: USER_A }),
      }),
    });
    await putChunk(scribeH, 0);
    bodies.push(await (await finish(scribeH, [0])).text());

    const storage = createMemoryStorage();
    await storage.put(bundleKey(CLINIC_A, SESSION, 1), MARKER);
    await runSweep({
      storage,
      audit: { recordSweep: () => Promise.reject(new Error(`db said ${MARKER} ${SESSION}`)) },
      now: () => 10 ** 12,
    });
    expect(await storage.list(AUDIO_ROOT)).toHaveLength(1); // swept marker only
    assertClean(bodies);
  });

  it('client transport reduces failures to codes', async () => {
    const t = createFetchTransport({
      fetch: () =>
        Promise.resolve(
          new Response(JSON.stringify({ error: 'session_closed', detail: MARKER }), {
            status: 409,
          }),
        ),
    });
    const out = await t.putChunk(SESSION, SESSION, 0, new TextEncoder().encode(MARKER));
    expect(out).toEqual({ ok: false, retry: false, status: 409, code: 'session_closed' });
    const thrown = createFetchTransport({ fetch: () => Promise.reject(new Error(MARKER)) });
    expect(await thrown.finish(SESSION, SESSION, [0])).toEqual({
      ok: false,
      retry: true,
      status: 0,
    });
    assertClean([JSON.stringify(out)]);
  });
});
