/*
 * Keeps the app's own files on an approved computer, so Soma opens without internet (T-170). The
 * worker is worker/app-files.js; every other computer has none. How to switch it off for everyone:
 * docs/DEPLOY.md.
 */

/** false in development and tests, and when a build was made to switch the worker off (vite.config.ts). */
declare const __KEEP_APP_FILES__: boolean;

const WORKER = '/sw.js';
const LOOK_FOR_NEW_MS = 60 * 60_000;
const TAKE_OVER = 'take-over';

let ready = false;
let looking: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

const container = (): ServiceWorkerContainer | null =>
  typeof __KEEP_APP_FILES__ !== 'undefined' &&
  __KEEP_APP_FILES__ &&
  typeof navigator !== 'undefined' &&
  'serviceWorker' in navigator
    ? navigator.serviceWorker
    : null;

/** A newer Soma is on this computer and waits until the person says so. */
export const newVersionReady = (): boolean => ready;
export function subscribeNewVersion(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}
function setReady(next: boolean): void {
  if (ready === next) return;
  ready = next;
  for (const fn of listeners) fn();
}

function watch(reg: ServiceWorkerRegistration): void {
  const look = () => setReady(Boolean(reg.waiting && reg.active));
  look();
  reg.addEventListener('updatefound', () => {
    reg.installing?.addEventListener('statechange', look);
  });
  clearInterval(looking);
  looking = setInterval(() => void reg.update().catch(() => undefined), LOOK_FOR_NEW_MS);
}

/** The waiting version takes over, and this page opens again in it. Other tabs keep what they have. */
async function takeOver(reg: ServiceWorkerRegistration): Promise<void> {
  const sw = container();
  if (!sw || !reg.waiting) return;
  sw.addEventListener('controllerchange', () => window.location.reload(), { once: true });
  reg.waiting.postMessage(TAKE_OVER);
}

export async function openNewVersion(): Promise<void> {
  const reg = await container()?.getRegistration();
  if (reg) await takeOver(reg);
}

/** At the start of the app, before anyone can type: a version that waits takes over now. */
export async function openNewestVersion(): Promise<void> {
  const sw = container();
  if (!sw?.controller) return;
  try {
    const reg = await sw.getRegistration();
    if (!reg) return;
    if (reg.waiting) await takeOver(reg);
    else watch(reg);
  } catch {
    // The version that opened goes on.
  }
}

export async function startWorker(): Promise<void> {
  const sw = container();
  if (!sw || looking) return;
  try {
    watch(await sw.register(WORKER, { updateViaCache: 'none' }));
  } catch {
    // Soma works on; only opening it without internet does not.
  }
}

/** The computer may keep nothing any more: the app's files go too. */
export async function stopWorker(): Promise<void> {
  clearInterval(looking);
  looking = undefined;
  setReady(false);
  try {
    for (const reg of (await container()?.getRegistrations()) ?? []) await reg.unregister();
    if (typeof caches === 'undefined') return;
    for (const name of await caches.keys()) {
      if (name.startsWith('soma-app-')) await caches.delete(name);
    }
  } catch {
    // Nothing about patients is in them.
  }
}
