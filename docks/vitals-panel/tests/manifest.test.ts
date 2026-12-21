import { DockManifestSchema } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import { manifest, settings } from '../manifest';

describe('vitals-panel manifest', () => {
  it('conforms to DockManifestSchema with HTML-safe name and expected metadata', () => {
    const parsed = DockManifestSchema.parse(manifest);
    expect(parsed.id).toBe('vitals-panel');
    expect(parsed.name).toBe('Vitals panel');
    expect(parsed.name).not.toContain('&');
    expect(parsed.tier).toBe('mvp');
    expect(parsed.routes.map((r) => r.path)).toEqual(['/vitals-panel']);
    expect(parsed.sidebar).toEqual([{ label: 'Vitals', path: '/vitals-panel', icon: 'activity' }]);
    expect(parsed.slots).toEqual([
      'patient.profile.tab',
      'reception.side-panel',
      'consult.actions',
    ]);
    expect(parsed.tables).toEqual(['dk_vitals_panel_entries']);
    expect(parsed.meters.map((m) => m.key)).toEqual(['entries_recorded']);
  });

  it('has defaults for every settings field', () => {
    expect(settings.parse({})).toEqual({
      show_sparklines: true,
      show_bmi: true,
    });
  });
});
