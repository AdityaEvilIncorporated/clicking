import { DockManifestSchema } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import { manifest, settings } from '../manifest';

describe('appointments manifest', () => {
  it('passes the manifest schema', () => {
    expect(DockManifestSchema.safeParse(manifest).success).toBe(true);
  });

  it('namespaces routes and tables under the dock id and avoids HTML-unsafe characters', () => {
    expect(manifest.name).not.toMatch(/[&<>]/);
    for (const r of manifest.routes) expect(r.path.startsWith('/appointments')).toBe(true);
    for (const t of manifest.tables) expect(t.startsWith('dk_appointments_')).toBe(true);
    expect(manifest.tables).toEqual(['dk_appointments_slots', 'dk_appointments_bookings']);
    expect(manifest.events.emits).toContain('encounter.created');
  });

  it('has defaults for every setting', () => {
    expect(() => settings.parse({})).not.toThrow();
    const parsed = settings.parse({});
    expect(parsed.default_duration_mins).toBe(15);
    expect(parsed.booking_horizon_days).toBe(7);
  });
});
