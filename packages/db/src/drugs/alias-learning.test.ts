// Unit tests for doctor edit alias learning (T-042). Synthetic brand names only, zero PII.
import type { EditDiff } from '@clinic-os/schemas';
import { describe, expect, it, vi } from 'vitest';
import type { Tx } from '../client';
import {
  extractBrandAliasCandidates,
  isSafeAliasText,
  learnAliasesFromEditDiff,
  normalizeAliasText,
} from './alias-learning';

const CLINIC_A = '00000000-0000-4000-8000-0000000000aa';
const DRUG_DOLO = '00000000-0000-4000-8000-000000000101';
const DRUG_PAND = '00000000-0000-4000-8000-000000000102';

describe('normalizeAliasText', () => {
  it.each([
    ['  Tab. Dholo 650 mg  ', 'dholo 650'],
    ['Cap. Pan - Dee', 'pan - dee'],
    ['Syrup Calpoll 250mg', 'calpoll 250'],
    ['tablet', ''],
  ])('%j → %j', (raw, want) => {
    expect(normalizeAliasText(raw)).toBe(want);
  });
});

describe('isSafeAliasText (zero-PII guard)', () => {
  it.each([
    ['dholo 650', true],
    ['Og men tin 625', true],
    ['pandi', true],
    ['Pan-D', true],
    ['Tab. Ajitral 500 mg', true],
    // Too short / purely numeric
    ['ab', false],
    ['650', false],
    ['', false],
    // Phone / MRN / UHID-like digit sequences
    ['9876543210', false],
    ['dholo 987654', false],
    ['dholo 12345', false],
    ['123 456 78', false],
    // Email / URL / PII markers
    ['test@example.com', false],
    ['https://example.invalid', false],
    ['Mr Sample Name', false],
    ['Mrs TestBrand', false],
    ['patient fever brand', false],
    ['UHID 4421', false],
    ['age 40 brand', false],
    // Sentence / control char / invalid punctuation
    ['one two three four five', false],
    ['bad\nbrand', false],
    ['brand/with/slash', false],
  ])('%j → %s', (text, want) => {
    expect(isSafeAliasText(text)).toBe(want);
  });
});

describe('extractBrandAliasCandidates', () => {
  it('extracts valid mishearing replacements and deduplicates repeats', () => {
    const diff: EditDiff = [
      {
        op: 'replace',
        path: '/medications/0/brand',
        before: 'Tab. Dholo 650 mg',
        after: 'Dolo 650',
      },
      { op: 'replace', path: '/medications/0/dose', before: '1 tab', after: '2 tab' },
      {
        op: 'replace',
        path: '/medications/1/brand',
        before: 'Og men tin 625',
        after: 'Augmentin 625 Duo',
      },
      { op: 'replace', path: '/medications/2/brand', before: 'dholo 650', after: 'Dolo 650' },
      { op: 'add', path: '/medications/3/brand', after: 'Pandi' },
      { op: 'remove', path: '/medications/4/brand', before: 'Oldbrand' },
    ];
    expect(extractBrandAliasCandidates(diff)).toEqual([
      {
        alias: 'dholo 650',
        aliasKey: 'dholo650',
        targetBrand: 'Dolo 650',
        targetBrandKey: 'dolo650',
        medicationIndex: 0,
      },
      {
        alias: 'og men tin 625',
        aliasKey: 'ogmentin625',
        targetBrand: 'Augmentin 625 Duo',
        targetBrandKey: 'augmentin625duo',
        medicationIndex: 1,
      },
    ]);
  });

  it('rejects formatting-only edits, strength-only edits, and PII-like values', () => {
    const diff: EditDiff = [
      { op: 'replace', path: '/medications/0/brand', before: 'Tab Dolo 650', after: 'Dolo 650' },
      { op: 'replace', path: '/medications/1/brand', before: 'Dolo 500', after: 'Dolo 650' },
      {
        op: 'replace',
        path: '/medications/2/brand',
        before: 'Mr Synthetic 98765',
        after: 'Dolo 650',
      },
      { op: 'replace', path: '/medications/3/brand', before: null, after: 'Pan-D' },
      { op: 'replace', path: '/medications/4/brand', before: 'pandi', after: '   ' },
    ];
    expect(extractBrandAliasCandidates(diff)).toEqual([]);
  });

  it('handles null, empty, and maxCandidates limits safely', () => {
    expect(extractBrandAliasCandidates(null)).toEqual([]);
    expect(extractBrandAliasCandidates(undefined)).toEqual([]);
    expect(extractBrandAliasCandidates([])).toEqual([]);
    const diff: EditDiff = [
      { op: 'replace', path: '/medications/0/brand', before: 'dholo 650', after: 'Dolo 650' },
      { op: 'replace', path: '/medications/1/brand', before: 'pandi', after: 'Pan-D' },
    ];
    expect(extractBrandAliasCandidates(diff, { maxCandidates: 1 })).toHaveLength(1);
    expect(extractBrandAliasCandidates(diff, { maxCandidates: 0 })).toEqual([]);
  });
});

describe('learnAliasesFromEditDiff', () => {
  function makeMockTx(responses: unknown[][]) {
    let call = 0;
    const execute = vi.fn(async () => responses[call++] ?? []);
    return { tx: { execute } as unknown as Tx, execute };
  }

  it('throws on invalid clinicId UUID', async () => {
    const { tx } = makeMockTx([]);
    await expect(
      learnAliasesFromEditDiff(tx, { editDiff: [], clinicId: 'not-a-uuid' }),
    ).rejects.toThrow('clinicId must be a valid UUID');
  });

  it('upserts valid alias, skips missing brand, collision with existing brand, and empty phonetic', async () => {
    const diff: EditDiff = [
      { op: 'replace', path: '/medications/0/brand', before: 'dholo 650', after: 'Dolo 650' },
      { op: 'replace', path: '/medications/1/brand', before: 'pandi', after: 'Missing Brand' },
      { op: 'replace', path: '/medications/2/brand', before: 'crocin 500', after: 'Dolo 650' },
      { op: 'replace', path: '/medications/3/brand', before: 'qqqzz', after: 'Pan-D' },
    ];
    const { tx, execute } = makeMockTx([
      // 0: dholo 650 → lookup Dolo 650 (found), collision (none), insert (ok)
      [{ id: DRUG_DOLO }],
      [],
      [{ drug_id: DRUG_DOLO, alias: 'dholo 650', alias_key: 'dholo650' }],
      // 1: pandi → lookup Missing Brand (not found)
      [],
      // 2: crocin 500 → lookup Dolo 650 (found), collision (found another drug!)
      [{ id: DRUG_DOLO }],
      [{ id: '00000000-0000-4000-8000-000000000999' }],
      // 3: qqqzz → lookup Pan-D (found), collision (none), insert (empty phonetic -> 0 rows)
      [{ id: DRUG_PAND }],
      [],
      [],
    ]);

    const result = await learnAliasesFromEditDiff(tx, { editDiff: diff, clinicId: CLINIC_A });
    expect(result.candidates).toHaveLength(4);
    expect(result.upserted).toEqual([
      { drugId: DRUG_DOLO, alias: 'dholo 650', aliasKey: 'dholo650' },
    ]);
    expect(result.skipped).toEqual([
      { alias: 'pandi', targetBrand: 'Missing Brand', reason: 'brand_not_found' },
      { alias: 'crocin 500', targetBrand: 'Dolo 650', reason: 'alias_is_existing_brand' },
      { alias: 'qqqzz', targetBrand: 'Pan-D', reason: 'empty_phonetic' },
    ]);
    expect(execute).toHaveBeenCalledTimes(9);
  });

  it('does not touch the DB when there are no safe candidates', async () => {
    const { tx, execute } = makeMockTx([]);
    const result = await learnAliasesFromEditDiff(tx, { editDiff: null });
    expect(result).toEqual({ candidates: [], upserted: [], skipped: [] });
    expect(execute).not.toHaveBeenCalled();
  });
});
