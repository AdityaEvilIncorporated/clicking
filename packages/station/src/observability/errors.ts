import { ERROR_MESSAGES, isErrorCode, type ErrorCode, type ErrorReply } from '@clinic-os/schemas';
import type { Context, MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';
import { isRouteTemplate, safeLog } from './logger';

/*
 * The API's error boundary (T-080). Hono's default handler prints the raw error, and a Drizzle
 * error's text holds the SQL and its values. Here an error is only sorted into a code; its text is
 * never logged or returned.
 *
 * Mount both parts on every Hono app that handles requests by itself (a sub-app reached through
 * `sub.fetch` does not inherit the outer app's handler):
 *   app.use('*', safeErrors());
 *   app.onError(handleUnexpectedError);
 */
export const SUPPORT_REF_HEADER = 'x-support-ref';

/** What screens have always received in `error` for an unexpected failure. */
const UNEXPECTED = 'Unexpected server error';

const REF_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // no I, L, O, U: easy to read out

export function createSupportRef(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `ERR-${Array.from(bytes, (b) => REF_ALPHABET[b % 32]).join('')}`;
}

const SQLSTATE = /^(?=.*\d)[0-9A-Z]{5}$/;
/** SQLSTATE classes: 08 connection, 53 out of resources, 57P shutting down. */
const SQLSTATE_UNAVAILABLE = /^(?:08|53|57P)/;
const CONNECTION_CODES = new Set([
  'CONNECT_TIMEOUT',
  'CONNECTION_CLOSED',
  'CONNECTION_DESTROYED',
  'CONNECTION_ENDED',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
]);

/** Sorts an unexpected error by its type alone. */
export function classifyError(err: unknown): ErrorCode {
  let isQuery = false;
  let current = err;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === 'string') {
      if (CONNECTION_CODES.has(code)) return 'DATABASE_UNAVAILABLE';
      if (SQLSTATE.test(code)) {
        return SQLSTATE_UNAVAILABLE.test(code) ? 'DATABASE_UNAVAILABLE' : 'DATABASE_ERROR';
      }
    }
    if ('query' in current && 'params' in current) isQuery = true;
    current = cause;
  }
  return isQuery ? 'DATABASE_ERROR' : 'INTERNAL_ERROR';
}

const CODE_BY_STATUS: Partial<Record<number, ErrorCode>> = {
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'FILE_TOO_LARGE',
  429: 'RATE_LIMITED',
};

/** The status of a Hono HTTPException, which is a deliberate reply and not a crash. */
function httpStatus(err: unknown): number | null {
  if (typeof err !== 'object' || err === null || !('getResponse' in err)) return null;
  const status = (err as { status?: unknown }).status;
  return typeof status === 'number' && status >= 400 && status <= 599 ? status : null;
}

const startedAt = new WeakMap<object, number>();

/** The template of the handler that ran. Middleware paths (`/api/*`) are only a fallback. */
function routeOf(c: Context): string | undefined {
  const paths = matchedRoutes(c)
    .map((r) => r.path)
    .filter(isRouteTemplate);
  return paths.find((p) => !p.includes('*')) ?? paths.at(-1);
}

function logFailure(c: Context, code: ErrorCode, support_ref: string, status: number): void {
  const start = startedAt.get(c);
  const clinic = c.get('clinic') as { clinicId?: string } | undefined;
  safeLog(status >= 500 ? 'error' : 'warn', {
    code,
    support_ref,
    route: routeOf(c),
    clinic_id: clinic?.clinicId,
    status,
    duration_ms: start === undefined ? undefined : Date.now() - start,
  });
}

/** `app.onError`: any error a route did not handle. */
export function handleUnexpectedError(err: unknown, c: Context): Response {
  const status = httpStatus(err) ?? 500;
  const code = status >= 500 ? classifyError(err) : (CODE_BY_STATUS[status] ?? 'BAD_REQUEST');
  const support_ref = createSupportRef();
  logFailure(c, code, support_ref, status);
  const message = ERROR_MESSAGES[code];
  const body: ErrorReply = {
    ok: false,
    error: status >= 500 ? UNEXPECTED : message,
    code,
    message,
    support_ref,
  };
  return Response.json(body, { status, headers: { [SUPPORT_REF_HEADER]: support_ref } });
}

/**
 * Gives the 5xx replies that routes build themselves the same log line and support reference.
 * Existing fields are kept, so screens see no change.
 */
export function safeErrors(): MiddlewareHandler {
  return async (c, next) => {
    startedAt.set(c, Date.now());
    try {
      await next();
    } catch (err) {
      // Hono only sends Error objects to onError; anything else would reach the platform's log.
      c.res = handleUnexpectedError(err, c);
      return;
    }
    const res = c.res;
    if (res.status < 500 || res.headers.has(SUPPORT_REF_HEADER)) return;
    if (!res.headers.get('content-type')?.includes('application/json')) return;
    const body: unknown = await res
      .clone()
      .json()
      .catch(() => null);
    const given = (body as { code?: unknown } | null)?.code;
    const code = isErrorCode(given) ? given : 'INTERNAL_ERROR';
    const support_ref = createSupportRef();
    logFailure(c, code, support_ref, res.status);
    const headers = new Headers(res.headers);
    headers.delete('content-length');
    headers.set(SUPPORT_REF_HEADER, support_ref);
    // Replies in another shape (a dock's own) keep their body and carry the reference as a header.
    const text = isErrorCode(given)
      ? JSON.stringify({ message: ERROR_MESSAGES[code], ...(body as object), support_ref })
      : await res.text();
    c.res = undefined;
    c.res = new Response(text, { status: res.status, headers });
  };
}
