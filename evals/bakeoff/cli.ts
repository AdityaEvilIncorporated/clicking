import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadCases, loadFormulary } from '../src/load';
import {
  AzureBedrockFallbackAdapter,
  azureBedrockConfigFromEnv,
} from './adapters/azure-bedrock';
import { MockBakeoffAdapter } from './adapters/mock';
import type { AudioBakeoffAdapter } from './adapters/types';
import {
  VertexAudioAdapter,
  verifyVertexModelId,
  vertexAudioConfigFromEnv,
} from './adapters/vertex-audio';
import {
  formatBenchmarkMarkdown,
  runBakeoffCandidate,
  type BakeoffCandidateReport,
  type BakeoffClipItem,
} from './metrics';
import { DEFAULT_INR_PER_USD } from './pricing';
import { AudioClipCaseSchema, BakeoffCandidateIdSchema, type BakeoffCandidateId } from './types';

function parseArgs(argv: readonly string[]): {
  verifyVertex: boolean;
  clipsDir: string | null;
  candidates: BakeoffCandidateId[];
  outPath: string | null;
} {
  let verifyVertex = false;
  let clipsDir: string | null = null;
  let outPath: string | null = null;
  let candidates: BakeoffCandidateId[] = ['mock-vertex', 'mock-azure-bedrock'];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--verify-vertex') {
      verifyVertex = true;
    } else if (arg === '--clips' && argv[i + 1]) {
      clipsDir = resolve(argv[i + 1] ?? '');
      i += 1;
    } else if (arg === '--out' && argv[i + 1]) {
      outPath = resolve(argv[i + 1] ?? '');
      i += 1;
    } else if (arg === '--candidates' && argv[i + 1]) {
      candidates = (argv[i + 1] ?? '')
        .split(',')
        .map((s) => BakeoffCandidateIdSchema.parse(s.trim()));
      i += 1;
    }
  }
  return { verifyVertex, clipsDir, candidates, outPath };
}

function loadLocalClipItems(clipsDir: string): BakeoffClipItem[] {
  const files = readdirSync(clipsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  if (files.length === 0) {
    throw new Error(`No clip manifest JSON files found in ${clipsDir}`);
  }
  return files.map((file) => {
    const parsed = AudioClipCaseSchema.parse(
      JSON.parse(readFileSync(resolve(clipsDir, file), 'utf8')) as unknown,
    );
    const audioPath = resolve(clipsDir, parsed.audioFile);
    const audioBytes = new Uint8Array(readFileSync(audioPath));
    return { clip: parsed, audioBytes };
  });
}

function loadSyntheticMockItems(): BakeoffClipItem[] {
  const goldCases = loadCases().slice(0, 10);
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
    const cfg = vertexAudioConfigFromEnv();
    const res = await verifyVertexModelId(cfg);
    console.log(
      `vertex-verify: OK region=${res.region} model=${res.model} latencyMs=${res.latencyMs}`,
    );
    return;
  }

  const formulary = loadFormulary();
  const items = opts.clipsDir ? loadLocalClipItems(opts.clipsDir) : loadSyntheticMockItems();
  const expectedById = new Map(items.map((item) => [item.clip.id, item.clip.expected]));
  const inrPerUsd = Number(process.env.BAKEOFF_INR_PER_USD ?? DEFAULT_INR_PER_USD);

  const adapters: AudioBakeoffAdapter[] = opts.candidates.map((id) => {
    if (id === 'mock-vertex') {
      return new MockBakeoffAdapter({
        id: 'mock-vertex',
        label: 'Mock: Vertex asia-south1 (gemini-2.5-flash)',
        baseLatencyMs: 2400,
        expectedByCaseId: expectedById,
      });
    }
    if (id === 'mock-azure-bedrock') {
      return new MockBakeoffAdapter({
        id: 'mock-azure-bedrock',
        label: 'Mock: Azure centralindia + Bedrock India',
        baseLatencyMs: 3600,
        expectedByCaseId: expectedById,
      });
    }
    if (isCi) {
      throw new Error(`bakeoff: live network candidate "${id}" is refused when CI is set`);
    }
    if (id === 'vertex-audio') {
      return new VertexAudioAdapter(vertexAudioConfigFromEnv());
    }
    return new AzureBedrockFallbackAdapter(azureBedrockConfigFromEnv());
  });

  const reports: BakeoffCandidateReport[] = [];
  for (const adapter of adapters) {
    reports.push(await runBakeoffCandidate(adapter, items, formulary.brands, inrPerUsd));
  }

  const mode = adapters.some((a) => a.network) ? 'live' : 'mock';
  const markdown = formatBenchmarkMarkdown(reports, {
    dateIso: new Date().toISOString().slice(0, 10),
    clipCount: items.length,
    mode,
  });

  if (opts.outPath) {
    writeFileSync(opts.outPath, markdown, 'utf8');
    console.log(`bakeoff: wrote report to ${opts.outPath}`);
  } else {
    console.log(markdown);
  }

  if (reports.some((r) => !r.gate.pass)) {
    process.exitCode = 1;
  }
}

void main();
