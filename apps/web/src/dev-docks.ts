/**
 * Dev-only dock preview: `?docks=hello-dock,other` switches docks on in `vite dev` so the lock card
 * and lazy pages can be checked by hand and in e2e. Production builds always return [] here: the
 * real list comes from the API (GET /api/docks, after T-009), and the API + RLS enforce it anyway.
 */
export function devEnabledDocks(): string[] {
  if (!import.meta.env.DEV || typeof window === 'undefined') return [];
  const raw = new URLSearchParams(window.location.search).get('docks') ?? '';
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}
