// Protection against ordinary abuse from the open internet (T-059): limits for what a stranger can
// call, the origin check, the largest body of each route, and the headers of every answer.
import { sql, type Db } from '@clinic-os/db/client';
import type { RateLimitRule, RateLimitStorage } from '@clinic-os/station/realtime';
import type { Context, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const KB = 1024;
const MB = 1024 * KB;

// ── Routes that work without signing in ─────────────────────────────────────────────────────

interface Limit {
  /** Counted per visitor address, per path value (such as one patient link), or per both. */
  per: 'address' | 'target' | 'address and target';
  max: number;
  window: number;
}

export interface OpenRoute {
  method: 'GET' | 'POST';
  path: string;
  /** What a stranger learns or can do. */
  gives: string;
  /** Routes with the same name share their counts. */
  name?: string;
  limits?: readonly Limit[];
  /** Why there is no limit here, or which one the route adds itself. */
  note?: string;
}

/** Everyone behind one mobile network or clinic Wi-Fi can share an address, so these are high. */
const RX_LIMITS: readonly Limit[] = [
  { per: 'address', max: 200, window: 10 * MINUTE },
  { per: 'target', max: 40, window: 10 * MINUTE },
];
const PAGE_LIMIT: readonly Limit[] = [{ per: 'address', max: 200, window: 10 * MINUTE }];
const CONTENT_LIMIT: readonly Limit[] = [{ per: 'address', max: 600, window: 10 * MINUTE }];
/** A screen asks about 8 times a minute, and up to 24 while its connection keeps failing. */
const TV_LIMIT: readonly Limit[] = [{ per: 'address', max: 1200, window: 10 * MINUTE }];

const FIXED = 'none: a fixed answer';
const SIGN_IN = 'see signInLimits';

/**
 * Every route that answers someone who isn't signed in. A route that is missing here fails
 * web-protection.test.ts: add it with what it gives away and a limit, or make it ask for a session.
 */
export const OPEN_ROUTES: readonly OpenRoute[] = [
  { method: 'GET', path: '/', gives: 'that the API runs', note: FIXED },
  { method: 'GET', path: '/health', gives: 'that the API runs', note: FIXED },
  {
    method: 'GET',
    path: '/api/public/content',
    gives: 'the published texts of the website',
    name: 'content',
    limits: CONTENT_LIMIT,
  },
  {
    method: 'GET',
    path: '/api/public/content/:key',
    gives: 'one published text or page',
    name: 'content',
    limits: CONTENT_LIMIT,
  },
  {
    method: 'GET',
    path: '/api/public/content/:key/image',
    gives: 'one published picture',
    name: 'content',
    limits: CONTENT_LIMIT,
  },
  {
    method: 'GET',
    path: '/api/public/medicine-list',
    gives: 'the release of the medicine list in use, for its credit line',
    name: 'content',
    limits: CONTENT_LIMIT,
  },
  {
    method: 'GET',
    path: '/api/auth/test-otp',
    gives: 'a sign-in code on a test system; 404 everywhere else',
    note: 'none: does not exist in production or preview',
  },
  {
    method: 'POST',
    path: '/api/auth/whatsapp-otp/send',
    gives: 'that WhatsApp sign-in is not built',
    note: FIXED,
  },
  {
    method: 'GET',
    path: '/api/auth/*',
    gives: 'whether the caller itself is signed in',
    note: SIGN_IN,
  },
  {
    method: 'POST',
    path: '/api/auth/*',
    gives:
      'a sign-in code by email, and a session for the right code; never whether an account exists',
    note: SIGN_IN,
  },
  {
    method: 'GET',
    path: '/api/public/rx/:token/meta',
    gives: 'with a patient link: the clinic’s name, the language, whether it is expired or locked',
    name: 'rx',
    limits: RX_LIMITS,
  },
  {
    method: 'POST',
    path: '/api/public/rx/:token/verify',
    gives: 'with a patient link and its PIN: the prescription',
    name: 'rx',
    limits: RX_LIMITS,
    note: '5 wrong PINs lock the link for 15 minutes (patient database)',
  },
  {
    method: 'GET',
    path: '/api/public/rx/:token/pdf',
    gives: 'with a patient link and its PIN: the PDF',
    name: 'rx',
    limits: RX_LIMITS,
    note: '5 wrong PINs lock the link for 15 minutes (patient database)',
  },
  {
    method: 'GET',
    path: '/api/public/checkin/:slug/info',
    gives: 'the clinic’s name, town and list of symptoms',
    name: 'page',
    limits: PAGE_LIMIT,
  },
  {
    method: 'POST',
    path: '/api/public/checkin/:slug/submit',
    gives: 'a check-in number and how many wait; adds a request that reception must confirm',
    name: 'checkin',
    limits: [{ per: 'address and target', max: 100, window: HOUR }],
    note: 'also 15 a minute per address and clinic, and 60 a minute per clinic (the route itself)',
  },
  {
    method: 'GET',
    path: '/api/public/book/:slug/info',
    gives: 'the clinic’s name and town, its doctors and their free times',
    name: 'page',
    limits: PAGE_LIMIT,
  },
  {
    method: 'POST',
    path: '/api/public/book/:slug/submit',
    gives: 'books a free time',
    name: 'book',
    limits: [
      { per: 'address and target', max: 20, window: HOUR },
      { per: 'target', max: 120, window: HOUR },
    ],
    note: 'also 15 a minute per address and clinic (the route itself)',
  },
  {
    method: 'POST',
    path: '/api/public/contact',
    gives: 'submits a contact or demo enquiry to the Soma admin inbox',
    name: 'contact',
    limits: [{ per: 'address', max: 10, window: HOUR }],
  },
  {
    method: 'GET',
    path: '/api/public/tv/:deviceCode',
    gives:
      'with a screen’s code: the clinic’s name and the queue numbers; first names if the clinic turned them on',
    name: 'tv',
    limits: TV_LIMIT,
  },
  {
    method: 'GET',
    path: '/api/public/tv/:deviceCode/stream',
    gives: 'the same, live',
    name: 'tv',
    limits: TV_LIMIT,
  },
  {
    method: 'GET',
    path: '/api/public/whatsapp/webhook',
    gives: 'nothing without Meta’s secret',
    name: 'whatsapp',
    limits: [{ per: 'address', max: 3000, window: 10 * MINUTE }],
  },
  {
    method: 'POST',
    path: '/api/public/whatsapp/webhook',
    gives: 'nothing without Meta’s signature',
    name: 'whatsapp',
    limits: [{ per: 'address', max: 3000, window: 10 * MINUTE }],
  },
  {
    method: 'POST',
    path: '/api/public/autopay/webhook',
    gives: 'nothing without the payment company’s signature',
    name: 'autopay',
    limits: [{ per: 'address', max: 600, window: 10 * MINUTE }],
  },
  {
    method: 'GET',
    path: '/api/public/autopay/return',
    gives: 'sends the browser to the clinic site',
    note: FIXED,
  },
  {
    method: 'POST',
    path: '/api/public/autopay/return',
    gives: 'sends the browser to the clinic site',
    note: FIXED,
  },
  {
    method: 'GET',
    path: '/api/owner/autopay/checkout',
    gives: 'an empty page that opens the payment company’s own; useless without its session',
    note: FIXED,
  },
];

// ── The visitor's address ───────────────────────────────────────────────────────────────────

/**
 * The visitor's address, from the one header that our own site or Cloudflare sets. On our server
 * node-http.ts throws away what the caller wrote there. IPv6 counts per /64, which is one home.
 */
export function visitorAddress(c: Context): string {
  const raw = c.req.header('cf-connecting-ip')?.trim().toLowerCase() ?? '';
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(raw)?.[1];
  if (v4) return v4;
  if (!/^[0-9a-f:]{2,39}$/.test(raw) || !raw.includes(':')) return 'unknown';
  const [head = '', tail] = raw.split('::');
  const groups = head.split(':').filter(Boolean);
  const after = tail?.split(':').filter(Boolean) ?? [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - groups.length - after.length);
  const all = [...groups, ...Array<string>(zeros).fill('0'), ...after];
  return `${all
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}

/** Headers that anyone can write. Better Auth would read the first when ours is missing. */
const FORGEABLE = ['x-forwarded-for', 'x-real-ip', 'true-client-ip', 'forwarded'];

export function dropForgedAddresses(): MiddlewareHandler {
  return async (c, next) => {
    if (FORGEABLE.some((name) => c.req.raw.headers.has(name))) {
      const headers = new Headers(c.req.raw.headers);
      for (const name of FORGEABLE) headers.delete(name);
      c.req.raw = new Request(c.req.raw, { headers });
    }
    await next();
  };
}

// ── Limits ──────────────────────────────────────────────────────────────────────────────────

/** Counts in the control database (control migration 0032). Only a hash of the key goes there. */
export function createDbRateLimitStorage(db: Db): RateLimitStorage {
  return {
    async consume(key, { window, max }) {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
      const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0'));
      const [row] = await db.execute<{ wait: number }>(
        sql`SELECT app.take_rate_limit(decode(${hash.join('')}, 'hex'), ${window}::integer, ${max}::integer) AS wait`,
      );
      if (!row) throw new Error('the limit did not answer');
      return row.wait === 0
        ? { allowed: true, retryAfter: null }
        : { allowed: false, retryAfter: row.wait };
    },
  };
}

/**
 * Better Auth allows 3 codes and 3 sign-ins a minute per address. Fifteen people who start work
 * behind one clinic address would lock each other out. These allow that, and still keep one address
 * from using up the day's emails. The limits per email address (station auth/guards.ts) stay.
 */
export const SIGN_IN_ADDRESS_LIMITS: Readonly<Record<string, readonly RateLimitRule[]>> = {
  '/email-otp/send-verification-otp': [
    { max: 30, window: 10 * MINUTE },
    { max: 100, window: DAY },
  ],
  '/sign-in/email-otp': [{ max: 60, window: 10 * MINUTE }],
};

/** For Better Auth, whose keys per address are `<address>|<path>`. */
export function signInLimits(storage: RateLimitStorage): RateLimitStorage {
  return {
    async consume(key, rule) {
      const rules = SIGN_IN_ADDRESS_LIMITS[key.slice(key.indexOf('|') + 1)] ?? [rule];
      for (const r of rules) {
        const result = await storage.consume(`auth:${key}:${r.window}`, r);
        if (!result.allowed) return result;
      }
      return { allowed: true, retryAfter: null };
    },
  };
}

const inWords = (seconds: number) => {
  const minutes = Math.ceil(seconds / MINUTE);
  if (minutes >= 120) return `${Math.ceil(minutes / 60)} hours`;
  return minutes <= 1 ? 'a minute' : `${minutes} minutes`;
};

/** Counts one call of an open route. The answer to send when it is over a limit, else null. */
export async function overLimit(
  c: Context,
  route: OpenRoute,
  store: RateLimitStorage,
): Promise<Response | null> {
  const target = Object.values(c.req.param() as Record<string, string>)[0] ?? '';
  const results = await Promise.all(
    (route.limits ?? []).map(({ per, max, window }) => {
      const who = per === 'target' ? '' : visitorAddress(c);
      const what = per === 'address' ? '' : target.trim().toLowerCase();
      const key = JSON.stringify([route.name, window, per, who, what]);
      return store.consume(key, { max, window });
    }),
  );
  const wait = Math.max(0, ...results.map((r) => (r.allowed ? 0 : (r.retryAfter ?? MINUTE))));
  if (wait === 0) return null;
  const error = `Too many tries. Please try again in ${inWords(wait)}.`;
  // The prescription page shows `lockedUntil`.
  const lockedUntil = new Date(Date.now() + wait * 1000).toISOString();
  return c.json({ ok: false, code: 'RATE_LIMITED', error, lockedUntil }, 429, {
    'retry-after': String(wait),
  });
}

// ── Origin check ────────────────────────────────────────────────────────────────────────────

/** Called by other companies' servers, or by a form on the payment company's page. */
const CALLED_FROM_OUTSIDE = new Set([
  '/api/public/whatsapp/webhook',
  '/api/public/autopay/webhook',
  '/api/public/autopay/return',
]);
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

/**
 * A page may change something only through its own site: the clinic, admin and public sites each
 * have their own /api, and `SameSite` cookies alone don't tell anatomlabs.in's sites apart. Every
 * browser sends Origin with such a call, so one with cookies and no Origin is refused too.
 */
export function sameSiteOnly(appEnv: (c: Context) => string | undefined): MiddlewareHandler {
  return async (c, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) || CALLED_FROM_OUTSIDE.has(c.req.path)) {
      return next();
    }
    const origin = c.req.header('origin');
    const own = new URL(c.req.url).origin;
    const local = ['development', 'test'].includes(appEnv(c) ?? '');
    const allowed =
      origin === undefined
        ? c.req.header('cookie') === undefined
        : origin === own || (local && LOCAL_ORIGIN.test(origin));
    if (allowed) return next();
    const error = 'This call did not come from Soma’s own page';
    return c.json({ ok: false, code: 'WRONG_ORIGIN', error }, 403);
  };
}

// ── Body sizes ──────────────────────────────────────────────────────────────────────────────

/** The first match counts. A little above the route's own limit, which has the better message. */
export const BODY_LIMITS: readonly { path: RegExp; max: number }[] = [
  { path: /^\/api\/public\/whatsapp\/webhook$/, max: 3 * MB },
  { path: /^\/api\/public\/autopay\/webhook$/, max: 256 * KB },
  { path: /^\/api\/(public|auth)\//, max: 16 * KB },
  // A PDF of 2 MB, in base64.
  { path: /^\/api\/rx\/[^/]+\/(share|pdf)$/, max: 3 * MB },
  // A scan of 5 MB with its form.
  { path: /^\/api\/d\/lab-lite\/orders\/[^/]+\/results$/, max: 5.5 * MB },
  // Clinic medicine upload: 1 MB CSV/XLSX + multipart overhead or up to 1,000 JSON confirm items.
  { path: /^\/api\/d\/templates-formulary\/formulary\/upload\/(preview|confirm)$/, max: 1.5 * MB },
  { path: /^\/api\/d\/(ambient-scribe|quick-dictate)\//, max: 768 * KB },
  { path: /^\/api\/settings\/(signature|logo)$/, max: 1 * MB },
  { path: /^\/api\/admin\/system\/drugs\//, max: 8_000_000 },
  { path: /^\/api\/admin\/content\//, max: 400_000 },
];
/** A long prescription or a clinic's settings are under 50 KB. */
export const DEFAULT_BODY_LIMIT = 256 * KB;

/** Refuses by the declared size, or while reading when none was declared. */
export function limitBodies(): MiddlewareHandler {
  const refuse = (c: Context) => {
    // Whatever is wrong with an unproven callback, its sender learns nothing.
    if (CALLED_FROM_OUTSIDE.has(c.req.path)) return new Response(null, { status: 403 });
    const error = 'This is too large to send';
    return c.json({ ok: false, code: 'TOO_LARGE', error }, 413);
  };
  const limiter = (maxSize: number) => bodyLimit({ maxSize, onError: refuse });
  const limiters = BODY_LIMITS.map(({ path, max }) => ({ path, limit: limiter(max) }));
  const rest = limiter(DEFAULT_BODY_LIMIT);
  return (c, next) => (limiters.find(({ path }) => path.test(c.req.path))?.limit ?? rest)(c, next);
}

// ── Headers of every answer ─────────────────────────────────────────────────────────────────

/** The website's own texts and pictures. Nothing else may be kept by a browser or a proxy. */
export const WEBSITE_TEXTS = /^\/api\/public\/(content|medicine-list)(\/|$)/;

/** The pages' own headers are in apps/<site>/public/_headers. */
export function answerHeaders(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const res = c.res;
    const headers = new Headers(res.headers);
    for (const name of ['server', 'x-powered-by']) headers.delete(name);
    const unlessSet = (name: string, value: string) => {
      if (!headers.has(name)) headers.set(name, value);
    };
    if (!WEBSITE_TEXTS.test(c.req.path)) {
      // Cloudflare must not change a live connection either.
      const live = headers.get('content-type')?.startsWith('text/event-stream');
      headers.set('cache-control', live ? 'no-store, no-transform' : 'no-store');
    }
    headers.set('x-content-type-options', 'nosniff');
    headers.set('x-frame-options', 'DENY');
    headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
    unlessSet('referrer-policy', 'no-referrer');
    unlessSet('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
    const wait = headers.get('x-retry-after');
    if (res.status === 429 && wait) unlessSet('retry-after', wait);
    c.res = undefined;
    c.res = new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  };
}
