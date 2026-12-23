import { describe, expect, it } from 'vitest';
import { BundleFormatError, decodeBundle, encodeBundle, upsertFrame } from '../api/bundle';
import {
  bundleKey,
  finishedMarkerKey,
  parseAudioKey,
  sessionOfKey,
  sessionPrefix,
  sweptMarkerKey,
} from '../api/keys';
import { CLINIC_A, SESSION } from './helpers';

describe('audio keys', () => {
  it('hold ids and times only and round-trip', () => {
    const t = 1_766_300_000_123;
    expect(bundleKey(CLINIC_A, SESSION, t)).toBe(`scribe-audio/${CLINIC_A}/${SESSION}/a-${t}.bin`);
    expect(parseAudioKey(bundleKey(CLINIC_A, SESSION, t))).toEqual({
      clinicId: CLINIC_A,
      sessionId: SESSION,
      kind: 'bundle',
      atMs: t,
    });
    expect(parseAudioKey(finishedMarkerKey(CLINIC_A, SESSION, t))?.kind).toBe('finished');
    expect(parseAudioKey(sweptMarkerKey(CLINIC_A, SESSION, 5))?.atMs).toBe(5);
    expect(parseAudioKey(`scribe-audio/${CLINIC_A}/${SESSION}/x.webm`)).toBeNull();
    expect(sessionOfKey(`scribe-audio/${CLINIC_A}/${SESSION}/x.webm`)).toEqual({
      clinicId: CLINIC_A,
      sessionId: SESSION,
    });
    expect(sessionOfKey('scribe-audio/x.webm')).toBeNull();
  });

  it('refuse anything that is not a uuid (no names or phones in keys)', () => {
    expect(() => sessionPrefix('Ramesh Kumar', SESSION)).toThrow(TypeError);
    expect(() => sessionPrefix(CLINIC_A, '+919000000000')).toThrow(TypeError);
    expect(() => bundleKey(CLINIC_A, SESSION, -1)).toThrow(RangeError);
  });
});

describe('audio bundle', () => {
  it('round-trips frames in seq order and replaces a re-uploaded seq', () => {
    const a = { seq: 2, bytes: new Uint8Array([1, 2, 3]) };
    const b = { seq: 0, bytes: new Uint8Array([9]) };
    const decoded = decodeBundle(encodeBundle([a, b]));
    expect(decoded.map((f) => f.seq)).toEqual([0, 2]);
    expect(decoded[1]?.bytes).toEqual(a.bytes);
    const replaced = upsertFrame(decoded, { seq: 2, bytes: new Uint8Array([7]) });
    expect(replaced.map((f) => [f.seq, [...f.bytes]])).toEqual([
      [0, [9]],
      [2, [7]],
    ]);
    expect(decodeBundle(encodeBundle([]))).toEqual([]);
  });

  it('rejects corrupt input', () => {
    expect(() => decodeBundle(new Uint8Array([1, 2, 3, 4]))).toThrow(BundleFormatError);
    const ok = encodeBundle([{ seq: 1, bytes: new Uint8Array(10) }]);
    expect(() => decodeBundle(ok.slice(0, ok.length - 1))).toThrow(BundleFormatError);
    expect(() => decodeBundle(ok.slice(0, 7))).toThrow(BundleFormatError);
    expect(() =>
      encodeBundle([
        { seq: 1, bytes: new Uint8Array() },
        { seq: 1, bytes: new Uint8Array() },
      ]),
    ).toThrow(BundleFormatError);
    expect(() => encodeBundle([{ seq: 70_000, bytes: new Uint8Array() }])).toThrow(
      BundleFormatError,
    );
  });
});
