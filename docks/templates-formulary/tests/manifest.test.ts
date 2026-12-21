import { DockManifestSchema } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import { manifest, settings } from '../manifest';

describe('templates-formulary manifest', () => {
  it('conforms to DockManifestSchema with HTML-safe name and expected metadata', () => {
    const parsed = DockManifestSchema.parse(manifest);
    expect(parsed.id).toBe('templates-formulary');
    expect(parsed.name).toBe('Templates and formulary');
    expect(parsed.name).not.toContain('&');
    expect(parsed.tier).toBe('mvp');
    expect(parsed.routes.map((r) => r.path)).toEqual(['/templates-formulary']);
    expect(parsed.slots).toEqual(['consult.templates']);
    expect(parsed.tables).toEqual(['dk_templates_formulary_templates']);
    expect(parsed.meters.map((m) => m.key)).toEqual(['templates_created']);
  });

  it('has defaults for every settings field', () => {
    expect(settings.parse({})).toEqual({
      default_specialty: 'General Medicine',
      show_usage_counts: true,
    });
  });
});
