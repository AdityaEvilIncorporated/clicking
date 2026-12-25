import { isErrorCode, SUPPORT_REF_PATTERN, type ErrorCode } from '@clinic-os/schemas';

/*
 * The only logger the API may use (T-080, AGENTS A1.3). It writes seven named fields and drops
 * everything else. Each value must also have the expected shape, so a name, a phone number, a
 * token or a raw address put in the wrong field is dropped too.
 */
export interface SafeLogFields {
  code: ErrorCode;
  support_ref?: string | undefined;
  /** The route template (`/api/patients/:id`), never the address that was requested. */
  route?: string | undefined;
  clinic_id?: string | undefined;
  status?: number | undefined;
  duration_ms?: number | undefined;
  /** How many things the code is about. Never an id. */
  count?: number | undefined;
}

export type LogLevel = 'warn' | 'error';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** `*`, `:param`, or a short lower-case word. Three digits in a row look like data, not a route. */
const ROUTE_SEGMENT = /^(?:\*|:[A-Za-z_]{1,40}\??|(?!.*\d{3})[a-z][a-z0-9.-]{0,39})$/;

export function isRouteTemplate(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 200) return false;
  return (
    value === '/' ||
    value
      .slice(1)
      .split('/')
      .every((s) => ROUTE_SEGMENT.test(s))
  );
}

const ALLOWED: Record<keyof SafeLogFields, (value: unknown) => boolean> = {
  code: isErrorCode,
  support_ref: (v) => typeof v === 'string' && SUPPORT_REF_PATTERN.test(v),
  route: isRouteTemplate,
  clinic_id: (v) => typeof v === 'string' && UUID.test(v),
  status: (v) => Number.isInteger(v) && (v as number) >= 100 && (v as number) <= 599,
  duration_ms: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 86_400_000,
  count: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 100_000,
};

/** The allowed fields of `input` whose values have the expected shape. */
export function safeFields(input: object): Partial<SafeLogFields> {
  const out: Record<string, unknown> = {};
  for (const [key, isSafe] of Object.entries(ALLOWED)) {
    const value: unknown = (input as Record<string, unknown>)[key];
    if (isSafe(value)) out[key] = value;
  }
  return out as Partial<SafeLogFields>;
}

/** Writes one JSON line. Workers Logs indexes the fields of a JSON line. */
export function safeLog(level: LogLevel, fields: SafeLogFields): void {
  const line = JSON.stringify({ level, ...safeFields(fields) });
  if (level === 'error') console.error(line);
  else console.warn(line);
}
