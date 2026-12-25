import { DockManifestSchema } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import { manifest, settings } from '../manifest';

describe('lab-lite manifest', () => {
  it('passes the manifest schema and keeps routes and tables under the dock id', () => {
    expect(DockManifestSchema.safeParse(manifest).success).toBe(true);
    for (const r of manifest.routes) expect(r.path.startsWith('/lab-lite')).toBe(true);
    for (const t of manifest.tables) expect(t.startsWith('dk_lab_lite_')).toBe(true);
  });

  it('works alone: needs no other dock', () => {
    expect(manifest.capabilities.requires).toEqual([]);
    expect(manifest.events.consumes).toEqual([]);
    expect(manifest.slots).toEqual(['consult.actions', 'consult.history', 'patient.profile.tab']);
  });

  it('has defaults for every setting and refuses an empty sample list', () => {
    expect(settings.parse({})).toEqual({
      sample_types: ['Blood', 'Urine', 'Stool', 'Swab', 'Other'],
      own_test_list_only: false,
      has_in_clinic_lab: true,
    });
    expect(settings.safeParse({ sample_types: [] }).success).toBe(false);
  });
});
