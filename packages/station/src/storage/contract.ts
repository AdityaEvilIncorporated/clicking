import { expect, it } from 'vitest';
import { StorageKeyError, type ObjectStorage } from './types';

/**
 * The ObjectStorage contract every adapter must pass (T-015, T-029). Call it inside a describe
 * block. `make` returns a fresh, empty store and the clinic prefix its keys must live under
 * (`clinics/<uuid>`): the Postgres adapter only accepts its own clinic's keys.
 */
export interface ContractSubject {
  storage: ObjectStorage;
  prefix: string;
}

export function runStorageContract(make: () => ContractSubject | Promise<ContractSubject>): void {
  it('put → head → get round-trips bytes and content type', async () => {
    const { storage: s, prefix: CLINIC } = await make();
    const bytes = new Uint8Array([0, 1, 2, 250, 255]);
    const meta = await s.put(`${CLINIC}/audio/a.webm`, bytes, { contentType: 'audio/webm' });
    expect(meta).toEqual({ key: `${CLINIC}/audio/a.webm`, size: 5, contentType: 'audio/webm' });
    expect(await s.head(`${CLINIC}/audio/a.webm`)).toEqual(meta);
    const got = await s.get(`${CLINIC}/audio/a.webm`);
    expect(got?.contentType).toBe('audio/webm');
    expect([...(got?.body ?? [])]).toEqual([0, 1, 2, 250, 255]);
  });

  it('strings are stored as UTF-8 with a default content type', async () => {
    const { storage: s, prefix: CLINIC } = await make();
    await s.put(`${CLINIC}/notes/n.txt`, 'नमस्ते test');
    const got = await s.get(`${CLINIC}/notes/n.txt`);
    expect(new TextDecoder().decode(got?.body)).toBe('नमस्ते test');
    expect(got?.contentType).toBe('application/octet-stream');
  });

  it('put overwrites, and mutating the input afterwards does not change the object', async () => {
    const { storage: s, prefix: CLINIC } = await make();
    const buf = new Uint8Array([1, 1, 1]);
    await s.put(`${CLINIC}/x.bin`, buf);
    buf[0] = 9;
    expect([...((await s.get(`${CLINIC}/x.bin`))?.body ?? [])]).toEqual([1, 1, 1]);
    await s.put(`${CLINIC}/x.bin`, new Uint8Array([2]));
    expect((await s.head(`${CLINIC}/x.bin`))?.size).toBe(1);
  });

  it('missing objects: get/head return null and delete is idempotent', async () => {
    const { storage: s, prefix: CLINIC } = await make();
    expect(await s.get(`${CLINIC}/nope`)).toBeNull();
    expect(await s.head(`${CLINIC}/nope`)).toBeNull();
    await expect(s.delete(`${CLINIC}/nope`)).resolves.toBeUndefined();
  });

  it('delete removes the object (raw-audio wipe path)', async () => {
    const { storage: s, prefix: CLINIC } = await make();
    await s.put(`${CLINIC}/audio/b.webm`, 'x');
    await s.delete(`${CLINIC}/audio/b.webm`);
    expect(await s.get(`${CLINIC}/audio/b.webm`)).toBeNull();
  });

  it('list returns sorted keys under a prefix only', async () => {
    const { storage: s, prefix: CLINIC } = await make();
    await s.put(`${CLINIC}/audio/2.webm`, 'b');
    await s.put(`${CLINIC}/audio/1.webm`, 'a');
    await s.put(`${CLINIC}/rx/1.pdf`, 'c');
    expect(await s.list(`${CLINIC}/audio/`)).toEqual([
      `${CLINIC}/audio/1.webm`,
      `${CLINIC}/audio/2.webm`,
    ]);
    expect(await s.list('')).toHaveLength(3);
  });

  it('rejects unsafe keys before any I/O', async () => {
    const { storage: s } = await make();
    for (const bad of ['', '/abs', 'a/../b', 'a//b', 'a/./b', 'sp ace', 'a?b', 'x'.repeat(1025)]) {
      await expect(s.put(bad, 'x')).rejects.toBeInstanceOf(StorageKeyError);
    }
    await expect(s.list('../')).rejects.toBeInstanceOf(StorageKeyError);
  });
}
