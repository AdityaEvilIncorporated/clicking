import { createMemoryStorage } from '@clinic-os/station/storage';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { runScheduled } from './index';

const CLINIC = '00000000-0000-4000-8000-0000000000a1';
const SESSION = '00000000-0000-4000-8000-00000005e551';

afterEach(() => vi.restoreAllMocks());

describe('Workers Cron: ambient-scribe sweeper (T-020)', () => {
  it('deletes audio past its Finish grace even without a database, logging codes only', async () => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => errors.push(a.join(' ')));
    const storage = createMemoryStorage();
    const t0 = Date.UTC(2026, 11, 21, 4, 30);
    await storage.put(`scribe-audio/${CLINIC}/${SESSION}/a-${t0}.bin`, 'SYNTHAUDIO');
    await storage.put(`scribe-audio/${CLINIC}/${SESSION}/m-finished-${t0}`, '');
    const r = await runScheduled({}, undefined, { storage, now: () => t0 + 4 * 60_000 });
    expect(r).toMatchObject({ wiped: 1, objects: 1, auditErrors: 1 });
    const left = await storage.list('scribe-audio/');
    expect(left).toEqual([`scribe-audio/${CLINIC}/${SESSION}/m-finished-${t0}`]); // marker kept for the audit
    expect(errors.join('\n')).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
    expect(errors.join('\n')).not.toContain('SYNTHAUDIO');
  });

  it('warns with a code only when due sessions are deferred to the next run', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warns: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => warns.push(a.join(' ')));
    const storage = createMemoryStorage();
    const t0 = Date.UTC(2026, 11, 21, 4, 30);
    for (let i = 0; i < 17; i += 1) {
      const sid = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      await storage.put(`scribe-audio/${CLINIC}/${sid}/a-${t0}.bin`, 'SYNTHAUDIO');
      await storage.put(`scribe-audio/${CLINIC}/${sid}/m-finished-${t0}`, '');
    }
    const r = await runScheduled({}, undefined, { storage, now: () => t0 + 4 * 60_000 });
    expect(r).toMatchObject({ deferred: 2 });
    expect(warns.map((w) => JSON.parse(w) as unknown)).toEqual([
      { level: 'warn', code: 'SWEEPER_DEFERRED' },
    ]);
  });

  it('reports how many recordings outlived 5 minutes, without ids', async () => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => errors.push(a.join(' ')));
    const storage = createMemoryStorage();
    const t0 = Date.UTC(2026, 11, 21, 4, 30);
    await storage.put(`scribe-audio/${CLINIC}/${SESSION}/a-${t0}.bin`, 'SYNTHAUDIO');
    await runScheduled({}, undefined, { storage, now: () => t0 + 6 * 60_000 });
    expect(errors.map((e) => JSON.parse(e) as unknown)).toContainEqual({
      level: 'error',
      code: 'SWEEPER_AUDIO_LATE',
      count: 1,
    });
    expect(errors.join()).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
  });

  it('says so (and does nothing) when storage is not configured', async () => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => errors.push(a.join(' ')));
    expect(await runScheduled({}, undefined)).toBeNull();
    expect(errors.map((e) => JSON.parse(e) as unknown)).toEqual([
      { level: 'error', code: 'SWEEPER_STORAGE_NOT_CONFIGURED' },
    ]);
  });

  it('the Worker module registers the scheduled handler with waitUntil', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const waits: Promise<unknown>[] = [];
    worker.scheduled({}, {}, { waitUntil: (p) => waits.push(p) });
    expect(waits).toHaveLength(1);
  });
});
