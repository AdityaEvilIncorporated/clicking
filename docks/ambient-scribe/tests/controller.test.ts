import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { beforeAll, describe, expect, it } from 'vitest';
import { AUDIO_ROOT, parseAudioKey } from '../api/keys';
import { AUDIO_LIMIT_MS, IDLE_MS } from '../api/wipe';
import { ABANDONED_MS, CUT_OFF_MS, sweepExpiredSessions } from '../ui/capture/expiry';
import { openChunkBuffer, type ChunkBuffer } from '../ui/capture/buffer';
import {
  CONTACT_CHECK_MS,
  createCaptureController,
  FINISH_UPLOAD_WINDOW_MS,
  type CaptureController,
  type ControllerDeps,
} from '../ui/capture/controller';
import type { RecorderLike } from '../ui/capture/recorder';
import { createFetchTransport, type ScribeTransport } from '../ui/capture/transport';
import type { SpeechMonitor } from '../ui/capture/vad';
import { CLINIC_A, ENC_A, ENC_B, harness, type Harness } from './helpers';

beforeAll(() => {
  (globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange;
});

const CHUNK_MS = 25;
let n = 0;
const ids = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

/** MediaRecorder stand-in: each segment yields a small synthetic "WebM" blob. */
function fakeRecorderFactory() {
  let seg = 0;
  return () => {
    const r: RecorderLike = {
      state: 'inactive',
      ondataavailable: null,
      onstop: null,
      start() {
        r.state = 'recording';
      },
      stop() {
        r.state = 'inactive';
        const body = `\x1aE\xdf\xa3SYNTHAUDIO-seg-${seg++}`.padEnd(120, '.');
        r.ondataavailable?.({ data: new Blob([body], { type: 'audio/webm' }) });
        r.onstop?.();
      },
    };
    return r;
  };
}

const fakeStream = () =>
  ({ getTracks: () => [{ stop: () => undefined }] }) as unknown as MediaStream;

/** Fetch transport into the real dock API (memory storage + repo), with an offline switch. */
function wire(h: Harness) {
  const net = { online: true };
  const transport = createFetchTransport({
    fetch: async (url, init) =>
      net.online ? h.app.request(url, init) : Promise.reject(new TypeError('Failed to fetch')),
  });
  return { transport, net };
}

interface Setup {
  h: Harness;
  buffer: ChunkBuffer;
  transport: ScribeTransport;
  net: { online: boolean };
  make: (over?: Partial<ControllerDeps>) => CaptureController;
  indexedDB: IDBFactory;
}

async function setup(over: Partial<ControllerDeps> = {}): Promise<Setup> {
  const h = harness();
  const indexedDB = new IDBFactory();
  const buffer = await openChunkBuffer({ indexedDB });
  const { transport, net } = wire(h);
  const make = (o: Partial<ControllerDeps> = {}) =>
    createCaptureController({
      encounterId: ENC_A,
      buffer,
      transport,
      getUserMedia: () => Promise.resolve(fakeStream()),
      recorderFactory: fakeRecorderFactory(),
      chunkMs: CHUNK_MS,
      newId: ids,
      supported: () => true,
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
      ...over,
      ...o,
    });
  return { h, buffer, transport, net, make, indexedDB };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean | Promise<boolean>, ms = 3_000) {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timed out');
    await wait(5);
  }
}

describe('capture controller (fake mic, real API in memory)', () => {
  it('records, uploads in order, finishes, shows the draft and leaves no audio anywhere', async () => {
    const { h, buffer, make } = await setup();
    const c = make();
    await c.start();
    expect(c.getState().phase).toBe('recording');
    await wait(CHUNK_MS * 3 + 10);
    await c.finish();
    const s = c.getState();
    expect(s.phase).toBe('done');
    expect((s.draft as { medications: unknown[] }).medications).toHaveLength(1);
    expect(await h.storage.list(AUDIO_ROOT)).toEqual([]);
    expect(await buffer.listSessions()).toEqual([]);
    expect(h.store.audit.map((a) => a.metadata.reason)).toEqual(['extracted']);
    const session = [...h.store.sessions.values()][0];
    expect(session?.chunkCount).toBeGreaterThanOrEqual(3);
  });

  it('drops silent segments before upload (VAD) and finishes with the gaps', async () => {
    const script = [true, false, true, false, false, true, true, true];
    let i = 0;
    const monitor: SpeechMonitor = {
      failed: false,
      hadSpeech: () => Promise.resolve(script[i++] ?? true),
      stop: () => Promise.resolve(),
    };
    const { h, make } = await setup({
      loadDetector: () =>
        Promise.resolve({
          process: () => Promise.resolve(0),
          reset: () => undefined,
          release: () => Promise.resolve(),
        }),
      startMonitor: () => Promise.resolve(monitor),
    });
    const c = make();
    await c.start();
    await until(() => c.getState().vad === 'on');
    await wait(CHUNK_MS * 4);
    await c.finish();
    expect(c.getState().phase).toBe('done');
    expect(c.getState().trimmed).toBeGreaterThanOrEqual(1);
    const chunks = [...(h.store.chunks.values().next().value?.keys() ?? [])];
    expect(chunks).not.toContain(1); // second segment was silent
  });

  it('uploads untrimmed when the VAD fails to load', async () => {
    const { h, make } = await setup({
      loadDetector: () => Promise.reject(new Error('wasm blocked')),
      startMonitor: () => Promise.reject(new Error('unreachable')),
    });
    const c = make();
    await c.start();
    await until(() => c.getState().vad === 'failed');
    await wait(CHUNK_MS * 2);
    await c.finish();
    expect(c.getState()).toMatchObject({ phase: 'done', trimmed: 0 });
    expect(h.store.audit).toHaveLength(1);
  });

  it('handles mic denied, no mic and unsupported browsers', async () => {
    const denied = (await setup()).make({
      getUserMedia: () =>
        Promise.reject(Object.assign(new Error('x'), { name: 'NotAllowedError' })),
    });
    await denied.start();
    expect(denied.getState()).toMatchObject({ phase: 'fallback', fallback: 'mic_denied' });
    const none = (await setup()).make({
      getUserMedia: () => Promise.reject(Object.assign(new Error('x'), { name: 'NotFoundError' })),
    });
    await none.start();
    expect(none.getState().fallback).toBe('no_mic');
    const old = (await setup()).make({ supported: () => false });
    await old.start();
    expect(old.getState().fallback).toBe('unsupported');
  });

  it('buffers encrypted chunks while offline and uploads them when back online', async () => {
    const { h, buffer, net, make } = await setup();
    net.online = false;
    const c = make();
    await c.start();
    c.setOnline(false);
    await wait(CHUNK_MS * 3);
    const sid = c.getState().sessionId ?? '';
    expect((await buffer.pendingSeqs(sid)).length).toBeGreaterThanOrEqual(2);
    expect(await h.storage.list(AUDIO_ROOT)).toEqual([]);
    net.online = true;
    c.setOnline(true);
    await until(async () => (await h.storage.list(AUDIO_ROOT)).length === 1);
    await c.finish();
    expect(c.getState().phase).toBe('done');
    expect(await buffer.listSessions()).toEqual([]);
  });

  it('clears the buffer ≤ 5 min after Finish even if it never uploaded, then falls back', async () => {
    let fakeNow = 1_000_000;
    const { buffer, net, make } = await setup();
    net.online = false;
    const c = make({
      now: () => fakeNow,
      sleep: (ms) => {
        fakeNow += ms;
        return Promise.resolve();
      },
    });
    await c.start();
    await wait(CHUNK_MS * 2);
    const sid = c.getState().sessionId ?? '';
    await c.finish();
    expect(c.getState()).toMatchObject({ phase: 'fallback', fallback: 'upload_timeout' });
    expect(await buffer.pendingSeqs(sid)).toEqual([]);
    // Tombstone without a key until the server confirms the discard.
    const tomb = await buffer.getSession(sid);
    expect(tomb).toMatchObject({ key: null, status: 'discarded' });
    // Cleared at the deadline: no fake time passed after Finish + 5 min.
    expect(fakeNow - (tomb?.finishedAt ?? 0)).toBeLessThanOrEqual(FINISH_UPLOAD_WINDOW_MS);
  });

  it('resumes after a reload: uploads what was buffered, then can resume and finish', async () => {
    const { h, buffer, net, make } = await setup();
    net.online = false;
    const c1 = make();
    await c1.start();
    await wait(CHUNK_MS * 2);
    await c1.dispose(); // tab closed / reloaded
    const sid = c1.getState().sessionId ?? '';
    expect((await buffer.pendingSeqs(sid)).length).toBeGreaterThan(0);

    net.online = true;
    const c2 = make();
    await c2.restore();
    expect(c2.getState()).toMatchObject({ phase: 'paused', sessionId: sid });
    await until(async () => (await buffer.pendingSeqs(sid)).length === 0);
    await c2.resume();
    await wait(CHUNK_MS * 2);
    await c2.finish();
    expect(c2.getState().phase).toBe('done');
    expect(await h.storage.list(AUDIO_ROOT)).toEqual([]);
  });

  it('on load, wipes any session finished more than 5 min ago', async () => {
    const { buffer, h, make } = await setup();
    const sid = ids();
    await buffer.createSession({ sessionId: sid, encounterId: ENC_A, now: 0 });
    await buffer.putChunk(sid, 0, new Uint8Array([1, 2, 3]), 0);
    await buffer.updateSession(sid, {
      status: 'finished',
      finishedAt: Date.now() - FINISH_UPLOAD_WINDOW_MS - 1,
    });
    await make().restore();
    expect(await buffer.listSessions()).toEqual([]);
    expect(h.store.audit).toEqual([]); // nothing reached the server, nothing to wipe there
  });

  it('on load, wipes an unfinished session with no activity for 10 min (abandoned tab)', async () => {
    const { buffer, make } = await setup();
    const sid = ids();
    await buffer.createSession({
      sessionId: sid,
      encounterId: ENC_A,
      now: Date.now() - ABANDONED_MS - 1,
    });
    await buffer.putChunk(sid, 0, new Uint8Array([1, 2, 3]), 0);
    const c = make();
    await c.restore();
    expect(c.getState().phase).toBe('idle');
    expect(await buffer.listSessions()).toEqual([]);
  });

  it('the app-load sweep clears expired sessions of every encounter, keeps live ones', async () => {
    const { buffer, transport } = await setup();
    const old = ids();
    const live = ids();
    await buffer.createSession({
      sessionId: old,
      encounterId: ENC_B,
      now: Date.now() - ABANDONED_MS - 1,
    });
    await buffer.createSession({ sessionId: live, encounterId: ENC_B, now: Date.now() });
    const kept = await sweepExpiredSessions({ buffer, transport, now: Date.now() });
    expect(kept.map((k) => k.sessionId)).toEqual([live]);
    expect((await buffer.listSessions()).map((k) => k.sessionId)).toEqual([live]);
  });

  it('sends keepalives while open (recording or paused) so the server keeps the audio', async () => {
    const { h, make } = await setup();
    const c = make({ keepaliveMs: 15 });
    await c.start();
    await wait(CHUNK_MS * 2);
    await c.pause();
    await until(async () =>
      (await h.storage.list(AUDIO_ROOT)).some((k) => parseAudioKey(k)?.kind === 'alive'),
    );
    await c.finish();
    expect(c.getState().phase).toBe('done');
    expect(await h.storage.list(AUDIO_ROOT)).toEqual([]);
  });

  it('falls back when a keepalive finds the session already wiped by the server', async () => {
    const { h, buffer, make } = await setup();
    const c = make({ keepaliveMs: 15 });
    await c.start();
    await until(() => h.store.sessions.size === 1);
    for (const s of h.store.sessions.values()) {
      s.wipedAt = new Date();
      s.wipeReason = 'sweeper_idle';
    }
    await until(() => c.getState().phase === 'fallback');
    expect(c.getState().fallback).toBe('session_closed');
    expect(await buffer.listSessions()).toEqual([]);
  });

  it.each([
    ['while recording', false],
    ['while paused (keepalive)', true],
  ])('stops, clears both copies and says why when consent is withdrawn %s', async (_n, paused) => {
    const { h, buffer, make } = await setup();
    const c = make({ keepaliveMs: 15 });
    await c.start();
    await until(async () => (await h.storage.list(AUDIO_ROOT)).length >= 1);
    if (paused) await c.pause();
    h.consent(false);
    await until(() => c.getState().phase === 'fallback');
    expect(c.getState().fallback).toBe('consent_required');
    expect(await buffer.listSessions()).toEqual([]);
    expect(await h.storage.list(AUDIO_ROOT)).toEqual([]);
    expect(h.store.audit.map((a) => a.metadata.reason)).toEqual(['consent_withdrawn']);
  });

  it('shows the refusal when it only comes at Finish', async () => {
    const { h, buffer, make } = await setup();
    const c = make({ chunkMs: 60_000 });
    await c.start();
    h.gate.live = false;
    await c.finish();
    expect(c.getState()).toMatchObject({ phase: 'fallback', fallback: 'scribe_not_live' });
    expect(await buffer.listSessions()).toEqual([]);
  });

  it('retries Finish when the server can not read the scribe gate for a moment', async () => {
    const { h, make } = await setup();
    const c = make({
      sleep: () => {
        h.gate.live = true;
        return Promise.resolve();
      },
    });
    await c.start();
    await until(async () => (await h.storage.list(AUDIO_ROOT)).length >= 1);
    h.gate.live = 'down';
    await c.finish();
    expect(c.getState().phase).toBe('done');
  });

  it('Discard clears the buffer and the server copy at once', async () => {
    const { h, buffer, make } = await setup();
    const c = make();
    await c.start();
    await wait(CHUNK_MS * 2);
    await until(async () => (await h.storage.list(AUDIO_ROOT)).length === 1);
    await c.discard();
    expect(c.getState().phase).toBe('idle');
    expect(await buffer.listSessions()).toEqual([]);
    expect(await h.storage.list(AUDIO_ROOT)).toEqual([]);
    expect(h.store.audit.map((a) => [a.clinicId, a.metadata.reason])).toEqual([
      [CLINIC_A, 'discarded'],
    ]);
  });

  it('keeps recording when the tab is hidden and saves the audio so far at once', async () => {
    const { buffer, make, net } = await setup();
    net.online = false;
    const c = make({ chunkMs: 60_000 });
    await c.start();
    const sid = c.getState().sessionId ?? '';
    await c.setHidden(true);
    await until(async () => (await buffer.pendingSeqs(sid)).length === 1);
    expect(c.getState()).toMatchObject({ phase: 'recording', hidden: true, wasHidden: true });
    await c.setHidden(false);
    expect(c.getState()).toMatchObject({ hidden: false, wasHidden: true });
    c.dismissHiddenNotice();
    expect(c.getState().wasHidden).toBe(false);
    await c.dispose();
  });
});

describe('a recording cut off from the internet (T-141)', () => {
  /** A recording with its first piece on the server, on a clock the test moves. */
  async function cutOffAfterFirstPiece(over: Partial<ControllerDeps> = {}) {
    const clock = { now: 1_000_000 };
    let stopped = 0;
    const s = await setup({
      now: () => clock.now,
      contactCheckMs: 5,
      getUserMedia: () =>
        Promise.resolve({
          getTracks: () => [{ stop: () => (stopped += 1) }],
        } as unknown as MediaStream),
      ...over,
    });
    const c = s.make();
    await c.start();
    const sid = c.getState().sessionId ?? '';
    await until(() => c.getState().partSent);
    s.net.online = false;
    c.setOnline(false);
    await until(async () => (await s.buffer.pendingSeqs(sid)).length > 0);
    return { ...s, c, sid, clock, micStopped: () => stopped };
  }

  const allSent = (h: Harness, sid: string, upTo: number) => {
    const got = [...(h.store.chunks.get(sid)?.keys() ?? [])].sort((a, b) => a - b);
    expect(got.slice(0, upTo)).toEqual(Array.from({ length: upTo }, (_, i) => i));
  };

  it('ends before the server deletes its part', () => {
    expect(CUT_OFF_MS + CONTACT_CHECK_MS).toBeLessThan(IDLE_MS);
    expect(IDLE_MS).toBeLessThan(AUDIO_LIMIT_MS);
  });

  it.each([
    ['12 seconds', 12_000],
    ['just under the limit', CUT_OFF_MS - 1],
  ])('%s: goes on, and sends everything', async (_n, gap) => {
    const { h, buffer, net, c, sid, clock } = await cutOffAfterFirstPiece();
    clock.now += gap;
    await wait(40); // several checks
    expect(c.getState()).toMatchObject({ phase: 'recording', fallback: null });
    net.online = true;
    c.setOnline(true);
    await until(async () => (await buffer.pendingSeqs(sid)).length === 0);
    clock.now += gap; // The limit counts from the new contact, not from the first.
    await wait(20);
    const recorded = (await buffer.getSession(sid))?.nextSeq ?? 0;
    await c.finish();
    expect(c.getState().phase).toBe('done');
    expect(recorded).toBeGreaterThan(1);
    allSent(h, sid, recorded);
    expect(await buffer.listSessions()).toEqual([]);
  });

  it.each([
    ['while recording', false],
    ['while paused', true],
  ])('just over the limit %s: stops, deletes its part and says so', async (_n, paused) => {
    const { h, buffer, net, c, sid, clock, micStopped } = await cutOffAfterFirstPiece();
    if (paused) await c.pause();
    clock.now += CUT_OFF_MS;
    await until(() => c.getState().phase === 'fallback');
    expect(c.getState()).toMatchObject({ fallback: 'connection_lost', pending: 0 });
    expect(c.stream).toBeNull();
    expect(micStopped()).toBe(1);
    expect(await buffer.rawChunks(sid)).toEqual([]);
    expect((await buffer.getSession(sid))?.key ?? null).toBeNull();

    // The internet is back: nothing of the old recording is sent, and a new one works.
    net.online = true;
    c.setOnline(true);
    await wait(40);
    expect(c.getState()).toMatchObject({ phase: 'fallback', fallback: 'connection_lost' });
    await c.start();
    await wait(CHUNK_MS * 2);
    await c.finish();
    expect(c.getState().phase).toBe('done');
    expect(h.store.sessions.size).toBe(2);
  });

  it('after Finish too: no promise to send it later', async () => {
    const { buffer, c, sid, clock } = await cutOffAfterFirstPiece();
    const finishing = c.finish();
    await until(() => c.getState().phase === 'uploading');
    clock.now += CUT_OFF_MS;
    await finishing;
    await until(() => c.getState().phase === 'fallback');
    expect(c.getState().fallback).toBe('connection_lost');
    expect(await buffer.rawChunks(sid)).toEqual([]);
  });

  it.each([
    ['under', CUT_OFF_MS - 1, { phase: 'paused', partSent: true }],
    ['over', CUT_OFF_MS, { phase: 'fallback', fallback: 'connection_lost' }],
  ])('after a reload, %s the limit', async (_n, gap, expected) => {
    const { buffer, c, sid, clock, make } = await cutOffAfterFirstPiece();
    await c.dispose();
    clock.now += gap;
    const again = make();
    await again.restore();
    expect(again.getState()).toMatchObject(expected);
    expect((await buffer.rawChunks(sid)).length > 0).toBe(expected.phase === 'paused');
    await again.dispose();
  });

  it('nothing sent yet: the server has nothing to delete, so it waits and sends it all', async () => {
    const clock = { now: 1_000_000 };
    const { h, net, make } = await setup({ now: () => clock.now, contactCheckMs: 5 });
    net.online = false;
    const c = make();
    await c.start();
    await wait(CHUNK_MS * 2);
    clock.now += CUT_OFF_MS + IDLE_MS;
    await wait(20);
    expect(c.getState()).toMatchObject({ phase: 'recording', partSent: false });
    net.online = true;
    c.setOnline(true);
    await c.finish();
    expect(c.getState().phase).toBe('done');
    expect(h.store.sessions.size).toBe(1);
  });

  it('asks again soon after a lost keepalive, so a short gap in a pause ends nothing', async () => {
    const { c, net, clock, buffer, sid } = await cutOffAfterFirstPiece({ keepaliveMs: 40 });
    await c.pause();
    await wait(60); // one keepalive is lost
    net.online = true; // Wi-Fi came back without the browser saying so
    clock.now += CUT_OFF_MS - 1;
    const back = clock.now;
    await until(async () => (await buffer.getSession(sid))?.lastContactAt === back);
    clock.now += 60_000;
    await wait(20);
    expect(c.getState().phase).toBe('paused');
    await c.dispose();
  });
});
