import { DockManifestSchema } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import { manifest, settings } from '../manifest';

describe('tv-board manifest', () => {
  it('passes the manifest schema without HTML-sensitive name characters', () => {
    expect(DockManifestSchema.safeParse(manifest).success).toBe(true);
    expect(manifest.name).not.toMatch(/[&<>]/);
  });

  it('namespaces routes and tables under the dock id', () => {
    for (const r of manifest.routes) expect(r.path.startsWith('/tv-board')).toBe(true);
    for (const t of manifest.tables) expect(t.startsWith('dk_tv_board_')).toBe(true);
  });

  it('has safe privacy-first defaults for every setting', () => {
    const parsed = settings.parse({});
    expect(parsed.token_prefix).toBe('A');
    expect(parsed.default_cabin_label).toBe('Cabin 1');
    expect(parsed.default_show_patient_name).toBe(false);
    expect(parsed.default_show_qr_footer).toBe(true);
  });
});
