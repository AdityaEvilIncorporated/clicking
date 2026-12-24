import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHUNK_MS, createRotatingRecorder, OVERLAP_MS, type RecorderLike } from './recorder';

/** Recorders on a fake clock; each notes when it heard its first and last sound. */
function setup() {
  const segments: { startedAt: number; endedAt: number }[] = [];
  const open = new Set<RecorderLike>();
  const rec = createRotatingRecorder({
    stream: {} as MediaStream,
    onSegment: ({ startedAt, endedAt }) => segments.push({ startedAt, endedAt }),
    now: () => Date.now(),
    factory: () => {
      const r: RecorderLike = {
        state: 'inactive',
        ondataavailable: null,
        onstop: null,
        start() {
          r.state = 'recording';
          open.add(r);
        },
        stop() {
          r.state = 'inactive';
          open.delete(r);
          r.ondataavailable?.({ data: new Blob(['x']) });
          r.onstop?.();
        },
      };
      return r;
    },
  });
  return { rec, segments, open };
}

describe('rotating recorder', () => {
  beforeEach(() => vi.useFakeTimers({ now: 0 }));
  afterEach(() => vi.useRealTimers());

  it('starts the next segment before it ends the old one, so no sound falls between them', async () => {
    const { rec, segments, open } = setup();
    rec.start();
    await vi.advanceTimersByTimeAsync(3 * CHUNK_MS + CHUNK_MS / 2);
    await rec.stop();
    expect(segments).toHaveLength(4);
    segments.slice(1).forEach((s, i) => {
      expect((segments[i]?.endedAt ?? 0) - s.startedAt).toBe(OVERLAP_MS);
    });
    expect(open.size).toBe(0);
  });

  it('stopping within the overlap keeps both segments, in order', async () => {
    const { rec, segments, open } = setup();
    rec.start();
    await vi.advanceTimersByTimeAsync(CHUNK_MS + OVERLAP_MS / 2);
    await rec.pause();
    expect(segments.map((s) => s.startedAt)).toEqual([0, CHUNK_MS]);
    expect(open.size).toBe(0);
    rec.resume();
    await vi.advanceTimersByTimeAsync(1_000);
    await rec.stop();
    expect(segments).toHaveLength(3);
    expect(open.size).toBe(0);
  });
});
