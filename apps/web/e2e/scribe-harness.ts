import { createInMemoryScribeServer } from '@clinic-os/dock-ambient-scribe/testing';
import type { Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * Shared harness for the T-020 ambient-scribe e2e specs: capture in a real browser with a FAKE
 * microphone (Chromium synthetic
 * media stream: a beep, or a generated silent WAV). No real audio anywhere. The dock API runs
 * in-process (memory storage + memory repo) behind page.route, so the test can check that the
 * audio is gone from "GCS" and from IndexedDB after Finish.
 */

const CLINIC = '00000000-0000-4000-8000-0000000000a1';
const USER = '00000000-0000-4000-8000-00000000a0a1';
const ENC = '00000000-0000-4000-8000-0000000e0a01';

export function fakeServer(page: Page) {
  const { fetch, storage, store } = createInMemoryScribeServer({
    clinicId: CLINIC,
    userId: USER,
    encounterIds: [ENC],
  });
  const net = { online: true, chunkPosts: 0 };
  void page.route('**/api/d/ambient-scribe/**', async (route) => {
    if (!net.online) return route.abort('internetdisconnected');
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname.endsWith('/chunks')) net.chunkPosts += 1;
    const body = req.postDataBuffer();
    const res = await fetch(url.pathname, {
      method: req.method(),
      headers: req.headers(),
      ...(body ? { body: new Uint8Array(body) } : {}),
    });
    await route.fulfill({
      status: res.status,
      headers: Object.fromEntries(res.headers.entries()),
      body: Buffer.from(await res.arrayBuffer()),
    });
  });
  return { storage, store, net };
}

export const idbCounts = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ sessions: number; chunks: number }>((resolve) => {
        const open = indexedDB.open('clinic-os-ambient-scribe');
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('chunks')) return resolve({ sessions: 0, chunks: 0 });
          const tx = db.transaction(['sessions', 'chunks']);
          const s = tx.objectStore('sessions').count();
          const c = tx.objectStore('chunks').count();
          tx.oncomplete = () => {
            resolve({ sessions: s.result, chunks: c.result });
            db.close();
          };
        };
      }),
  );

export const phase = (page: Page) => page.locator('[data-scribe-phase]');
export const url = (extra = '') => `/ambient-scribe?docks=ambient-scribe&encounter=${ENC}${extra}`;

/** 3 s of 16-bit mono silence at 48 kHz: Chromium's fake mic plays it in a loop. */
export function silentWav(): string {
  const dir = join(process.cwd(), 'test-results');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'scribe-silence.wav');
  const rate = 48_000;
  const samples = rate * 3;
  const b = Buffer.alloc(44 + samples * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + samples * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(samples * 2, 40);
  writeFileSync(file, b);
  return file;
}

/** Tallest and shortest bar seen in two seconds. */
export const barRange = (page: Page) =>
  page.evaluate(async () => {
    const bars = [...document.querySelectorAll('[aria-label="Recording"] [aria-hidden] > span')];
    let [min, max] = [1, 0];
    const end = performance.now() + 2_000;
    while (performance.now() < end) {
      await new Promise((done) => requestAnimationFrame(done));
      for (const bar of bars) {
        const s = Number(/scaleY\(([\d.]+)\)/.exec(bar.getAttribute('style') ?? '')?.[1] ?? 0);
        min = Math.min(min, s);
        max = Math.max(max, s);
      }
    }
    return { bars: bars.length, min, max };
  });
