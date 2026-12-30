import { checkServer, isOffline, serverAnswered, subscribeConnection } from './connection';
import {
  personId,
  readAnswer,
  readPerson,
  wipeAnswers,
  writeAnswer,
  writePerson,
  type Kept,
  type Person,
} from './store';

/*
 * The day's answers on an approved computer. A page asks the API as always: while the server is
 * there, its answer is used and a copy is kept; when it is not, the copy is given. So a person sees
 * offline what the same routes showed them online, and never more.
 *
 * Nothing is kept until `personConfirmed()`: the server has said who is here and that this computer
 * is approved.
 */

/** Addresses whose answer may be kept. An id in an address must also be one of today's. */
export interface KeepRules {
  always: readonly RegExp[];
  /** The first group is the id. */
  ofToday: readonly RegExp[];
  /** Read from this computer, but never kept as the server gave it: the app keeps a shorter one. */
  shortened: readonly RegExp[];
}

/** Set on an answer that came from this computer. */
export const AS_OF_HEADER = 'x-soma-as-of';
/** Locked after this long without the server. */
const LOCK_AFTER_MS = 24 * 60 * 60_000;
const CLOCK_SLACK_MS = 5 * 60_000;
const COMPUTERS = 'soma.offline-computers';

type Fetch = typeof fetch;

/** This browser's own number in each clinic that may keep something here. Ids only. */
function computers(): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(COMPUTERS) ?? '{}');
    return raw && typeof raw === 'object' ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}
export const computerId = (clinicId: string): string | null => computers()[clinicId] ?? null;
export const anyComputer = (): boolean => Object.keys(computers()).length > 0;
export function rememberComputer(clinicId: string, id: string): void {
  window.localStorage.setItem(COMPUTERS, JSON.stringify({ ...computers(), [clinicId]: id }));
}
const computerListeners = new Set<() => void>();
/** Runs when this computer was added, approved or removed on this page. */
export function onComputerChanged(run: () => void): () => void {
  computerListeners.add(run);
  return () => computerListeners.delete(run);
}
export function computerChanged(): void {
  for (const fn of [...computerListeners]) fn();
}
export function forgetComputer(clinicId: string): void {
  const left = { ...computers() };
  delete left[clinicId];
  if (Object.keys(left).length > 0) window.localStorage.setItem(COMPUTERS, JSON.stringify(left));
  else window.localStorage.removeItem(COMPUTERS);
}

export const indiaDay = (at: number): string =>
  new Date(at + 5.5 * 60 * 60_000).toISOString().slice(0, 10);

/** Only on the India day the server last confirmed it, and never more than 24 hours later. */
export function stillUsable(confirmedAt: number, now: number): boolean {
  const age = now - confirmedAt;
  return age > -CLOCK_SLACK_MS && age < LOCK_AFTER_MS && indiaDay(confirmedAt) === indiaDay(now);
}

let rules: KeepRules = { always: [], ofToday: [], shortened: [] };
let confirmed: Person | null = null;
let todaysIds: ReadonlySet<string> = new Set();
/** The oldest copy given out since the server went away. */
let oldest: number | null = null;
const asOfListeners = new Set<() => void>();

export const shownAsOf = (): number | null => oldest;
export function subscribeAsOf(onChange: () => void): () => void {
  asOfListeners.add(onChange);
  return () => asOfListeners.delete(onChange);
}
function setOldest(next: number | null): void {
  if (next === oldest) return;
  oldest = next;
  for (const fn of [...asOfListeners]) fn();
}

const quietly = async <T>(work: () => Promise<T>, otherwise: T): Promise<T> => {
  try {
    return await work();
  } catch {
    // No room, private window, storage switched off: the app works as on any other computer.
    return otherwise;
  }
};

/** The person whose copies may be read now, or null. A copy of another day is deleted. */
export async function personOnComputer(now = Date.now()): Promise<Person | null> {
  if (!anyComputer()) return null;
  return quietly(async () => {
    const row = await readPerson();
    if (!row) return null;
    if (stillUsable(row.confirmedAt, now) && computerId(row.person.clinicId)) return row.person;
    await wipeAnswers();
    return null;
  }, null);
}

async function copyOf(path: string): Promise<Kept | null> {
  const person = await personOnComputer();
  return person ? quietly(() => readAnswer(person, path), null) : null;
}

/** The server said who is here and that this computer is approved. Someone else's copies go. */
export async function personConfirmed(person: Person): Promise<void> {
  await quietly(async () => {
    const before = await readPerson();
    if (before && personId(before.person) !== personId(person)) {
      await wipeAnswers();
      todaysIds = new Set();
    } else if (before && !stillUsable(before.confirmedAt, Date.now())) {
      await wipeAnswers();
      todaysIds = new Set();
    }
    await writePerson(person, Date.now());
    confirmed = person;
  }, undefined);
}
export const confirmedPerson = (): Person | null => confirmed;

export function setTodaysIds(ids: Iterable<string>): void {
  todaysIds = new Set(ids);
}

/** Sign-out, someone else, or a computer that was removed: nothing of the day stays. */
export async function forgetDay(): Promise<void> {
  confirmed = null;
  todaysIds = new Set();
  setOldest(null);
  if (typeof indexedDB === 'undefined') return;
  await quietly(async () => {
    const known = await indexedDB.databases?.().catch(() => null);
    // A computer that never kept anything does not get an empty store now.
    if (known && !known.some((d) => d.name === 'soma-offline')) return;
    await wipeAnswers();
  }, undefined);
}

export async function keepAnswer(path: string, text: string, at = Date.now()): Promise<void> {
  const person = confirmed;
  if (person) await quietly(() => writeAnswer(person, path, text, at), undefined);
}

const readable = (path: string): boolean =>
  [...rules.always, ...rules.ofToday, ...rules.shortened].some((r) => r.test(path));
const mayKeep = (path: string): boolean =>
  rules.always.some((r) => r.test(path)) ||
  rules.ofToday.some((r) => {
    const id = r.exec(path)?.[1];
    return id !== undefined && todaysIds.has(id);
  });

const answerFrom = (kept: Kept): Response => {
  setOldest(oldest === null ? kept.at : Math.min(oldest, kept.at));
  return new Response(kept.text, {
    status: 200,
    headers: {
      'content-type': 'application/json',
      [AS_OF_HEADER]: new Date(kept.at).toISOString(),
    },
  });
};

export function withKeptAnswers(send: Fetch): Fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, window.location.origin);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const path = url.pathname;
    if (
      method.toUpperCase() !== 'GET' ||
      url.origin !== window.location.origin ||
      !path.startsWith('/api/') ||
      url.search !== '' ||
      !anyComputer() ||
      !readable(path)
    ) {
      return send(input, init);
    }
    if (isOffline()) {
      const kept = await copyOf(path);
      if (kept) return answerFrom(kept);
    }
    const asked = (async () => {
      const res = await send(input, init);
      if (!(await serverAnswered(res))) throw new BadAnswer(res);
      if (res.status === 200 && confirmed && mayKeep(path)) {
        const copy = res.clone();
        void copy.text().then(
          (text) => keepAnswer(path, text),
          () => undefined,
        );
      }
      return res;
    })();
    // A call can hang for minutes on Wi-Fi without internet: the copy is given as soon as we know.
    let stop = () => {};
    const gone = new Promise<Response>((resolve) => {
      stop = subscribeConnection(() => {
        if (!isOffline()) return;
        void copyOf(path).then((kept) => kept && resolve(answerFrom(kept)));
      });
    });
    try {
      return await Promise.race([asked, gone]);
    } catch (err) {
      if (err instanceof BadAnswer || err instanceof TypeError) {
        // One address that fails while the server is there is a fault to show, not to cover up.
        const kept = (await checkServer()) ? null : await copyOf(path);
        if (kept) return answerFrom(kept);
        if (err instanceof BadAnswer) return err.res;
      }
      throw err;
    } finally {
      stop();
    }
  };
}

/** Something in front of our server answered instead of it. */
class BadAnswer extends Error {
  constructor(readonly res: Response) {
    super('no answer from the server');
  }
}

/** Once, right after `installConnection()`. */
export function installKeptAnswers(keep: KeepRules): void {
  rules = keep;
  window.fetch = withKeptAnswers(window.fetch.bind(window));
  subscribeConnection(() => {
    if (!isOffline()) setOldest(null);
  });
}
