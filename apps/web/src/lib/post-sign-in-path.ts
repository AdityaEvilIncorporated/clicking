import type { Role } from '@clinic-os/schemas';

/** Where each role starts after sign-in (T-104). */
export function landingPath(role: Role): string {
  if (role === 'owner') return '/overview';
  if (role === 'doctor') return '/consult';
  if (role === 'lab') return '/lab-lite';
  return '/reception';
}

const DUMMY_ORIGIN = 'http://soma.local';

/** Auth/setup routes that should never be re-entered as a post-sign-in target. */
const BEFORE_CLINIC_ROOTS = new Set(['/', '/login', '/onboarding']);

/** Owner-only routes. */
const OWNER_ONLY_ROOTS = new Set(['/overview', '/docks']);

/** Consultation routes reception cannot open. */
const CONSULT_ROOTS = new Set([
  '/consult',
  '/ambient-scribe',
  '/quick-dictate',
  '/templates',
  '/templates-formulary',
]);

/** Routes a lab technician may open. */
const LAB_ALLOWED_ROOTS = new Set(['/lab-lite', '/settings']);

/** Front-desk routes a doctor without front-desk access redirects away from on sign-in. */
const FRONT_DESK_ONLY_ROOTS = new Set([
  '/billing',
  '/fee-tally',
  '/appointments',
  '/qr-checkin',
  '/reception',
]);

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function parseSafeInternalPath(raw: string | null | undefined): {
  pathname: string;
  normalized: string;
} | null {
  if (!raw || typeof raw !== 'string') return null;
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  if (raw.includes('\\') || hasControlChar(raw)) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw, DUMMY_ORIGIN);
  } catch {
    return null;
  }
  if (parsed.origin !== DUMMY_ORIGIN) return null;
  if (parsed.pathname.startsWith('//')) return null;
  return {
    pathname: parsed.pathname,
    normalized: `${parsed.pathname}${parsed.search}${parsed.hash}`,
  };
}

function rootOf(pathname: string): string {
  if (pathname === '/') return '/';
  return `/${pathname.split('/')[1] ?? ''}`;
}

export interface PostSignInOptions {
  /** Whether the clinic allows doctors to work at the front desk. Defaults to false (fail safe). */
  doctorsFrontDesk?: boolean;
}

/** True when a post-sign-in redirect target is appropriate for the signed-in role. */
export function canOpenAfterSignIn(
  pathname: string,
  role: Role,
  options: PostSignInOptions = {},
): boolean {
  const root = rootOf(pathname);
  if (BEFORE_CLINIC_ROOTS.has(root)) return false;
  if (role === 'lab') return LAB_ALLOWED_ROOTS.has(root);
  if (OWNER_ONLY_ROOTS.has(root) && role !== 'owner') return false;
  if (CONSULT_ROOTS.has(root) && role === 'receptionist') return false;
  if (FRONT_DESK_ONLY_ROOTS.has(root) && role === 'doctor' && !options.doctorsFrontDesk) {
    return false;
  }
  return true;
}

/**
 * Resolves where to navigate right after sign-in or clinic selection.
 * Keeps valid, safe internal targets that the signed-in role can open;
 * otherwise falls back cleanly to that role's own home page.
 */
export function resolvePostSignInPath(
  nextPath: string | null | undefined,
  role: Role,
  options: PostSignInOptions = {},
): string {
  const home = landingPath(role);
  const safe = parseSafeInternalPath(nextPath);
  if (!safe) return home;
  if (!canOpenAfterSignIn(safe.pathname, role, options)) return home;
  return safe.normalized;
}
