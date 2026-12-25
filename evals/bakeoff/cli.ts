import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createListMatcher, joinWebm, type EvalDataset } from '@clinic-os/scribe';
import { DEFAULT_GEMINI_MODEL_ID } from '@clinic-os/station/ai';
import { retryingFetch } from '../src/compare';
import { loadCases, loadFormulary } from '../src/load';
import { inrPerUsdFromEnv } from '../src/pricing';
import { MockBakeoffAdapter } from './adapters/mock';
import {
  liveCandidate,
  verifyGeminiDev,
  verifyVertex as verifyVertexModel,
} from './adapters/provider';
import type { AudioBakeoffAdapter } from './adapters/types';
import {
  formatBenchmarkMarkdown,
  runBakeoffCandidate,
  toScribeEvalReportJson,
  type BakeoffCandidateReport,
  type BakeoffClipItem,
} from './metrics';
import { buildMasterDrugs, OWNER_SET_SAFETY_RULES } from './safety-rules';
import { AudioClipCaseSchema, BakeoffCandidateIdSchema, type BakeoffCandidateId } from './types';

function parseArgs(argv: readonly string[]): {
  verifyVertex: boolean;
  verifyGeminiDev: boolean;
  clipsDir: string | null;
  candidates: BakeoffCandidateId[];
  outPath: string | null;
  jsonPath: string | null;
  jsonCandidate: BakeoffCandidateId | null;
  dataset: EvalDataset;
  datasetLabel: string | null;
  pipelineVersion: string;
} {
  let verifyVertex = false;
  let verifyGeminiDevFlag = false;
  let clipsDir: string | null = null;
  let outPath: string | null = null;
  let jsonPath: string | null = null;
  let jsonCandidate: BakeoffCandidateId | null = null;
  let dataset: EvalDataset = 'synthetic_gold';
  let datasetLabel: string | null = null;
  let pipelineVersion = process.env.GITHUB_SHA?.slice(0, 12) ?? 'local';
  let candidates: BakeoffCandidateId[] = ['mock-vertex', 'mock-azure-bedrock'];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--verify-vertex') {
      verifyVertex = true;
    } else if (arg === '--verify-gemini-dev') {
      verifyGeminiDevFlag = true;
    } else if (arg === '--clips' && argv[i + 1]) {
      clipsDir = resolve(argv[i + 1] ?? '');
      i += 1;
    } else if (arg === '--out' && argv[i + 1]) {
      outPath = resolve(argv[i + 1] ?? '');
      i += 1;
    } else if (arg === '--json' && argv[i + 1]) {
      jsonPath = resolve(argv[i + 1] ?? '');
      i += 1;
    } else if (arg === '--json-candidate' && argv[i + 1]) {
      jsonCandidate = BakeoffCandidateIdSchema.parse((argv[i + 1] ?? '').trim());
      i += 1;
    } else if (arg === '--dataset' && argv[i + 1]) {
      const ds = argv[i + 1];
      if (ds !== 'owner_clips' && ds !== 'synthetic_gold') {
        throw new Error(`bakeoff: --dataset must be owner_clips or synthetic_gold (got "${ds}")`);
      }
      dataset = ds;
      i += 1;
    } else if (arg === '--dataset-label' && argv[i + 1]) {
      datasetLabel = argv[i + 1] ?? null;
      i += 1;
    } else if (arg === '--pipeline-version' && argv[i + 1]) {
      pipelineVersion = argv[i + 1] ?? pipelineVersion;
      i += 1;
    } else if (arg === '--candidates' && argv[i + 1]) {
      candidates = (argv[i + 1] ?? '')
        .split(',')
        .map((s) => BakeoffCandidateIdSchema.parse(s.trim()));
      i += 1;
    }
  }
  return {
    verifyVertex,
    verifyGeminiDev: verifyGeminiDevFlag,
    clipsDir,
    candidates,
    outPath,
    jsonPath,
    jsonCandidate,
    dataset,
    datasetLabel,
    pipelineVersion,
  };
}

export function loadLocalClipItems(clipsDir: string): BakeoffClipItem[] {
  const files = readdirSync(clipsDir)
    .filter((f) => /^c\d{3}\.json$/i.test(f) || (f.endsWith('.json') && f !== 'manifest.json'))
    .sort();
  if (files.length === 0) {
    throw new Error(`No clip manifest JSON files found in ${clipsDir}`);
  }
  return files.map((file) => {
    const parsed = AudioClipCaseSchema.parse(
      JSON.parse(readFileSync(resolve(clipsDir, file), 'utf8')) as unknown,
    );
    const read = (name: string) => new Uint8Array(readFileSync(resolve(clipsDir, name)));
    // Joined the way the server joins them, so the score covers that step too.
    const audioBytes = Array.isArray(parsed.audioFile)
      ? joinWebm(parsed.audioFile.map(read))
      : read(parsed.audioFile);
    return { clip: parsed, audioBytes };
  });
}

function loadSyntheticMockItems(): BakeoffClipItem[] {
  const goldCases = loadCases();
  return goldCases.map((gc) => ({
    clip: {
      id: gc.id,
      synthetic: true,
      title: gc.title,
      audioFile: `${gc.id}.webm`,
      mimeType: 'audio/webm',
      durationSeconds: 120,
      expected: gc.expected,
      referenceTranscript: gc.transcript,
    },
    audioBytes: new Uint8Array(0),
  }));
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const isCi = Boolean(process.env.CI);

  if (opts.verifyVertex) {
    if (isCi) {
      throw new Error('bakeoff: --verify-vertex is manual-only and refused when CI is set');
    }
    const res = await verifyVertexModel();
    console.log(`vertex-verify: OK region=asia-south1 latencyMs=${res.latencyMs}`);
    return;
  }

  if (opts.verifyGeminiDev) {
    if (isCi) {
      throw new Error('bakeoff: --verify-gemini-dev is manual-only and refused when CI is set');
    }
    const res = await verifyGeminiDev();
    console.log(`gemini-dev-verify: OK provider=${res.providerId} latencyMs=${res.latencyMs}`);
    return;
  }

  const formulary = loadFormulary();
  const items = opts.clipsDir ? loadLocalClipItems(opts.clipsDir) : loadSyntheticMockItems();
  const masterDrugs = buildMasterDrugs(
    formulary.brands,
    items.map((i) => i.clip),
  );
  const allBrands = masterDrugs.map((d) => d.brand);
  const matcher = createListMatcher(masterDrugs);
  const expectedById = new Map(items.map((item) => [item.clip.id, item.clip.expected]));
  const inrPerUsd = inrPerUsdFromEnv(process.env);

  const adapters: AudioBakeoffAdapter[] = opts.candidates.map((id) => {
    if (id === 'mock-vertex') {
      return new MockBakeoffAdapter({
        id: 'mock-vertex',
        label: `Mock: Vertex asia-south1 (${DEFAULT_GEMINI_MODEL_ID})`,
        baseLatencyMs: 2400,
        expectedByCaseId: expectedById,
        matcher,
      });
    }
    if (id === 'mock-azure-bedrock') {
      return new MockBakeoffAdapter({
        id: 'mock-azure-bedrock',
        label: 'Mock: Azure centralindia + Bedrock India',
        baseLatencyMs: 3600,
        expectedByCaseId: expectedById,
        matcher,
      });
    }
    if (isCi) {
      throw new Error(`bakeoff: live network candidate "${id}" is refused when CI is set`);
    }
    // Waits when Google is busy or the key's limit is reached: that is not a wrong answer.
    return liveCandidate(id, masterDrugs, process.env, { fetch: retryingFetch() });
  });

  const reports: BakeoffCandidateReport[] = [];
  for (const adapter of adapters) {
    reports.push(
      await runBakeoffCandidate(adapter, items, allBrands, inrPerUsd, OWNER_SET_SAFETY_RULES),
    );
  }

  const hasIndiaLive = reports.some(
    (r) =>
      r.candidateId === 'vertex-audio' ||
      r.candidateId === 'google-paid' ||
      r.candidateId === 'azure-asr-bedrock-llm',
  );
  const mode: 'mock' | 'dev_synthetic' | 'live' = hasIndiaLive
    ? 'live'
    : reports.some((r) => r.candidateId === 'gemini-dev')
      ? 'dev_synthetic'
      : 'mock';

  const markdown = formatBenchmarkMarkdown(reports, {
    dateIso: new Date().toISOString().slice(0, 10),
    clipCount: items.length,
    mode,
    datasetLabel:
      opts.datasetLabel ??
      (opts.dataset === 'owner_clips'
        ? 'Owner role-play clips (~/ClinicOS-clips)'
        : 'T-030 synthetic Hinglish set (56 gold consults)'),
  });

  if (opts.outPath) {
    writeFileSync(opts.outPath, markdown, 'utf8');
    console.log(`bakeoff: wrote report to ${opts.outPath}`);
  } else {
    console.log(markdown);
  }

  if (opts.jsonPath) {
    const chosen =
      (opts.jsonCandidate
        ? reports.find((r) => r.candidateId === opts.jsonCandidate)
        : reports[0]) ?? reports[0];
    if (!chosen) {
      throw new Error('bakeoff: no candidate report available for --json output');
    }
    const aiMode =
      chosen.candidateId === 'gemini-dev'
        ? 'dev_synthetic'
        : chosen.candidateId === 'vertex-audio' || chosen.candidateId === 'azure-asr-bedrock-llm'
          ? 'vertex_mumbai'
          : chosen.candidateId === 'google-paid'
            ? 'vertex_global'
            : 'mock';
    const jsonReport = toScribeEvalReportJson(chosen, {
      dataset: opts.dataset,
      aiMode,
      ...(aiMode === 'vertex_global'
        ? { modelId: (process.env.GOOGLE_SCRIBE_MODEL_ID ?? '').trim() }
        : {}),
      pipelineVersion: opts.pipelineVersion,
    });
    writeFileSync(opts.jsonPath, `${JSON.stringify(jsonReport, null, 2)}\n`, 'utf8');
    console.log(`bakeoff: wrote gate JSON (${chosen.candidateId}) to ${opts.jsonPath}`);
  }

  if (reports.some((r) => !r.gate.pass)) {
    process.exitCode = 1;
  }
}

const isEntrypoint = process.argv[1]?.endsWith('cli.ts');
if (isEntrypoint) {
  void main();
}
