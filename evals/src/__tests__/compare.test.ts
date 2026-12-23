import type { FetchLike } from '@clinic-os/station/ai';
import { parseEvalReport } from '@clinic-os/scribe';
import { describe, expect, it } from 'vitest';
import { livePipelineAdapter, mockPipelineAdapter } from '../adapters/pipeline';
import {
  compareModels,
  formatComparison,
  parseModelList,
  retryingFetch,
  type CompareOptions,
} from '../compare';
import { loadCases, loadFormulary } from '../load';
import { geminiPrice, inrPerUsdFromEnv } from '../pricing';

const cases = loadCases().slice(0, 4);
const formulary = loadFormulary();
const LITE = 'gemini-3.5-flash-lite';
const FLASH = 'gemini-3.8-flash';

/** Answers like Google would, with the gold draft and fixed token counts. Never the network. */
function fakeGoogle(opts: { failModel?: string; usage?: boolean } = {}): {
  fetch: FetchLike;
  urls: string[];
} {
  const urls: string[] = [];
  const fetch: FetchLike = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    urls.push(url);
    if (opts.failModel && url.includes(`/${opts.failModel}:`)) {
      return Promise.resolve(new Response('{"leak":"SYNTHETIC-MARKER"}', { status: 404 }));
    }
    const sent = JSON.parse(String(init?.body)) as { contents: { parts: { text: string }[] }[] };
    const prompt = sent.contents[0]?.parts[0]?.text ?? '';
    const gold = cases.find((c) => c.transcript.every((t) => prompt.includes(t.text)));
    return Promise.resolve(
      Response.json({
        candidates: [{ content: { parts: [{ text: JSON.stringify(gold?.expected) }] } }],
        ...(opts.usage === false
          ? {}
          : {
              usageMetadata: {
                promptTokenCount: 1000,
                candidatesTokenCount: 100,
                thoughtsTokenCount: 100,
              },
            }),
      }),
    );
  };
  return { fetch, urls };
}

const live = (fetch: FetchLike, over: Partial<CompareOptions> = {}): CompareOptions => ({
  models: [LITE, FLASH],
  cases,
  formulary,
  adapterFor: (model, onUsage) =>
    livePipelineAdapter(
      'gemini_dev',
      formulary.brands,
      {
        AI_MODE: 'dev_synthetic',
        GEMINI_DEV_SYNTHETIC_API_KEY: 'synthetic-test-key',
        VERTEX_MODEL_ID: model,
      },
      { fetch, onUsage },
    ),
  priceOf: geminiPrice,
  inrPerUsd: 100,
  maxInr: 300,
  ...over,
});

describe('evals --models (T-067)', () => {
  it('runs the same cases on each model id and prints one table with tokens and rupees', async () => {
    const g = fakeGoogle();
    const { results, spentInr, stoppedAt } = await compareModels(live(g.fetch));
    expect(stoppedAt).toBeNull();
    for (const model of [LITE, FLASH]) {
      expect(g.urls.filter((u) => u.includes(`/${model}:generateContent`))).toHaveLength(4);
    }
    expect(results.map((r) => r.report.gate.pass)).toEqual([true, true]);
    // 1000 in and 200 out (thinking included) at the list price and Rs 100 a dollar.
    expect(results[0]).toMatchObject({ inputTokens: 1000, outputTokens: 200, errors: {} });
    expect(results[0]?.costInr).toBeCloseTo(0.08, 6);
    expect(results[1]?.costInr).toBeCloseTo(0.3, 6);
    expect(spentInr).toBeCloseTo(4 * 0.38, 6);

    const table = formatComparison(results).split('\n');
    expect(table).toHaveLength(4);
    for (const column of ['drug F1', 'hallucinated doses', 'null-correct', 'invalid', 'Rs/consult'])
      expect(table[0]).toContain(column);
    expect(table[2]).toMatch(/gemini-3\.5-flash-lite.*PASS.*100\.00%.*1000 .*200 .*0\.080/);
  });

  it('keeps going when one model fails, says why, and leaks no response text', async () => {
    const { results } = await compareModels(live(fakeGoogle({ failModel: LITE }).fetch));
    expect(results[0]?.report.gate.pass).toBe(false);
    expect(results[0]?.report.summary.schemaInvalidCases).toBe(4);
    expect(Object.keys(results[0]?.errors ?? {}).join()).toContain('HTTP 404');
    expect(results[1]?.report.gate.pass).toBe(true);
    expect(JSON.stringify(results)).not.toContain('SYNTHETIC-MARKER');
  });

  it('stops at the cost limit and drops the half-finished model', async () => {
    const g = fakeGoogle();
    // Lite costs Rs 0.32 for the four cases, so the limit falls inside the second model.
    const out = await compareModels(live(g.fetch, { maxInr: 0.5 }));
    expect(out.results.map((r) => r.model)).toEqual([LITE]);
    expect(out.stoppedAt).toBe(FLASH);
    expect(g.urls).toHaveLength(5);
  });

  it('refuses a model without a price before any call', async () => {
    const g = fakeGoogle();
    await expect(
      compareModels(live(g.fetch, { models: [LITE, 'gemini-unknown'] })),
    ).rejects.toThrow(/no price for model "gemini-unknown"/);
    expect(g.urls).toHaveLength(0);
  });

  it('never scores an answer whose cost it cannot count', async () => {
    const { results } = await compareModels(live(fakeGoogle({ usage: false }).fetch));
    expect(results[0]?.report.gate.pass).toBe(false);
    expect(results[0]?.errors).toEqual({ 'no token counts in the answer': 4 });
  });

  it('AI Studio stays refused outside dev_synthetic', async () => {
    await expect(
      compareModels(
        live(fakeGoogle().fetch, {
          adapterFor: (model) =>
            livePipelineAdapter('gemini_dev', formulary.brands, {
              AI_MODE: 'vertex_mumbai',
              VERTEX_MODEL_ID: model,
            }),
        }),
      ),
    ).rejects.toThrow(/not allowed when AI_MODE=vertex_mumbai/);
  });

  it('the mock shows n/a for tokens and rupees, and its JSON is not a gate report', async () => {
    const out = await compareModels(
      live(fakeGoogle().fetch, { adapterFor: () => mockPipelineAdapter(cases, formulary.brands) }),
    );
    expect(out.results[0]).toMatchObject({ inputTokens: null, costInr: null });
    expect(formatComparison(out.results)).toContain('n/a');
    await expect(parseEvalReport(JSON.stringify({ comparison: out.results }))).rejects.toThrow(
      /does not match/,
    );
  });

  it('parses the model list and the rupee rate', () => {
    expect(parseModelList(` ${LITE}, ${FLASH},${LITE},`)).toEqual([LITE, FLASH]);
    expect(() => parseModelList(' , ')).toThrow(/at least one/);
    expect(inrPerUsdFromEnv({ BAKEOFF_INR_PER_USD: '95.5' })).toBe(95.5);
    expect(() => inrPerUsdFromEnv({ BAKEOFF_INR_PER_USD: 'x' })).toThrow(/above 0/);
  });
});

describe('retryingFetch', () => {
  it('waits as told on 429, then backs off, and gives up after five retries', async () => {
    const waits: number[] = [];
    const sleep = (ms: number): Promise<void> => {
      waits.push(ms);
      return Promise.resolve();
    };
    const answers = [
      new Response(null, { status: 429, headers: { 'retry-after': '7' } }),
      new Response(null, { status: 503 }),
      new Response('ok'),
    ];
    const ok = await retryingFetch(
      () => Promise.resolve(answers.shift() ?? Response.error()),
      sleep,
    )('https://example.test');
    expect(ok.status).toBe(200);
    expect(waits).toEqual([7000, 4000]);

    let calls = 0;
    const busy = await retryingFetch(() => {
      calls += 1;
      return Promise.resolve(new Response(null, { status: 429 }));
    }, sleep)('https://example.test');
    expect(busy.status).toBe(429);
    expect(calls).toBe(6);
  });
});
