/*
 * What an approved computer keeps (docs/OFFLINE.md): encrypted with AES-GCM under a key that the
 * browser can use but no script can read, one key per clinic and person. Rows in the clear hold
 * ids, addresses made of ids, and times. Nothing here is ever logged.
 */

export const DB_NAME = 'soma-offline';
const DB_VERSION = 1;
const KEYS = 'keys';
const ANSWERS = 'answers';
const PERSON = 'person';

/** Who the kept answers belong to. */
export interface Person {
  clinicId: string;
  userId: string;
}
export const personId = (p: Person): string => `${p.clinicId}:${p.userId}`;

export interface Kept {
  /** When the server gave it. */
  at: number;
  text: string;
}

interface PersonRow {
  id: 'now';
  person: Person;
  /** Last time the server confirmed the person and the computer. */
  confirmedAt: number;
}

export interface Sealed {
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}
interface AnswerRow extends Sealed {
  /** person | path */
  id: string;
  at: number;
}

const req = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(new Error('offline store: request failed'));
  });
const done = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(new Error('offline store: not written'));
    tx.onabort = () => reject(new Error('offline store: not written'));
  });

let opening: Promise<IDBDatabase> | null = null;

export function openStore(): Promise<IDBDatabase> {
  opening ??= (async () => {
    const open = indexedDB.open(DB_NAME, DB_VERSION);
    open.onupgradeneeded = () => {
      for (const [name, keyPath] of [
        [KEYS, undefined],
        [ANSWERS, 'id'],
        [PERSON, 'id'],
      ] as const) {
        open.result.createObjectStore(name, keyPath ? { keyPath } : undefined);
      }
    };
    const db = await req(open);
    // A newer version of the app in another tab may change the store.
    db.onversionchange = () => {
      db.close();
      opening = null;
    };
    db.onclose = () => {
      opening = null;
    };
    return db;
  })();
  opening.catch(() => {
    opening = null;
  });
  return opening;
}

async function keyOf(person: Person, make: boolean): Promise<CryptoKey | null> {
  const db = await openStore();
  const id = personId(person);
  const read = async () =>
    ((await req(db.transaction(KEYS).objectStore(KEYS).get(id))) as CryptoKey | undefined) ?? null;
  const have = await read();
  if (have || !make) return have;
  const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  // `add`, not `put`: when two tabs make one at the same time, both use the one that was first.
  const tx = db.transaction(KEYS, 'readwrite');
  const adding = tx.objectStore(KEYS).add(fresh, id);
  await new Promise<void>((resolve) => {
    adding.onsuccess = () => resolve();
    adding.onerror = (e) => {
      e.preventDefault();
      resolve();
    };
  });
  return read();
}

/** `label` is bound to the ciphertext, so a row can't be passed off as another one. */
export async function seal(person: Person, label: string, text: string): Promise<Sealed> {
  const key = await keyOf(person, true);
  if (!key) throw new Error('offline store: no key');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(label) },
    key,
    new TextEncoder().encode(text),
  );
  return { iv, data };
}

export async function unseal(person: Person, label: string, row: Sealed): Promise<string | null> {
  const key = await keyOf(person, false);
  if (!key) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: row.iv, additionalData: new TextEncoder().encode(label) },
      key,
      row.data,
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

export async function readPerson(): Promise<PersonRow | null> {
  const db = await openStore();
  return (
    ((await req(db.transaction(PERSON).objectStore(PERSON).get('now'))) as PersonRow | undefined) ??
    null
  );
}

export async function writePerson(person: Person, confirmedAt: number): Promise<void> {
  const db = await openStore();
  const tx = db.transaction(PERSON, 'readwrite');
  tx.objectStore(PERSON).put({ id: 'now', person, confirmedAt } satisfies PersonRow);
  await done(tx);
}

const answerId = (person: Person, path: string) => `${personId(person)}|${path}`;

export async function writeAnswer(
  person: Person,
  path: string,
  text: string,
  at: number,
): Promise<void> {
  const id = answerId(person, path);
  const sealed = await seal(person, id, text);
  const db = await openStore();
  const tx = db.transaction([ANSWERS, PERSON], 'readwrite');
  // In one step with the check: a sign-out while this was being encrypted must win.
  const now = (await req(tx.objectStore(PERSON).get('now'))) as PersonRow | undefined;
  if (now && personId(now.person) === personId(person)) {
    tx.objectStore(ANSWERS).put({ id, at, ...sealed } satisfies AnswerRow);
  }
  await done(tx);
}

export async function readAnswer(person: Person, path: string): Promise<Kept | null> {
  const db = await openStore();
  const id = answerId(person, path);
  const row = (await req(db.transaction(ANSWERS).objectStore(ANSWERS).get(id))) as
    AnswerRow | undefined;
  if (!row) return null;
  const text = await unseal(person, id, row);
  return text === null ? null : { at: row.at, text };
}

/** Addresses kept for this person. */
export async function keptPaths(person: Person): Promise<Map<string, number>> {
  const db = await openStore();
  const rows = (await req(db.transaction(ANSWERS).objectStore(ANSWERS).getAll())) as AnswerRow[];
  const start = `${personId(person)}|`;
  return new Map(
    rows.filter((r) => r.id.startsWith(start)).map((r) => [r.id.slice(start.length), r.at]),
  );
}

/** Deletes every kept answer, the note of who was here, and the keys. */
export async function wipeAnswers(): Promise<void> {
  const db = await openStore();
  const tx = db.transaction([ANSWERS, PERSON, KEYS], 'readwrite');
  tx.objectStore(ANSWERS).clear();
  tx.objectStore(PERSON).clear();
  tx.objectStore(KEYS).clear();
  await done(tx);
}
