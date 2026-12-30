import { useSyncExternalStore } from 'react';
import { onLeaveClinic, onSignOut } from '../lib/auth-client';
import { ConsultApiError } from '../lib/consult-api';

/*
 * Saving the PDFs of approved prescriptions (T-134). This is outside the page's state because a
 * doctor presses "Next" at once: the save goes on, and a failure is still shown on the next visit.
 */

export interface RxPdfSave {
  prescriptionId: string;
  token: number;
  version: number;
  state: 'saving' | 'failed' | 'missing';
  /** Why it failed, in the server's words. */
  reason: string;
  run: () => Promise<void>;
}

let saves: readonly RxPdfSave[] = [];
let epoch = 0;
const listeners = new Set<() => void>();
const running = new Map<string, Promise<void>>();

function put(id: string, next: RxPdfSave | null): void {
  saves = [...saves.filter((s) => s.prescriptionId !== id), ...(next ? [next] : [])];
  for (const tell of listeners) tell();
}

export type RxPdfJob = Pick<RxPdfSave, 'prescriptionId' | 'token' | 'version' | 'run'>;

/** Runs the save; a second call while it runs waits for the first. Never rejects. */
export function savePdf(job: RxPdfJob): Promise<void> {
  const id = job.prescriptionId;
  const now = running.get(id);
  if (now) return now;
  const save = run(job, epoch).finally(() => {
    if (running.get(id) === save) running.delete(id);
  });
  running.set(id, save);
  return save;
}

/** Sending the link needs the stored PDF, so it waits for a save that is still running. */
export const pdfSaveDone = (prescriptionId: string): Promise<void> =>
  running.get(prescriptionId) ?? Promise.resolve();

async function run(job: RxPdfJob, runEpoch: number): Promise<void> {
  const id = job.prescriptionId;
  if (epoch !== runEpoch) return;
  put(id, { ...job, state: 'saving', reason: '' });
  try {
    await job.run();
    if (epoch === runEpoch) put(id, null);
  } catch (err) {
    if (epoch !== runEpoch) return;
    const reason = err instanceof ConsultApiError ? err.message : 'Check the internet.';
    put(id, { ...job, state: 'failed', reason });
  }
}

/** An approved prescription was opened again and has no PDF. Nothing is saved until asked. */
export function offerPdf(job: RxPdfJob): void {
  if (saves.some((s) => s.prescriptionId === job.prescriptionId)) return;
  put(job.prescriptionId, { ...job, state: 'missing', reason: '' });
}

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => listeners.delete(tell);
};

export function clearPdfSaves(): void {
  epoch += 1;
  saves = [];
  running.clear();
  for (const tell of listeners) tell();
}

// A PDF that is being saved belongs to this clinic, so it is waited for. One that failed is offered
// again when its prescription is opened.
onLeaveClinic(async () => {
  await Promise.race([
    Promise.all(running.values()),
    new Promise((resolve) => {
      setTimeout(resolve, 10_000);
    }),
  ]);
});

onSignOut(async () => {
  clearPdfSaves();
});

export const useRxPdfSaves = (): readonly RxPdfSave[] =>
  useSyncExternalStore(
    subscribe,
    () => saves,
    () => saves,
  );
