import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScribeProvider } from './factory';
import { MOCK_DRAFT } from './adapters/mock';
import { fakeFetch, geminiText, json } from './test-helpers';
import type { FetchLike, ScribeProvider } from './types';

/*
 * AGENTS A1.3: no PII, transcripts or audio in logs or error messages. The marker strings
 * stand in for patient content (synthetic). Providers are driven through every failure path
 * with responses that echo the marker; neither errors nor console output may contain it.
 */

const MARKER = 'SYNTHMARKER-ZX9Q';
const transcript = { text: `DOCTOR: ${MARKER} ko Dolo 650 dete hain` };
const audio = new TextEncoder().encode(`${MARKER}-fake-opus-bytes`);
const audioB64Marker = btoa(`${MARKER}-fake-opus-bytes`).slice(0, 12);

const ENV = {
  AI_MODE: 'vertex_mumbai',
  GCP_PROJECT_ID: 'cos-synthetic-test',
  VERTEX_MODEL_ID: 'gemini-3.5-flash-lite',
  GCP_ACCESS_TOKEN: 'test-token',
  AZURE_OPENAI_ENDPOINT: 'https://centralindia.api.cognitive.microsoft.com',
  AZURE_OPENAI_KEY: 'test-azure-key',
  AZURE_OPENAI_TRANSCRIBE_DEPLOYMENT: 'gpt-4o-transcribe',
  AWS_REGION: 'ap-south-1',
  AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE',
  AWS_SECRET_ACCESS_KEY: 'test-secret',
  BEDROCK_MODEL_ID: 'in.anthropic.claude-sonnet-5',
};

const echoing: Record<string, () => Response> = {
  'http-500-echo': () => new Response(`upstream error: ${MARKER}`, { status: 500 }),
  'not-json': () => new Response(`${MARKER} not json`, { status: 200 }),
  'bad-shape': () => json({ error: MARKER }),
  'model-text-not-json': () => geminiText(`Sure! ${MARKER}`),
  'model-json-invalid-draft': () =>
    geminiText(JSON.stringify({ ...MOCK_DRAFT, medications: [{ brand: MARKER, dose: 5 }] })),
  'bedrock-text-not-json': () => json({ content: [{ type: 'text', text: `${MARKER} prose` }] }),
  'bedrock-invalid-draft': () =>
    json({
      content: [{ type: 'text', text: JSON.stringify({ medications: [{ brand: MARKER }] }) }],
    }),
  'azure-shape': () => json({ transcript: MARKER }),
};

let logs: string[] = [];
beforeEach(() => {
  logs = [];
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
  }
});
afterEach(() => vi.restoreAllMocks());

function providers(fetch: FetchLike): ScribeProvider[] {
  const sleep = () => Promise.resolve();
  return [
    createScribeProvider(ENV, { fetch, sleep }),
    createScribeProvider(ENV, { fetch, provider: 'azure_bedrock' }),
    createScribeProvider(
      {
        AI_MODE: 'dev_synthetic',
        GEMINI_DEV_SYNTHETIC_API_KEY: 'k',
        VERTEX_MODEL_ID: 'gemini-3.5-flash-lite',
      },
      { fetch, sleep },
    ),
  ];
}

function serialise(e: unknown): string {
  const err = e as Error & { cause?: unknown };
  return [err.message, err.stack ?? '', String(err.cause ?? ''), JSON.stringify(err)].join('\n');
}

describe('no PII, transcripts or audio in errors or logs', () => {
  it.each(Object.keys(echoing))('%s', async (name) => {
    const respond = echoing[name];
    if (!respond) throw new Error('unknown case');
    const f = fakeFetch(respond);
    const errors: string[] = [];
    for (const p of providers(f.fetch)) {
      const calls = [
        () => p.transcribe(audio, 'audio/webm'),
        () => p.extract(transcript, { formulary: [MARKER] }),
        ...(p.extractFromAudio ? [() => p.extractFromAudio?.(audio, 'audio/webm')] : []),
      ];
      for (const call of calls) {
        try {
          await call();
        } catch (e) {
          errors.push(serialise(e));
        }
      }
    }
    expect(errors.length).toBeGreaterThan(0);
    for (const text of [...errors, ...logs]) {
      expect(text).not.toContain(MARKER);
      expect(text).not.toContain(audioB64Marker);
    }
    expect(logs).toEqual([]);
  });

  it('input errors do not echo the mime type or audio', async () => {
    const p = createScribeProvider(ENV, { fetch: fakeFetch(() => json({})).fetch });
    const err = await p.transcribe(audio, `audio/${MARKER}`).catch((e: unknown) => e);
    expect(serialise(err)).toMatch(/unsupported audio type/);
    expect(serialise(err)).not.toContain(MARKER);
  });
});
