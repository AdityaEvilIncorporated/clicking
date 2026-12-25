import { describe, expect, it, vi } from 'vitest';
import { createScribeProvider } from '@clinic-os/station/ai';
import { COMMON_BRANDS, readEncounter } from '../src/index';

describe('names that help the model spell what it hears', () => {
  it('has no name twice', () => {
    expect(new Set(COMMON_BRANDS.map((n) => n.toLowerCase())).size).toBe(COMMON_BRANDS.length);
  });

  it('holds names only: no strength, dose or unit', () => {
    for (const name of COMMON_BRANDS) {
      expect(name).not.toMatch(/\d\s*(mg|ml|mcg|iu)\b|tablet|syrup|daily/i);
      expect(name.length).toBeLessThan(30);
    }
  });

  it('a doctor with no saved medicines still sends them, in one step from sound only', async () => {
    const provider = createScribeProvider({ AI_MODE: 'mock' });
    const audio = vi.spyOn(provider as Required<typeof provider>, 'extractFromAudio');
    const text = vi.spyOn(provider, 'extract');
    const source = { kind: 'audio', bytes: new Uint8Array([1]), mimeType: 'audio/webm' } as const;
    await readEncounter({ provider, source, oneStep: true });
    expect(audio.mock.calls[0]?.[2]).toEqual({ spellings: COMMON_BRANDS });
    const own = Array.from({ length: 40 }, (_, i) => `Testmol ${i}`);
    await readEncounter({ provider, source, oneStep: true, formulary: own });
    expect(audio.mock.calls[1]?.[2]).toEqual({ formulary: own });
    await readEncounter({ provider, source });
    expect(text.mock.calls[0]?.[1]).toEqual({});
  });
});
