import { describe, expect, it } from 'vitest';
import { MOCK_DRAFT, MockProvider } from './adapters/mock';
import { VertexProvider } from './adapters/vertex';
import { parseDraftText } from './draft';
import { AiError } from './errors';
import { SYNTH_AUDIO, fakeFetch, geminiText, json } from './test-helpers';
import type { ModelUsage } from './types';

const vertex = (
  fetch: ReturnType<typeof fakeFetch>['fetch'],
  onUsage?: (usage: ModelUsage) => void,
): VertexProvider =>
  new VertexProvider({
    projectId: 'cos-synthetic-test',
    location: 'asia-south1',
    model: 'gemini-3.5-flash-lite',
    getAccessToken: () => Promise.resolve('t'),
    fetch,
    onUsage,
    sleep: () => Promise.resolve(),
  });

describe('parseDraftText', () => {
  it('accepts fenced JSON and forces generic_salt to null (drug master fills it)', () => {
    const withSalt = structuredClone(MOCK_DRAFT);
    withSalt.medications = withSalt.medications.map((m) => ({
      ...m,
      generic_salt: 'Paracetamol 650 mg',
    }));
    const draft = parseDraftText('```json\n' + JSON.stringify(withSalt) + '\n```', 'test');
    expect(draft.medications[0]?.generic_salt).toBeNull();
  });

  it('keeps unspoken values null', () => {
    const d = structuredClone(MOCK_DRAFT);
    d.medications = d.medications.map((m) => ({
      ...m,
      dose: null,
      frequency: null,
      duration: null,
    }));
    const draft = parseDraftText(JSON.stringify(d), 'test');
    expect(draft.medications[0]).toMatchObject({ dose: null, frequency: null, duration: null });
  });

  it('turns unparseable medication frequency/route/duration strings into null instead of dropping the draft', () => {
    const d = structuredClone(MOCK_DRAFT);
    const bad = {
      ...d,
      medications: d.medications.map((m) => ({
        ...m,
        frequency: '2-3 times a day' as never,
        route: 'by mouth' as never,
        duration: 'few days' as never,
      })),
    };
    const draft = parseDraftText(JSON.stringify(bad), 'test');
    expect(draft.medications[0]).toMatchObject({ frequency: null, route: null, duration: null });
  });

  it('rejects extra keys and names only the path', () => {
    const bad = { ...MOCK_DRAFT, suggested_dose: 'x' };
    expect(() => parseDraftText(JSON.stringify(bad), 'test')).toThrow(/RxDraft validation/);
  });

  it('coerces malformed frequency, route, and duration to null instead of dropping the draft', () => {
    const d = structuredClone(MOCK_DRAFT);
    const bad = {
      ...d,
      medications: d.medications.map((m) => ({
        ...m,
        frequency: '2-3 times a day',
        route: 'mouth',
        duration: 'three days',
      })),
    };
    const draft = parseDraftText(JSON.stringify(bad), 'test');
    expect(draft.medications[0]).toMatchObject({
      frequency: null,
      route: null,
      duration: null,
    });
  });
});

describe('VertexProvider', () => {
  it('transcribes with inline base64 audio and a text/plain response', async () => {
    const f = fakeFetch(() => geminiText('DOCTOR: synthetic\n'));
    const t = await vertex(f.fetch).transcribe(SYNTH_AUDIO, 'audio/webm');
    expect(t.text).toBe('DOCTOR: synthetic');
    const body = JSON.parse(String(f.calls[0]?.init?.body)) as {
      contents: { parts: { inlineData?: { data: string } }[] }[];
      generationConfig: { responseMimeType: string; thinkingConfig?: { thinkingLevel: string } };
    };
    expect(body.generationConfig.responseMimeType).toBe('text/plain');
    expect(body.generationConfig.thinkingConfig).toBeUndefined();
    expect(body.contents[0]?.parts[0]?.inlineData?.data).toBe(
      btoa(String.fromCharCode(...SYNTH_AUDIO)),
    );
  });

  it('extract sends the system prompt and the RxDraft JSON schema', async () => {
    const f = fakeFetch(() => geminiText(JSON.stringify(MOCK_DRAFT)));
    const draft = await vertex(f.fetch).extract(
      { text: 'DOCTOR: synthetic' },
      { formulary: ['Dolo 650'] },
    );
    expect(draft).toEqual(MOCK_DRAFT);
    const body = JSON.parse(String(f.calls[0]?.init?.body)) as {
      systemInstruction: unknown;
      generationConfig: {
        responseJsonSchema: unknown;
        temperature?: number;
        thinkingConfig?: { thinkingLevel: string };
      };
      contents: { parts: { text: string }[] }[];
    };
    expect(body.systemInstruction).toBeDefined();
    expect(body.generationConfig.responseJsonSchema).toBeDefined();
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
    // Gemini 3.x ignores sampling settings and later models refuse them (T-067).
    expect(body.generationConfig.temperature).toBeUndefined();
    expect(body.contents[0]?.parts[0]?.text).toContain("Doctor's formulary: Dolo 650");
  });

  it('extractFromAudio asks for conversation first and strips it before returning RxDraft', async () => {
    const f = fakeFetch(() =>
      geminiText(JSON.stringify({ conversation: 'D: Dolo 650', ...MOCK_DRAFT })),
    );
    const draft = await vertex(f.fetch).extractFromAudio(SYNTH_AUDIO, 'audio/webm', {
      formulary: ['Dolo 650'],
    });
    expect('conversation' in draft).toBe(false);
    expect(draft).toEqual(MOCK_DRAFT);
    const body = JSON.parse(String(f.calls[0]?.init?.body)) as {
      generationConfig: {
        thinkingConfig?: { thinkingLevel: string };
        responseJsonSchema: {
          properties: Record<string, { items?: { properties: Record<string, unknown> } }>;
          required: string[];
        };
      };
    };
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
    const schema = body.generationConfig.responseJsonSchema;
    expect(Object.keys(schema.properties)[0]).toBe('conversation');
    expect(schema.required[0]).toBe('conversation');
    expect(Object.keys(schema.properties.medications?.items?.properties ?? {})[0]).toBe(
      'source_quote',
    );
  });

  it('retries once with SCRIBE_SYSTEM_PROMPT in the user part when promptFeedback blocks', async () => {
    const seen: ModelUsage[] = [];
    let call = 0;
    const f = fakeFetch(() => {
      call += 1;
      if (call === 1) {
        return json({
          promptFeedback: { blockReason: 'PROHIBITED_CONTENT' },
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 0 },
        });
      }
      return geminiText(JSON.stringify({ conversation: 'D: Dolo 650', ...MOCK_DRAFT }));
    });
    const draft = await vertex(f.fetch, (u) => seen.push(u)).extractFromAudio(
      SYNTH_AUDIO,
      'audio/webm',
      { formulary: ['Dolo 650'] },
    );
    expect(draft).toEqual(MOCK_DRAFT);
    expect(f.calls).toHaveLength(2);
    const first = JSON.parse(String(f.calls[0]?.init?.body)) as { systemInstruction?: unknown };
    const second = JSON.parse(String(f.calls[1]?.init?.body)) as {
      systemInstruction?: unknown;
      generationConfig: { thinkingConfig?: { thinkingLevel: string } };
      contents: { parts: ({ text?: string } | { inlineData?: unknown })[] }[];
    };
    expect(first.systemInstruction).toBeDefined();
    expect(second.systemInstruction).toBeUndefined();
    expect(second.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
    expect(second.contents[0]?.parts[0]).toHaveProperty('inlineData');
    expect(second.contents[0]?.parts[1]).toHaveProperty('text');
    expect((second.contents[0]?.parts[1] as { text: string }).text).toContain(
      'clinical transcription extractor',
    );
    expect(seen[0]).toEqual({ inputTokens: 100, outputTokens: 0 });
  });

  it('throws unexpected response shape if promptFeedback retry is also blocked', async () => {
    const f = fakeFetch(() => json({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }));
    await expect(vertex(f.fetch).extractFromAudio(SYNTH_AUDIO, 'audio/webm')).rejects.toThrow(
      /unexpected response shape/,
    );
    expect(f.calls).toHaveLength(2);
  });

  it('extract(transcript) still rejects an unexpected conversation key', () => {
    expect(() =>
      parseDraftText(JSON.stringify({ conversation: 'D: Dolo 650', ...MOCK_DRAFT }), 'test'),
    ).toThrow(/RxDraft validation/);
  });

  it('reports billed tokens, thinking included, even when the answer is unusable', async () => {
    const seen: ModelUsage[] = [];
    const f = fakeFetch(() =>
      json({
        candidates: [],
        usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 40, thoughtsTokenCount: 60 },
      }),
    );
    const p = vertex(f.fetch, (u) => seen.push(u));
    await expect(p.extract({ text: 'DOCTOR: synthetic' })).rejects.toThrow(AiError);
    expect(seen).toEqual([{ inputTokens: 900, outputTokens: 100 }]);
  });

  it('rejects empty audio, unsupported types and empty transcripts before any request', async () => {
    const f = fakeFetch(() => geminiText('{}'));
    const p = vertex(f.fetch);
    await expect(p.transcribe(new Uint8Array(), 'audio/webm')).rejects.toThrow(AiError);
    await expect(p.transcribe(SYNTH_AUDIO, 'video/mp4')).rejects.toThrow(/unsupported audio type/);
    await expect(p.extract({ text: '  ' })).rejects.toThrow(/transcript is empty/);
    expect(f.calls).toHaveLength(0);
  });

  it('maps HTTP errors and bad shapes to provider errors', async () => {
    await expect(
      vertex(fakeFetch(() => new Response('x', { status: 503 })).fetch).extract({ text: 'a' }),
    ).rejects.toThrow(/HTTP 503/);
    await expect(
      vertex(fakeFetch(() => new Response('{"x":1}')).fetch).extract({ text: 'a' }),
    ).rejects.toThrow(/unexpected response shape/);
  });
});

describe('a busy or careless model (T-122)', () => {
  const draft = () => geminiText(JSON.stringify(MOCK_DRAFT));
  const inTurn = (...answers: (() => Response)[]) => {
    let n = 0;
    return fakeFetch(() => {
      const answer = answers[Math.min(n++, answers.length - 1)];
      if (!answer) throw new Error('no answer planned');
      return answer();
    });
  };
  const status = (s: number) => () => new Response('x', { status: s });

  it.each([429, 500, 503])('asks again after HTTP %i', async (s) => {
    const f = inTurn(status(s), status(s), draft);
    await expect(vertex(f.fetch).extract({ text: 'a' })).resolves.toEqual(MOCK_DRAFT);
    expect(f.calls).toHaveLength(3);
  });

  it('asks again when the connection drops, and gives up after three tries', async () => {
    const down = fakeFetch(() => Promise.reject(new TypeError('fetch failed')));
    await expect(vertex(down.fetch).extract({ text: 'a' })).rejects.toThrow(/connection failed/);
    expect(down.calls).toHaveLength(3);
  });

  it.each([400, 403, 404])('does not repeat a question refused with HTTP %i', async (s) => {
    const f = inTurn(status(s));
    await expect(vertex(f.fetch).extract({ text: 'a' })).rejects.toThrow(`HTTP ${s}`);
    expect(f.calls).toHaveLength(1);
  });

  it('asks once more for a draft that does not fit, then fails', async () => {
    const mended = inTurn(() => geminiText('{"medications":'), draft);
    await expect(vertex(mended.fetch).extract({ text: 'a' })).resolves.toEqual(MOCK_DRAFT);
    const broken = inTurn(() => geminiText('sorry'));
    await expect(vertex(broken.fetch).extract({ text: 'a' })).rejects.toThrow(/not valid JSON/);
    expect(broken.calls).toHaveLength(2);
  });

  it('refuses a transcript that was cut short: medicines said later would be missing', async () => {
    const f = fakeFetch(() =>
      json({
        candidates: [
          { content: { parts: [{ text: 'DOCTOR: Dolo' }] }, finishReason: 'MAX_TOKENS' },
        ],
      }),
    );
    await expect(vertex(f.fetch).transcribe(SYNTH_AUDIO, 'audio/webm')).rejects.toThrow(
      /cut short/,
    );
  });
});

describe('MockProvider', () => {
  it('is deterministic and returns copies', async () => {
    const p = new MockProvider();
    const a = await p.extract({ text: 'x' });
    a.medications.length = 0;
    expect((await p.extract({ text: 'x' })).medications).toHaveLength(1);
  });
});
