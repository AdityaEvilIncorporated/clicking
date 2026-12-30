import { RxDraftSchema, type RxDraft } from '@clinic-os/schemas';
import type { ScribeDraft } from '@clinic-os/scribe';
import { NotReadyToLeave, onLeaveClinic, onSignOut } from '../lib/auth-client';
import {
  ConsultApiError,
  saveConsultDraft,
  type ConsultSaveDraftResponseDto,
} from '../lib/consult-api';

/*
 * Keeps an unfinished prescription (T-142). Every edit is saved as the visit's draft by itself, and
 * a draft that could not be saved waits here, under its own visit, until it is. It lives in the
 * page's memory only: nothing about a patient goes into the browser's storage. It never approves.
 */

export interface UnsavedDraft {
  rx: RxDraft;
  ai: ScribeDraft | null;
  /** Doses copied from an earlier visit that still need confirming. */
  toConfirm: ReadonlySet<number>;
}

/** `failed` is tried again by itself. `refused` is not: the server said no to this draft. */
export type SaveState = 'none' | 'waiting' | 'saved' | 'failed' | 'refused';

type Save = (
  encounterId: string,
  draft: UnsavedDraft,
  init: { keepalive?: boolean; signal?: AbortSignal },
) => Promise<ConsultSaveDraftResponseDto>;

interface Visit {
  unsaved: UnsavedDraft | null;
  /** What the server has, as `words`; null when that is not known. */
  saved: string | null;
  savedToConfirm: string | null;
  state: SaveState;
  timer: ReturnType<typeof setTimeout> | null;
  /** When the oldest unsaved edit was made. */
  since: number;
  /** Saves and approvals of one visit run one after the other. */
  queue: Promise<unknown>;
}

const AFTER_EDIT_MS = 800;
/** Someone who types without a pause is saved this often. */
const LONGEST_MS = 4_000;
const RETRY_MS = 15_000;
const REQUEST_MS = 15_000;
/** Browsers refuse a bigger request once the page is closing. */
const CLOSING_BYTES = 60_000;

/** The same words for the same prescription, whatever order its fields were written in. */
const words = (d: Pick<UnsavedDraft, 'rx' | 'toConfirm'>): string =>
  JSON.stringify([RxDraftSchema.safeParse(d.rx).data ?? d.rx, places(d.toConfirm)]);
const places = (indexes: ReadonlySet<number>): string =>
  [...indexes].sort((a, b) => a - b).join(' ');
const NONE: ReadonlySet<number> = new Set<number>();

const statusOf = (err: unknown): number => (err instanceof ConsultApiError ? err.status : 0);
/** Signed out, too slow and too many requests pass; any other 4xx says no to this draft. */
const isRefusal = (status: number): boolean =>
  status >= 400 && status < 500 && ![401, 408, 429].includes(status);

export class DraftKeeper {
  private visits = new Map<string, Visit>();
  private listeners = new Set<() => void>();

  constructor(
    private save: Save = (id, d, init) => saveConsultDraft(id, d.rx, d.ai, d.toConfirm, init),
    private now: () => number = Date.now,
  ) {}

  /** A visit is on the screen with what the server has. Returns work that is not saved yet. */
  open(encounterId: string, server: Pick<UnsavedDraft, 'rx' | 'toConfirm'>): UnsavedDraft | null {
    const visit = this.visit(encounterId);
    if (!visit.unsaved) {
      visit.saved = words(server);
      visit.savedToConfirm = places(server.toConfirm);
      visit.state = 'none';
    }
    return visit.unsaved;
  }

  /** The prescription as it now stands. It is saved shortly after the last edit. */
  keep(encounterId: string, draft: UnsavedDraft): void {
    const visit = this.visit(encounterId);
    const held = visit.unsaved;
    if (held?.rx === draft.rx && held.ai === draft.ai && held.toConfirm === draft.toConfirm) return;
    if (words(draft) === visit.saved) {
      // Typed and undone, or saved already.
      if (held) this.stopTimer(visit);
      visit.unsaved = null;
      if (visit.state !== 'none') this.show(visit, 'saved');
      return;
    }
    if (!held) visit.since = this.now();
    visit.unsaved = draft;
    this.show(visit, 'waiting');
    const waited = this.now() - visit.since;
    this.saveLater(encounterId, Math.max(0, Math.min(AFTER_EDIT_MS, LONGEST_MS - waited)));
  }

  /** Saves now. Rejects when it could not be saved; it then stays here and is tried again. */
  saveNow(encounterId: string, draft: UnsavedDraft): Promise<ConsultSaveDraftResponseDto> {
    const visit = this.visit(encounterId);
    visit.unsaved = draft;
    visit.since = this.now();
    this.show(visit, 'waiting');
    return this.send(encounterId, draft);
  }

  /**
   * Runs an approval after the saves before it. Once approved, that prescription is saved. The server
   * refuses while the saved draft has a copied dose to confirm, so a confirmation is saved first.
   */
  approve<T>(encounterId: string, rx: RxDraft, run: () => Promise<T>): Promise<T> {
    const visit = this.visit(encounterId);
    const held = visit.unsaved;
    if (held && places(held.toConfirm) !== visit.savedToConfirm) {
      this.send(encounterId, held).catch(() => undefined);
    }
    this.stopTimer(visit);
    const approved = visit.queue.then(run).then(
      (result) => {
        visit.saved = words({ rx, toConfirm: NONE });
        visit.savedToConfirm = places(NONE);
        if (visit.unsaved?.rx === rx) visit.unsaved = null;
        if (visit.unsaved) this.saveLater(encounterId, AFTER_EDIT_MS);
        else this.show(visit, 'none');
        return result;
      },
      (err: unknown) => {
        if (err instanceof ConsultApiError && err.code === 'COPIED_DOSE_UNCONFIRMED') {
          // The server has marks this page does not know of, so whatever comes next must be sent.
          visit.saved = null;
          visit.savedToConfirm = null;
        }
        if (visit.unsaved) this.saveLater(encounterId, AFTER_EDIT_MS);
        throw err;
      },
    );
    visit.queue = approved.catch(() => undefined);
    return approved;
  }

  /** Saves what is waiting, without waiting for the pause after an edit. */
  flush(encounterId?: string): void {
    for (const [id, visit] of this.visits) {
      if (encounterId !== undefined && id !== encounterId) continue;
      if (!visit.unsaved || visit.state === 'refused') continue;
      this.send(id, visit.unsaved).catch(() => undefined);
    }
  }

  /** Closing the page now would lose something, so the person must be asked first. */
  mustAsk(): boolean {
    return [...this.visits.values()].some(
      (v) =>
        v.unsaved !== null &&
        (v.state === 'failed' || v.state === 'refused' || !fitsWhenClosing(v.unsaved)),
    );
  }

  /** Something typed is not on the server. */
  unsaved(): boolean {
    return [...this.visits.values()].some((v) => v.unsaved !== null);
  }

  /** The page is closing: the last chance to send. */
  flushWhenClosing(): void {
    for (const [id, visit] of this.visits) {
      if (!visit.unsaved || visit.state === 'refused' || !fitsWhenClosing(visit.unsaved)) continue;
      this.save(id, visit.unsaved, { keepalive: true }).catch(() => undefined);
    }
  }

  /** Resolves when nothing is being saved for the visit (or any), or after `mostMs`. */
  async settled(encounterId: string | null, mostMs = 5_000): Promise<void> {
    const queues = [...this.visits].flatMap(([id, v]) =>
      encounterId === null || id === encounterId ? [v.queue] : [],
    );
    if (queues.length === 0) return;
    await Promise.race([
      Promise.all(queues),
      new Promise((resolve) => {
        setTimeout(resolve, mostMs);
      }),
    ]);
  }

  /** On signing out: the next person on this computer starts with nothing. */
  clear(): void {
    for (const visit of this.visits.values()) this.stopTimer(visit);
    this.visits.clear();
    this.tell();
  }

  state(encounterId: string): SaveState {
    return this.visits.get(encounterId)?.state ?? 'none';
  }

  /** A visit other than this one has work that could not be saved. */
  othersFailed(encounterId: string | null): boolean {
    return [...this.visits].some(([id, v]) => id !== encounterId && v.state === 'failed');
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private visit(encounterId: string): Visit {
    let visit = this.visits.get(encounterId);
    if (!visit) {
      visit = {
        unsaved: null,
        saved: null,
        savedToConfirm: null,
        state: 'none',
        timer: null,
        since: 0,
        queue: Promise.resolve(),
      };
      this.visits.set(encounterId, visit);
    }
    return visit;
  }

  private send(encounterId: string, draft: UnsavedDraft): Promise<ConsultSaveDraftResponseDto> {
    const visit = this.visit(encounterId);
    this.stopTimer(visit);
    const sent = visit.queue
      .then(() => this.save(encounterId, draft, { signal: AbortSignal.timeout(REQUEST_MS) }))
      .then(
        (res) => {
          visit.saved = words(draft);
          visit.savedToConfirm = places(draft.toConfirm);
          if (visit.unsaved === draft) visit.unsaved = null;
          if (visit.unsaved) this.saveLater(encounterId, AFTER_EDIT_MS);
          else this.show(visit, 'saved');
          return res;
        },
        (err: unknown) => {
          // An older draft that failed says nothing about the newer one that waits.
          if (visit.unsaved === draft) {
            const status = statusOf(err);
            const refused = isRefusal(status);
            // This person's role can't write prescriptions, so there is nothing to keep for them.
            if (status === 403) visit.unsaved = null;
            this.show(visit, refused ? 'refused' : 'failed');
            if (!refused) this.saveLater(encounterId, RETRY_MS);
          }
          throw err;
        },
      );
    visit.queue = sent.catch(() => undefined);
    return sent;
  }

  private saveLater(encounterId: string, ms: number): void {
    const visit = this.visit(encounterId);
    this.stopTimer(visit);
    visit.timer = setTimeout(() => {
      visit.timer = null;
      // Signed out meanwhile.
      if (this.visits.get(encounterId) !== visit || !visit.unsaved) return;
      this.send(encounterId, visit.unsaved).catch(() => undefined);
    }, ms);
  }

  private stopTimer(visit: Visit): void {
    if (visit.timer) clearTimeout(visit.timer);
    visit.timer = null;
  }

  private show(visit: Visit, state: SaveState): void {
    if (visit.state === state) return;
    visit.state = state;
    this.tell();
  }

  private tell(): void {
    for (const listener of this.listeners) listener();
  }
}

const fitsWhenClosing = (draft: UnsavedDraft): boolean =>
  new Blob([JSON.stringify([draft.rx, draft.ai, [...draft.toConfirm]])]).size < CLOSING_BYTES;

export const draftKeeper = new DraftKeeper();

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (draftKeeper.mustAsk()) e.preventDefault();
  });
  window.addEventListener('pagehide', () => draftKeeper.flushWhenClosing());
  // A phone may close a page in the background without telling it.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') draftKeeper.flush();
  });
  window.addEventListener('online', () => draftKeeper.flush());
  onLeaveClinic(async (anyway) => {
    draftKeeper.flush();
    await draftKeeper.settled(null);
    if (!anyway && draftKeeper.unsaved()) {
      throw new NotReadyToLeave(
        'A prescription here is not saved yet. Check the internet, then try again.',
        true,
      );
    }
  });
  onSignOut(async () => {
    draftKeeper.flush();
    await draftKeeper.settled(null);
    draftKeeper.clear();
  });
}
