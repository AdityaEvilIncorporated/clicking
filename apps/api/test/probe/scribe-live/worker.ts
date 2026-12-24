import { createDb } from '@clinic-os/db/client';
import { runScheduled } from '../../../src/cron';
import type { Env } from '../../../src/env';
import { createApp } from '../../../src/index';

/*
 * Test-only Worker (never deployed): the real API on the local databases, for the browser test
 * apps/web/e2e/scribe-live.spec.ts (T-122). Only Google is a stand-in, answering at the same web
 * address in Google's own format, so the provider, the egress guard and the retries are the real
 * ones. With SCRIBE_LIVE_GOOGLE=1 the calls go to Google itself: made-up audio only.
 */
interface TestEnv extends Env {
  CONTROL_OWNER_URL: string;
  PATIENT_OWNER_URL: string;
  SCRIBE_LIVE_GOOGLE?: string;
  /** Local address of the test's own forwarder to Google, which times each question. */
  SCRIBE_LIVE_RELAY?: string;
}

/** What the stand-in does with the next questions. */
type Mode = 'ok' | 'busy' | 'broken' | 'slow';
let mode: Mode = 'ok';
let audio: string | null = null;
let questions = 0;

/** Made up. The dose is never said, on purpose. */
const TRANSCRIPT = [
  'DOCTOR: Namaste, kya takleef hai?',
  'PATIENT: Teen din se bukhar hai. Kal Crocin li thi.',
  'DOCTOR: Viral fever lag raha hai. Dolo 650 din mein teen baar, paanch din.',
  'DOCTOR: Paani zyada piyo.',
].join('\n');

/** The model breaks the rules here: it makes up a dose. The pipeline has to take it out. */
const DRAFT = {
  chief_complaints: [
    { text: 'Fever for 3 days', source_quote: 'Teen din se bukhar hai', confidence: 0.9 },
  ],
  diagnosis: [
    {
      text: 'Viral fever',
      certainty: 'provisional',
      source_quote: 'Viral fever lag raha hai',
      confidence: 0.9,
    },
  ],
  investigations: [],
  advice: [{ text: 'Drink plenty of water', source_quote: 'Paani zyada piyo' }],
  prior_meds_mentioned_not_prescribed: [{ name: 'Crocin', source_quote: 'Kal Crocin li thi' }],
  follow_up: null,
  audio_quality: 'ok',
  medications: [
    {
      brand: 'Dolo 650',
      generic_salt: null,
      dose: '1 tablet',
      frequency: 'TDS',
      duration: { value: 5, unit: 'days' },
      route: null,
      instructions: null,
      source_quote: 'Dolo 650 din mein teen baar, paanch din',
      confidence: 0.9,
    },
  ],
};

async function standIn(_input: string | URL | Request, init?: RequestInit): Promise<Response> {
  questions += 1;
  if (mode === 'busy') return new Response('{}', { status: 503 });
  if (mode === 'slow') await new Promise((r) => setTimeout(r, 6_000));
  const body = JSON.parse(String(init?.body)) as {
    contents: { parts: { inlineData?: { data: string } }[] }[];
    generationConfig: { responseMimeType: string };
  };
  const sound = body.contents[0]?.parts.find((p) => p.inlineData)?.inlineData?.data;
  if (sound) audio = sound;
  const wantsDraft = body.generationConfig.responseMimeType === 'application/json';
  const text = !wantsDraft ? TRANSCRIPT : mode === 'broken' ? '{"oops":' : JSON.stringify(DRAFT);
  return Response.json({
    candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }],
  });
}

const withStandIn = createApp({ integrationFetch: standIn });
let relay = '';
const withGoogle = createApp({
  integrationFetch: (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    return fetch(relay + pathname, init);
  },
});

async function rows(url: string, query: string): Promise<Record<string, unknown>[]> {
  const handle = createDb(url, { max: 1 });
  try {
    return [...(await handle.sql.unsafe(query))];
  } finally {
    await handle.sql.end();
  }
}

async function testRoute(path: string, request: Request, env: TestEnv): Promise<Response> {
  if (path === '/mode') {
    mode = (await request.text()) as Mode;
    audio = null;
    questions = 0;
    return Response.json({ ok: true });
  }
  if (path === '/heard') return Response.json({ audio, questions });
  if (path === '/cron') {
    // The every-minute clean-up job, as if this many milliseconds had passed.
    const ahead = Number(await request.text());
    return Response.json(await runScheduled(env, undefined, { now: () => Date.now() + ahead }));
  }
  if (path === '/sql') {
    const { on, query } = (await request.json()) as { on: 'control' | 'patient'; query: string };
    return Response.json(
      await rows(on === 'control' ? env.CONTROL_OWNER_URL : env.PATIENT_OWNER_URL, query),
    );
  }
  return new Response('not found', { status: 404 });
}

export default {
  fetch(request: Request, env: TestEnv, ctx: ExecutionContext): Response | Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/__test')) return testRoute(pathname.slice(7), request, env);
    relay = env.SCRIBE_LIVE_RELAY ?? '';
    return (env.SCRIBE_LIVE_GOOGLE === '1' ? withGoogle : withStandIn).fetch(request, env, ctx);
  },
};
