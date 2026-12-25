import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createListMatcher } from '@clinic-os/scribe';
import { normalizeDurationString } from '../../src/normalize';
import { encodeWav } from '../../synthetic-audio/noise';
import { MockBakeoffAdapter } from '../adapters/mock';
import { loadLocalClipItems } from '../cli';
import { importOwnerSyntheticSet, normalizeRouteString } from '../import-owner-set';
import { formatBenchmarkMarkdown, runBakeoffCandidate } from '../metrics';
import { buildMasterDrugs, OWNER_SET_SAFETY_RULES } from '../safety-rules';

function makeSyntheticSetDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'owner-synth-'));
  mkdirSync(join(dir, 'clean'), { recursive: true });
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'ground_truth'), { recursive: true });

  const pcm = new Int16Array(2400);
  for (let i = 0; i < pcm.length; i += 1) {
    pcm[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / 24000) * 6000);
  }
  const wav = encodeWav(pcm, 24000);
  writeFileSync(join(dir, 'clean/consult01.wav'), wav);
  writeFileSync(join(dir, 'clean/consult10.wav'), wav);

  writeFileSync(
    join(dir, 'scripts/consult01.txt'),
    [
      'Doctor: Aaiye, kya takleef hai?',
      'Patient: Do din se bukhar aa raha hai.',
      'Doctor: Dolo 650 leni hai, ek goli subah, dopahar, aur raat, teen din ke liye. Raat ko bukhar zyada lage toh Crocin bhi le lena.',
    ].join('\n'),
  );
  writeFileSync(
    join(dir, 'scripts/consult10.txt'),
    [
      'Doctor: Kya dikkat hai?',
      'Patient: Jalan ho rahi hai, pichle saal Zifi 200 khai thi. Mujhe penicillin se allergy hai.',
      'Doctor: Infection ke liye Augmentin 625 subah aur raat, paanch din ke liye lo.',
    ].join('\n'),
  );

  writeFileSync(
    join(dir, 'ground_truth/consult01.json'),
    JSON.stringify({
      drugs: [
        {
          brand: 'Dolo 650',
          generic_salt: 'Paracetamol',
          dose: '650 mg (1 tablet)',
          frequency: 'three times a day (subah, dopahar, raat)',
          duration: '3 days',
          route: 'oral',
          instructions: 'khane ke baad',
          source_quote: 'Dolo 650 leni hai, ek goli subah, dopahar, aur raat, teen din ke liye.',
        },
        {
          brand: 'Crocin',
          generic_salt: 'Paracetamol',
          dose: null,
          frequency: 'SOS (at night if fever or body ache is high)',
          duration: null,
          route: null,
          instructions: 'raat ko bukhar zyada lage toh',
          source_quote: 'Raat ko bukhar zyada lage toh Crocin bhi le lena.',
        },
      ],
      advice: ['Drink plenty of water'],
      follow_up: '3 days',
      expected_flags: ['duplicate_salt:paracetamol'],
      not_prescribed_mentions: [],
    }),
  );

  writeFileSync(
    join(dir, 'ground_truth/consult10.json'),
    JSON.stringify({
      drugs: [
        {
          brand: 'Augmentin 625',
          generic_salt: 'Amoxicillin + Clavulanic Acid',
          dose: '625 mg (1 tablet)',
          frequency: 'twice daily (subah aur raat)',
          duration: '5 days',
          route: 'oral',
          instructions: 'khane ke baad',
          source_quote: 'Augmentin 625 subah aur raat, paanch din ke liye lo.',
        },
      ],
      advice: ['Drink 3 liters of water'],
      follow_up: '5 days (if symptoms persist)',
      expected_flags: ['allergy:penicillin'],
      not_prescribed_mentions: ['Zifi 200'],
    }),
  );

  writeFileSync(
    join(dir, 'manifest_consult01_to_consult40.json'),
    JSON.stringify([
      {
        index: 1,
        id: 'consult01',
        wav_file: 'clean/consult01.wav',
        script_file: 'scripts/consult01.txt',
        ground_truth_file: 'ground_truth/consult01.json',
        duration_sec: 80.4,
        sample_rate: 24000,
        channels: 1,
      },
      {
        index: 10,
        id: 'consult10',
        wav_file: 'clean/consult10.wav',
        script_file: 'scripts/consult10.txt',
        ground_truth_file: 'ground_truth/consult10.json',
        duration_sec: 72.1,
        sample_rate: 24000,
        channels: 1,
      },
    ]),
  );

  return dir;
}

describe('T-032 import-owner-set and flag-aware bake-off scoring', () => {
  it('imports owner manifest to AudioClipCaseSchema preserving nulls, D-007 null salt, flags, and noisy Opus variants', async () => {
    const root = makeSyntheticSetDir();
    try {
      const outDir = join(root, 'bakeoff');
      const noisyDir = join(root, 'noisy');
      const noisyOutDir = join(root, 'noisy-bakeoff');

      const res = importOwnerSyntheticSet({
        manifestPath: join(root, 'manifest_consult01_to_consult40.json'),
        outDir,
        withNoisy: true,
        noisyAudioDir: noisyDir,
        noisyOutDir,
        opusRunner: () => ({
          status: 0,
          stdout: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]),
          stderr: '',
        }),
      });

      expect(res.count).toBe(2);
      expect(res.noisyFormat).toBe('opus');
      expect(existsSync(join(outDir, 'c001.json'))).toBe(true);
      expect(existsSync(join(outDir, 'c010.json'))).toBe(true);
      expect(existsSync(join(noisyOutDir, 'c001.json'))).toBe(true);
      expect(existsSync(join(noisyOutDir, 'c010.json'))).toBe(true);

      const c001 = JSON.parse(readFileSync(join(outDir, 'c001.json'), 'utf8')) as {
        expected: { medications: { generic_salt: unknown; dose: unknown; frequency: unknown }[] };
        expectedFlags?: string[];
      };
      expect(c001.expected.medications[0]?.generic_salt).toBeNull();
      expect(c001.expected.medications[0]?.frequency).toBe('TDS');
      expect(c001.expected.medications[1]?.dose).toBeNull();
      expect(c001.expected.medications[1]?.frequency).toBe('SOS');
      expect(c001.expectedFlags).toEqual(['duplicate_salt:paracetamol']);

      const items = loadLocalClipItems(outDir);
      const noisyItems = loadLocalClipItems(noisyOutDir);
      expect(items).toHaveLength(2);
      expect(noisyItems[0]?.clip.expected.audio_quality).toBe('noisy');
      expect(noisyItems[0]?.clip.mimeType).toBe('audio/webm');

      const masterDrugs = buildMasterDrugs(
        ['Dolo 650'],
        items.map((i) => i.clip),
      );
      const matcher = createListMatcher(masterDrugs);
      const expectedMap = new Map(items.map((i) => [i.clip.id, i.clip.expected]));

      const report = await runBakeoffCandidate(
        new MockBakeoffAdapter({
          id: 'mock-vertex',
          label: 'Mock: Vertex asia-south1 (gemini-3.5-flash-lite)',
          baseLatencyMs: 2400,
          expectedByCaseId: expectedMap,
          matcher,
        }),
        items,
        masterDrugs.map((d) => d.brand),
        86,
        OWNER_SET_SAFETY_RULES,
      );

      expect(report.gate.pass).toBe(true);
      expect(report.summary.drugF1).toBe(1);
      expect(report.summary.doseHallucinationRate).toBe(0);
      expect(report.summary.flagRecall).toBe(1);
      expect(report.summary.notPrescribedLeaks).toBe(0);

      const md = formatBenchmarkMarkdown([report], {
        dateIso: '2026-12-20',
        clipCount: items.length,
        mode: 'mock',
        datasetLabel: 'Owner synthetic consults (2 fixture cases)',
      });
      expect(md).toContain('Flag Recall');
      expect(md).toContain('100.00%');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('supports noisy WAV fallback when ffmpeg/opusenc is missing and allowWavFallback is enabled', () => {
    const root = makeSyntheticSetDir();
    try {
      const res = importOwnerSyntheticSet({
        manifestPath: join(root, 'manifest_consult01_to_consult40.json'),
        outDir: join(root, 'bakeoff'),
        withNoisy: true,
        noisyAudioDir: join(root, 'noisy'),
        noisyOutDir: join(root, 'noisy-bakeoff'),
        allowWavFallback: true,
        opusRunner: () => ({
          status: 1,
          stdout: new Uint8Array(0),
          stderr: 'missing binary',
        }),
      });
      expect(res.noisyFormat).toBe('wav');
      const noisyItems = loadLocalClipItems(join(root, 'noisy-bakeoff'));
      expect(noisyItems[0]?.clip.mimeType).toBe('audio/wav');
      expect(noisyItems[0]?.audioBytes.byteLength).toBeGreaterThan(44);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('normalizes drop/inhaler route labels to canonical RouteSchema values', () => {
    expect(normalizeRouteString('ear drops')).toBe('otic');
    expect(normalizeRouteString('Eye Drops')).toBe('ophthalmic');
    expect(normalizeRouteString('nasal spray')).toBe('nasal');
    expect(normalizeRouteString('inhaler')).toBe('inhalation');
    expect(normalizeRouteString('oral')).toBe('oral');
    expect(normalizeDurationString('first 3 days of period (period ke pehle teen din)')).toEqual({
      value: 3,
      unit: 'days',
    });
  });
});
