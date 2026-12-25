import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DATABASE_BINDINGS,
  DatabaseBindingError,
  startProblem,
  withDatabaseBindings,
  withHyperdrive,
  type Env,
} from './env';

const plain: Env = {
  APP_ENV: 'preview',
  CONTROL_DATABASE_URL: 'postgres://plain/control',
  DEFAULT_PATIENT_DATABASE_URL: 'postgres://plain/patient',
  AUTH_DATABASE_URL: 'postgres://plain/auth',
  STORAGE_SWEEPER_DATABASE_URL: 'postgres://plain/sweeper',
};
const hd = (name: string) => ({ connectionString: `postgres://hd-secret/${name}` });
const bound: Env = {
  ...plain,
  HD_CONTROL: hd('control'),
  HD_PATIENT: hd('patient'),
  HD_AUTH: hd('auth'),
  HD_SWEEPER: hd('sweeper'),
};
const mapped = {
  APP_ENV: 'preview',
  CONTROL_DATABASE_URL: 'postgres://hd-secret/control',
  DEFAULT_PATIENT_DATABASE_URL: 'postgres://hd-secret/patient',
  AUTH_DATABASE_URL: 'postgres://hd-secret/auth',
  STORAGE_SWEEPER_DATABASE_URL: 'postgres://hd-secret/sweeper',
};
const names = Object.keys(DATABASE_BINDINGS) as (keyof typeof DATABASE_BINDINGS)[];

/** A Worker that only remembers the env it was given. */
function recorder() {
  const seen: { fetch: Env[]; scheduled: Env[] } = { fetch: [], scheduled: [] };
  const worker = withDatabaseBindings<undefined>({
    fetch: (_request, env) => {
      seen.fetch.push(env);
      return new Response('ok');
    },
    scheduled: (_controller, env) => {
      seen.scheduled.push(env);
    },
  });
  return { seen, worker };
}
const request = () => new Request('http://api.test/health');

afterEach(() => vi.restoreAllMocks());

describe('Hyperdrive bindings (T-063)', () => {
  it('leaves the plain addresses alone when nothing is bound', () => {
    expect(withHyperdrive(plain)).toBe(plain);
    expect(withHyperdrive({})).toEqual({});
  });

  it('replaces all four addresses when all four are bound', () => {
    expect(withHyperdrive(bound)).toMatchObject(mapped);
  });

  it.each(names)('refuses to start when only %s is missing or empty, and names it', (name) => {
    const others = Object.fromEntries(Object.entries(bound).filter(([k]) => k !== name)) as Env;
    for (const env of [others, { ...bound, [name]: { connectionString: '' } }]) {
      expect(() => withHyperdrive(env)).toThrow(new DatabaseBindingError(name));
    }
  });

  it.each(names)('refuses to start when only %s is bound', (name) => {
    expect(() => withHyperdrive({ ...plain, [name]: hd('x') })).toThrow(DatabaseBindingError);
  });

  it('has exactly four bindings, none for the migration owner', () => {
    expect(names).toEqual(['HD_CONTROL', 'HD_PATIENT', 'HD_AUTH', 'HD_SWEEPER']);
    expect(JSON.stringify(DATABASE_BINDINGS)).not.toMatch(/owner/i);
  });

  it('gives requests and scheduled jobs the same addresses', async () => {
    const { seen, worker } = recorder();
    await worker.fetch(request(), bound, undefined);
    worker.scheduled({}, bound, undefined);
    expect(seen.fetch[0]).toMatchObject(mapped);
    expect(seen.scheduled[0]).toMatchObject(mapped);
    await worker.fetch(request(), plain, undefined);
    worker.scheduled({}, plain, undefined);
    expect(seen.fetch[1]).toBe(plain);
    expect(seen.scheduled[1]).toBe(plain);
  });

  it('answers every request with an error and fails the scheduled job when one is missing', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { seen, worker } = recorder();
    const broken: Env = { ...bound, HD_AUTH: { connectionString: '' } };
    const res = await worker.fetch(request(), broken, undefined);
    const body = await res.text();
    expect(res.status).toBe(500);
    expect(body).toContain('HD_AUTH');
    let message = '';
    try {
      worker.scheduled({}, broken, undefined);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('HD_AUTH');
    expect(seen).toEqual({ fetch: [], scheduled: [] });
    // Neither the reply, the error nor the log holds an address.
    expect(`${body}${message}${JSON.stringify(log.mock.calls)}`).not.toMatch(/postgres:|secret/);
  });
});

describe('start on our own server (T-139)', () => {
  const live: Env = {
    APP_ENV: 'production',
    AI_MODE: 'vertex_mumbai',
    BETTER_AUTH_URL: 'https://app.soma.anatomlabs.in',
    WEB_ORIGIN: 'https://app.soma.anatomlabs.in,https://admin.soma.anatomlabs.in',
    PUBLIC_ORIGIN: 'https://soma.anatomlabs.in',
  };
  it('accepts the live settings, and any settings of a test server', () => {
    expect(startProblem(live)).toBeNull();
    expect(startProblem({ APP_ENV: 'preview', AI_MODE: 'mock' })).toBeNull();
  });
  it.each<[string, Env]>([
    ['AUTH_OTP_PROVIDER', { AUTH_OTP_PROVIDER: 'test' }],
    ['AI_MODE', { AI_MODE: 'mock' }],
    ['AI_MODE', { AI_MODE: 'dev_synthetic' }],
    ['AI_MODE', { AI_MODE: '' }],
    ['GEMINI_DEV_SYNTHETIC_API_KEY', { GEMINI_DEV_SYNTHETIC_API_KEY: 'made-up-key' }],
    ['APP_ENV', { APP_ENV: '' }],
    ['APP_ENV', { APP_ENV: 'prod' }],
    ['WEB_ORIGIN', { WEB_ORIGIN: 'https://app.soma.anatomlabs.in' }],
    ['WEB_ORIGIN', { WEB_ORIGIN: 'https://dev.x-web.pages.dev,https://dev.x-admin.pages.dev' }],
    ['PUBLIC_ORIGIN', { PUBLIC_ORIGIN: 'http://soma.anatomlabs.in' }],
    ['PUBLIC_ORIGIN', { PUBLIC_ORIGIN: 'https://soma.anatomlabs.in/' }],
    ['PUBLIC_ORIGIN', { PUBLIC_ORIGIN: 'https://127.0.0.1' }],
    ['BETTER_AUTH_URL', { BETTER_AUTH_URL: 'https://admin.soma.anatomlabs.in' }],
  ])('refuses production with a wrong %s, and never repeats a value', (name, change) => {
    const problem = startProblem({ ...live, ...change });
    expect(problem).toContain(name);
    expect(problem).not.toMatch(/made-up-key|https?:/);
  });
});
