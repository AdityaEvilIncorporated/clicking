import { createHash, randomBytes, randomInt } from 'node:crypto';
import { createDb } from '@clinic-os/db/client';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { createClinicAuth, TestEmailOtpProvider, TestOtpInbox } from '@clinic-os/station/auth';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from './index';
import { createDbRateLimitStorage } from './web-protection';

/*
 * T-059: the limits, counted in the control database. Two apps stand for two servers. Every test
 * uses addresses and links of its own, because the counts outlive a test run.
 */
const s = openStack();
const appDb = createDb(CONTROL_APP_URL, { max: 12 });
const authDb = createDb(CONTROL_AUTH_URL, { max: 1 });
const inbox = new TestOtpInbox();
const ORIGIN = 'http://localhost:5173';
const secret = 'test-only-secret-not-used-anywhere-else-0123456789';
const databases = {
  controlUrl: CONTROL_APP_URL,
  defaultPatientUrl: PATIENT_APP_URL,
  encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
  authUrl: CONTROL_AUTH_URL,
};
const config: CreateAppOptions = {
  databases,
  authEnv: {
    BETTER_AUTH_SECRET: secret,
    BETTER_AUTH_URL: 'http://localhost:8787',
    WEB_ORIGIN: ORIGIN,
    APP_ENV: 'test',
    AUTH_OTP_PROVIDER: 'test',
  },
  testInbox: inbox,
  rateLimit: { enabled: true },
};
const servers = [createApp(config), createApp(config)] as const;

let w: World;
let slug = '';
beforeAll(async () => {
  w = await buildWorld(s);
  const [row] = await s.control<{ slug: string }[]>`
    SELECT slug FROM clinics WHERE id = ${w.a.clinicId}`;
  slug = row?.slug ?? '';
});
afterAll(async () => {
  await Promise.all([appDb.sql.end(), authDb.sql.end(), s.end()]);
});

/** Without a leading 0 in a group, which `visitorAddress` would leave out and `network` would not. */
const newGroup = () => randomInt(0x1000, 0x10000).toString(16);
const newAddress = () => `2001:db8:${newGroup()}:${newGroup()}::1`;
const newKey = () => randomBytes(12).toString('hex');

/** One call, sent to the two servers in turn. */
let turn = 0;
const call = (path: string, address: string, body?: unknown, headers = {}) => {
  turn += 1;
  return (servers[turn % 2] ?? servers[0]).request(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      origin: ORIGIN,
      'cf-connecting-ip': address,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
};
/** Sends n calls, ten at a time, and counts the answers by status. */
async function flood(n: number, send: (i: number) => Response | Promise<Response>) {
  const counts: Record<number, number> = {};
  for (let i = 0; i < n; i += 10) {
    const batch = Array.from({ length: Math.min(10, n - i) }, (_, j) => send(i + j));
    for (const res of await Promise.all(batch)) counts[res.status] = (counts[res.status] ?? 0) + 1;
  }
  return counts;
}
/** Uses up a limit at once, as if the calls had come. */
const fill = (key: unknown[], window: number, tries: number) => {
  const hash = createHash('sha256').update(JSON.stringify(key)).digest();
  return s.control`
    INSERT INTO app.rate_limits (key_hash, tries, resets_at)
    VALUES (${hash}, ${tries}, now() + make_interval(secs => ${window}))
    ON CONFLICT (key_hash) DO UPDATE SET tries = EXCLUDED.tries`;
};
const network = (address: string) => address.replace('::1', '::/64');

describe('counting in the database', () => {
  const store = createDbRateLimitStorage(appDb.db);

  it('counts simultaneous tries one by one and says how long to wait', async () => {
    const key = newKey();
    const rule = { window: 600, max: 7 };
    const results = await Promise.all(Array.from({ length: 30 }, () => store.consume(key, rule)));
    expect(results.filter((r) => r.allowed)).toHaveLength(7);
    const { allowed, retryAfter } = await store.consume(key, rule);
    expect(allowed).toBe(false);
    expect(retryAfter).toBeGreaterThan(590);
    expect(retryAfter).toBeLessThanOrEqual(600);
    expect((await store.consume(newKey(), rule)).allowed).toBe(true);
  });

  it('starts again when the window ends, and clears old rows', async () => {
    const [key, old] = [newKey(), newKey()];
    const hash = (k: string) => createHash('sha256').update(k).digest();
    await store.consume(old, { window: 600, max: 1 });
    await store.consume(key, { window: 600, max: 1 });
    expect((await store.consume(key, { window: 600, max: 1 })).allowed).toBe(false);
    await s.control`UPDATE app.rate_limits SET resets_at = 'epoch'
      WHERE key_hash IN (${hash(key)}, ${hash(old)})`;
    expect((await store.consume(key, { window: 600, max: 1 })).allowed).toBe(true);
    const left = await s.control`SELECT 1 FROM app.rate_limits WHERE key_hash = ${hash(old)}`;
    expect(left).toHaveLength(0);
  });

  it('keeps neither the address nor the link, and the app can’t touch the counts', async () => {
    const address = newAddress();
    await store.consume(`x|${address}`, { window: 600, max: 1 });
    const kept = await s.control`SELECT l::text FROM app.rate_limits l`;
    expect(JSON.stringify(kept)).not.toContain(address.slice(0, 18));
    for (const query of [
      sql`SELECT * FROM app.rate_limits`,
      sql`DELETE FROM app.rate_limits`,
      sql`UPDATE app.rate_limits SET tries = 0`,
    ]) {
      await expect(appDb.db.execute(query)).rejects.toMatchObject({ cause: { code: '42501' } });
    }
    await expect(
      authDb.db.execute(sql`SELECT app.take_rate_limit(sha256('x'), 60, 1)`),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
  });
});

describe('patient link and PIN', () => {
  const TEN = 600;

  it('one link is tried 40 times in 10 minutes, from any number of addresses and servers', async () => {
    const token = newKey();
    const counts = await flood(50, () =>
      call(`/api/public/rx/${token}/verify`, newAddress(), { pin: '0000' }),
    );
    expect(counts).toEqual({ 404: 40, 429: 10 });
    const res = await call(`/api/public/rx/${token}/meta`, newAddress());
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(500);
    const body = (await res.json()) as { error: string; lockedUntil: string };
    expect(body.error).toBe('Too many tries. Please try again in 10 minutes.');
    expect(Date.parse(body.lockedUntil)).toBeGreaterThan(Date.now());
  });

  it('one address opens 200 links in 10 minutes', async () => {
    const address = newAddress();
    await fill(['rx', TEN, 'address', network(address), ''], TEN, 198);
    expect(await flood(5, () => call(`/api/public/rx/${newKey()}/meta`, address))).toEqual({
      404: 2,
      429: 3,
    });
    expect((await call(`/api/public/rx/${newKey()}/meta`, newAddress())).status).toBe(404);
  });
});

describe('check-in, booking, TV and website texts', () => {
  it('a waiting room behind one address gets in, a flood does not', async () => {
    const address = newAddress();
    const paths = [`/api/public/checkin/${slug}/info`, `/api/public/book/${slug}/info`];
    const open = await flood(60, (i) => call(paths[i % 2] ?? '', address));
    expect(open[429]).toBeUndefined();
    await fill(['page', 600, 'address', network(address), ''], 600, 200);
    expect(await flood(4, (i) => call(paths[i % 2] ?? '', address))).toEqual({ 429: 4 });
    const submit = (from: string) => call(`/api/public/checkin/${slug}/submit`, from, {});
    const other = newAddress();
    const tries = await flood(20, () => submit(other));
    expect(tries[429]).toBe(5);
    const refused = await submit(other);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await submit(newAddress())).status).not.toBe(429);
  });

  it('booking: 120 an hour for one clinic, whatever the addresses', async () => {
    const other = `no-such-${newKey()}`;
    await fill(['book', 3600, 'target', '', other], 3600, 119);
    const send = () => call(`/api/public/book/${other}/submit`, newAddress(), {});
    expect((await send()).status).not.toBe(429);
    expect((await send()).status).toBe(429);
  });

  it('a TV and the website’s texts are read often, but not without end', async () => {
    for (const [name, path, max] of [
      ['tv', `/api/public/tv/tv-${newKey()}`, 1200],
      ['content', '/api/public/content', 600],
    ] as const) {
      const address = newAddress();
      await fill([name, 600, 'address', network(address), ''], 600, max - 1);
      expect((await call(path, address)).status, name).not.toBe(429);
      expect((await call(path, address)).status, name).toBe(429);
    }
  });

  it('the website’s texts still come when the database is down', async () => {
    const down = createApp({
      ...config,
      databases: { ...databases, controlUrl: 'postgres://x:x@127.0.0.1:1/x' },
    });
    const res = await down.request('/api/public/content');
    expect(res.status).toBe(200);
  });
});

describe('sign-in', () => {
  const send = (address: string, email: string) =>
    call('/api/auth/email-otp/send-verification-otp', address, { email, type: 'sign-in' });
  const enter = (address: string, email: string, otp: string) =>
    call('/api/auth/sign-in/email-otp', address, { email, otp });

  it('fifteen people start work behind one address, each with one wrong try', async () => {
    const address = newAddress();
    const people = Array.from({ length: 15 }, () => `staff-${newKey()}@example.test`);
    expect(await flood(15, (i) => send(address, people[i] ?? ''))).toEqual({ 200: 15 });
    const codes = people.map((email) => inbox.take('email', email)?.otp ?? '');
    const wrong = await flood(15, (i) =>
      enter(address, people[i] ?? '', codes[i] === '000000' ? '111111' : '000000'),
    );
    expect(wrong[429]).toBeUndefined();
    expect(await flood(15, (i) => enter(address, people[i] ?? '', codes[i] ?? ''))).toEqual({
      200: 15,
    });
  });

  it('one address sends 30 codes in 10 minutes, on both servers together', async () => {
    const address = newAddress();
    const counts = await flood(40, () => send(address, `x-${newKey()}@example.test`));
    expect(counts).toEqual({ 200: 30, 429: 10 });
    const res = await send(address, `x-${newKey()}@example.test`);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(500);
    // Another spelling of the path is the same path, or none.
    for (const path of [
      '/api/auth/x/../email-otp/',
      '/api/auth/./email-otp/',
      '/api/auth//email-otp/',
    ]) {
      const again = await call(`${path}send-verification-otp`, address, {
        email: `x-${newKey()}@example.test`,
        type: 'sign-in',
      });
      expect([404, 429], path).toContain(again.status);
    }
  });

  it('one email address gets 5 codes, whatever the addresses', async () => {
    const email = `x-${newKey()}@example.test`;
    const statuses: number[] = [];
    for (let i = 0; i < 8; i += 1) statuses.push((await send(newAddress(), email)).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429, 429, 429]);
  });

  it('only these of Better Auth’s routes answer without a session', async () => {
    const auth = createClinicAuth({
      authDb: authDb.db,
      secret,
      baseURL: 'http://localhost:8787',
      trustedOrigins: [ORIGIN],
      emailOtpProvider: new TestEmailOtpProvider(inbox),
    });
    const off = createApp({ ...config, rateLimit: { enabled: false } });
    const open: string[] = [];
    let count = 0;
    for (const endpoint of Object.values(auth.api) as unknown as {
      path?: string;
      options?: { method?: string | string[] };
    }[]) {
      if (!endpoint.path) continue;
      for (const method of [endpoint.options?.method ?? 'GET'].flat()) {
        count += 1;
        const res = await off.request(`/api/auth${endpoint.path.replace(/:\w+/g, 'x')}`, {
          method,
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          ...(method === 'GET' ? {} : { body: '{}' }),
        });
        if (![401, 404].includes(res.status)) {
          open.push(`${method} ${endpoint.path} ${String(res.status)}`);
        }
      }
    }
    expect(count).toBeGreaterThan(20);
    expect(open.sort()).toMatchInlineSnapshot(`
      [
        "GET /account-info 400",
        "GET /callback/:id 302",
        "GET /delete-user/callback 400",
        "GET /error 200",
        "GET /get-session 200",
        "GET /ok 200",
        "GET /reset-password/:token 400",
        "GET /verify-email 400",
        "POST /callback/:id 302",
        "POST /change-email 400",
        "POST /change-password 400",
        "POST /email-otp/send-verification-otp 400",
        "POST /get-access-token 400",
        "POST /get-session 405",
        "POST /link-social 400",
        "POST /refresh-token 400",
        "POST /request-password-reset 400",
        "POST /reset-password 400",
        "POST /revoke-session 400",
        "POST /send-verification-email 400",
        "POST /sign-in/email 400",
        "POST /sign-in/email-otp 400",
        "POST /sign-in/social 400",
        "POST /sign-out 200",
        "POST /sign-up/email 400",
        "POST /two-factor/verify-backup-code 400",
        "POST /two-factor/verify-totp 400",
        "POST /unlink-account 400",
        "POST /verify-password 400",
      ]
    `);
  });
});
