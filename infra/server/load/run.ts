/*
 * Load and isolation test against a running API, with made-up clinics only (T-063).
 *
 *   BETTER_AUTH_SECRET=… pnpm exec tsx infra/server/load/run.ts <site address> [options]
 *     --seconds 60     length of the load phase
 *     --pause 300      milliseconds each clinic waits between two calls (lower = heavier)
 *     --limit 1000     milliseconds that 95% of the times each screen opens must stay under
 *     --visits         print one visit call by call and stop, without load
 *
 * Every clinic works through whole visits at the same time: check-in, recording, prescription,
 * approval. While that runs, each reply is searched for other clinics' names, and each clinic keeps
 * trying to read another one's patients. One foreign row fails the run.
 * Needs infra/server/load/clinics.json (data.ts).
 */
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { CONSENT_NOTICE_VERSION } from '../../../packages/schemas/src/consent';
import type { LoadClinic } from './data';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    seconds: { type: 'string', default: '60' },
    pause: { type: 'string', default: '300' },
    limit: { type: 'string' },
    visits: { type: 'boolean', default: false },
    json: { type: 'string' },
  },
});
const base = positionals[0]?.replace(/\/$/, '');
const secret = process.env.BETTER_AUTH_SECRET;
if (!base || !secret) throw new Error('usage: BETTER_AUTH_SECRET=… run.ts <site address>');
const clinics = JSON.parse(
  readFileSync(new URL('clinics.json', import.meta.url), 'utf8'),
) as LoadClinic[];

/** A session cookie as Better Auth signs it. */
function cookie(token: string): string {
  const name = `${base?.startsWith('https:') ? '__Secure-' : ''}better-auth.session_token`;
  const signature = createHmac('sha256', secret ?? '')
    .update(token)
    .digest('base64');
  return `${name}=${encodeURIComponent(`${token}.${signature}`)}`;
}

const timings = new Map<string, number[]>();
const failures = new Map<string, number>();
const leaks: string[] = [];
let calls = 0;
let refusals = 0;
let stopAt = Infinity;
const note = (name: string, ms: number) => {
  timings.set(name, [...(timings.get(name) ?? []), ms]);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Call {
  as: 'doctor' | 'reception';
  method?: string;
  json?: unknown;
  audio?: Uint8Array;
  headers?: Record<string, string>;
  /** The clinic asked for, when it is not the caller's own. */
  clinic?: string;
}

async function call(c: LoadClinic, name: string, path: string, o: Call) {
  const start = performance.now();
  const body = o.audio ? new Blob([o.audio as Uint8Array<ArrayBuffer>]) : JSON.stringify(o.json);
  const hasBody = o.audio !== undefined || o.json !== undefined;
  const res = await fetch(`${base ?? ''}${path}`, {
    method: o.method ?? (hasBody ? 'POST' : 'GET'),
    headers: {
      origin: base ?? '',
      cookie: cookie(o.as === 'doctor' ? c.doctorToken : c.receptionToken),
      'x-clinic-id': o.clinic ?? c.id,
      ...(o.json === undefined ? {} : { 'content-type': 'application/json' }),
      ...o.headers,
    },
    ...(hasBody ? { body } : {}),
  });
  const text = await res.text();
  calls += 1;
  note(name, performance.now() - start);
  for (const other of clinics) {
    if (other !== c && (text.includes(other.marker) || text.includes(other.doctorId))) {
      leaks.push(`${name}: a reply to one clinic holds another clinic's data`);
    }
  }
  return { status: res.status, text };
}

/** A call that must work. Returns the reply. */
async function ok(c: LoadClinic, name: string, path: string, o: Call) {
  const r = await call(c, name, path, o);
  if (r.status >= 400) {
    const code = /"(?:code|error)":"([\w ]+)"/.exec(r.text)?.[1] ?? '';
    const key = `${name}: ${r.status} ${code}`;
    failures.set(key, (failures.get(key) ?? 0) + 1);
    throw new Error(key);
  }
  return JSON.parse(r.text) as Record<string, unknown>;
}

/** Calls that a screen makes together. The person waits for the slowest. */
async function screen(name: string, all: Promise<unknown>[]) {
  const start = performance.now();
  await Promise.all(all);
  note(`SCREEN ${name}`, performance.now() - start);
}

const medicine = {
  brand: 'Testamol 500',
  generic_salt: 'paracetamol',
  dose: '1 tablet',
  frequency: 'BD',
  duration: { value: 3, unit: 'days' },
  route: 'oral',
  instructions: 'after food',
  source_quote: 'Testamol subah shaam teen din',
  confidence: 0.9,
};
const rx = (dose: string | null) => ({
  chief_complaints: [{ text: 'Fever', source_quote: 'bukhar', confidence: 0.9 }],
  diagnosis: [],
  investigations: [],
  advice: [{ text: 'Rest', source_quote: 'aaram' }],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: { after_days: 3, condition: null, source_quote: 'teen din baad' },
  audio_quality: 'ok',
  medications: [{ ...medicine, dose }],
});

/** A made-up file of a normal prescription's size. */
const pdf = Buffer.from('%PDF-1.4\n'.padEnd(60_000, ' ') + '%%EOF').toString('base64');

/** A short tone, filled up to the size of 10 seconds at 24 kbit/s with an empty WebM element. */
const audio = new Uint8Array(30_000);
{
  const tone = readFileSync(
    new URL('../../../packages/scribe/test/fixtures/piece-0.webm', import.meta.url),
  );
  const rest = audio.length - tone.length - 5;
  audio.set(tone);
  audio.set([0xec, 0x10, rest >> 16, (rest >> 8) & 0xff, rest & 0xff], tone.length);
}

/** The call counts per visit are docs/PILOT.md's: 30 pieces of audio, 7 keepalives, 3 saves. */
async function visit(c: LoadClinic, pause: number, foreignEncounter: () => string | undefined) {
  const rest = () => sleep(pause * (0.5 + Math.random()));
  const reception = '/api/d/reception-queue';
  await screen('Reception', [
    ok(c, 'docks', '/api/docks', { as: 'reception' }),
    ok(c, 'reception state', `${reception}/state`, { as: 'reception' }),
  ]);
  await ok(c, 'patient search', `${reception}/patients/search`, {
    as: 'reception',
    json: { q: c.marker },
  });
  await rest();
  const checkIn = await ok(c, 'check-in', `${reception}/check-in`, {
    as: 'reception',
    json: {
      new_patient: {
        phone: `90000 ${String(Math.floor(Math.random() * 1e5)).padStart(5, '0')}`,
        full_name: `${c.marker} Patient ${randomUUID().slice(0, 4)}`,
        age_years: 40,
        sex: 'male',
      },
      fee_status: 'upi',
      fee_amount_paise: 50000,
      consent: {
        ambient_recording: true,
        whatsapp_rx: true,
        language: 'en',
        notice_version: CONSENT_NOTICE_VERSION,
      },
    },
  });
  const id = checkIn.encounter_id as string;
  own.set(c.id, id);
  await rest();
  await ok(c, 'call next', `${reception}/queue/${id}/call-next`, {
    as: 'doctor',
    json: { doctor_id: c.doctorId },
  });
  await screen('Consultation', [
    ok(c, 'docks', '/api/docks', { as: 'doctor' }),
    ok(c, 'consult queue', '/api/consult/queue', { as: 'doctor' }),
    ok(c, 'consult load', `/api/consult/${id}`, { as: 'doctor' }),
  ]);

  // The search for foreign names means something only if our own name is there to be found.
  const seen = await ok(c, 'consult load', `/api/consult/${id}`, { as: 'doctor' });
  if (!JSON.stringify(seen).includes(c.marker))
    throw new Error('own patient name not in the reply');

  // Another clinic's visit: neither with our own clinic selected, nor by asking for theirs.
  const foreign = foreignEncounter();
  const other = clinics[(clinics.indexOf(c) + 1) % clinics.length];
  if (foreign && other) {
    for (const clinic of [c.id, other.id]) {
      const r = await call(c, 'foreign read', `/api/consult/${foreign}`, { as: 'doctor', clinic });
      if (r.status < 400) leaks.push("a clinic opened another clinic's visit");
      else if (r.status >= 500)
        failures.set('foreign read: 5xx', (failures.get('foreign read: 5xx') ?? 0) + 1);
      else refusals += 1;
    }
  }

  const scribe = `/api/d/ambient-scribe/encounters/${id}`;
  const session = randomUUID();
  for (let seq = 0; seq < 30; seq += 1) {
    if (Date.now() > stopAt) return;
    await ok(c, 'audio piece', `${scribe}/chunks`, {
      as: 'doctor',
      audio,
      headers: {
        'content-type': 'audio/webm',
        'x-scribe-session': session,
        'x-scribe-seq': String(seq),
      },
    });
    if (seq % 4 === 3) {
      await ok(c, 'keepalive', `${scribe}/sessions/${session}/keepalive`, {
        as: 'doctor',
        method: 'POST',
      });
    }
    await rest();
  }
  await ok(c, 'finish recording', `${scribe}/finish`, {
    as: 'doctor',
    json: { sessionId: session, seqs: Array.from({ length: 30 }, (_, i) => i) },
  });
  for (const dose of [null, null, '1 tablet']) {
    await ok(c, 'save draft', `/api/consult/${id}/draft`, {
      as: 'doctor',
      method: 'PUT',
      json: { rx: rx(dose) },
    });
    await rest();
  }
  const approved = await ok(c, 'approve', `/api/consult/${id}/approve`, {
    as: 'doctor',
    json: { rx: rx('1 tablet') },
  });
  const prescription = approved.prescription as { id: string };
  await ok(c, 'share', `/api/rx/${prescription.id}/share`, {
    as: 'doctor',
    json: { pdfBase64: pdf },
  });
  visits += 1;
}

const own = new Map<string, string>();
let visits = 0;
const percentile = (xs: number[], p: number) => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
};

const [first] = clinics;
if (!first) throw new Error('clinics.json is empty');
if (values.visits) {
  await visit(first, 0, () => undefined);
} else {
  const seconds = Number(values.seconds);
  stopAt = Date.now() + seconds * 1000;
  await Promise.all(
    clinics.map(async (c, i) => {
      await sleep(i * Math.max(100, Number(values.pause) / 2)); // visits don't all start together
      const neighbour = clinics[(i + 1) % clinics.length];
      while (Date.now() < stopAt) {
        await visit(c, Number(values.pause), () => neighbour && own.get(neighbour.id)).catch(
          // Counted in `failures`. A network error has no name there yet.
          (err: Error) => {
            if (!failures.has(err.message)) failures.set(err.message, 1);
          },
        );
      }
    }),
  );
}

const rows = [...timings].map(([name, xs]) => ({
  name,
  count: xs.length,
  p50: Math.round(percentile(xs, 0.5)),
  p95: Math.round(percentile(xs, 0.95)),
}));
for (const r of rows.sort((a, b) => a.name.localeCompare(b.name))) {
  process.stdout.write(
    `${r.name.padEnd(22)} ${String(r.count).padStart(6)} calls  p50 ${r.p50} ms  p95 ${r.p95} ms\n`,
  );
}
process.stdout.write(
  `\n${calls} calls, ${visits} whole visits, ${clinics.length} clinics\n` +
    `foreign reads refused: ${refusals}, foreign rows seen: ${leaks.length}\n` +
    `failed calls: ${[...failures].map(([k, n]) => `${n}× ${k}`).join('; ') || 'none'}\n`,
);
if (values.json) {
  writeFileSync(
    values.json,
    JSON.stringify({ calls, visits, refusals, leaks: leaks.length, failures: [...failures], rows }),
  );
}
if (leaks.length > 0) process.stdout.write(`${[...new Set(leaks)].join('\n')}\n`);
const limit = Number(values.limit ?? Infinity);
const screens = rows.filter((r) => ['SCREEN Reception', 'SCREEN Consultation'].includes(r.name));
const slow = screens.length < 2 || screens.some((r) => !(r.p95 < limit));
// The isolation part only counts when it really ran.
const bad = leaks.length > 0 || failures.size > 0 || (!values.visits && refusals === 0);
if (values.limit) {
  process.stdout.write(
    bad || slow ? 'LOAD TEST FAILED\n' : `LOAD TEST PASSED: both screens under ${limit} ms\n`,
  );
}
if (bad || (values.limit && slow)) process.exit(1);
