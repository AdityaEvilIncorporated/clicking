import { describe, expect, it } from 'vitest';
import { AiError } from './errors';
import { parseAiEnv } from './mode';

describe('parseAiEnv (AI_MODE, D-027)', () => {
  it('defaults to mock when unset or blank', () => {
    expect(parseAiEnv({}).mode).toBe('mock');
    expect(parseAiEnv({ AI_MODE: '' }).mode).toBe('mock');
    expect(parseAiEnv({ AI_MODE: '  ' }).mode).toBe('mock');
  });

  it.each(['mock', 'dev_synthetic', 'vertex_mumbai'] as const)('accepts %s', (mode) => {
    expect(parseAiEnv({ AI_MODE: mode }).mode).toBe(mode);
  });

  it.each(['vertex', 'VERTEX_MUMBAI', 'prod', 'openai', 'dev', 'vertex_global'])(
    'throws on unknown value %s',
    (mode) => {
      expect(() => parseAiEnv({ AI_MODE: mode })).toThrow(AiError);
      expect(() => parseAiEnv({ AI_MODE: mode })).toThrow(/AI_MODE must be one of/);
    },
  );

  it('does not echo the bad value', () => {
    try {
      parseAiEnv({ AI_MODE: 'leaky-value-123' });
      expect.unreachable();
    } catch (e) {
      expect(String((e as Error).message)).not.toContain('leaky-value-123');
    }
  });

  it('throws in vertex_mumbai when the dev key is set', () => {
    const env = { AI_MODE: 'vertex_mumbai', GEMINI_DEV_SYNTHETIC_API_KEY: 'synthetic-test-key' };
    expect(() => parseAiEnv(env)).toThrow(/GEMINI_DEV_SYNTHETIC_API_KEY/);
    try {
      parseAiEnv(env);
    } catch (e) {
      expect((e as AiError).code).toBe('residency');
      expect((e as Error).message).not.toContain('synthetic-test-key');
    }
  });

  it('allows the dev key in dev_synthetic and ignores a blank key in vertex_mumbai', () => {
    expect(parseAiEnv({ AI_MODE: 'dev_synthetic', GEMINI_DEV_SYNTHETIC_API_KEY: 'k' }).mode).toBe(
      'dev_synthetic',
    );
    expect(parseAiEnv({ AI_MODE: 'vertex_mumbai', GEMINI_DEV_SYNTHETIC_API_KEY: '' }).mode).toBe(
      'vertex_mumbai',
    );
  });

  it('allows the dev key to sit unused in mock mode', () => {
    expect(parseAiEnv({ AI_MODE: 'mock', GEMINI_DEV_SYNTHETIC_API_KEY: 'k' }).mode).toBe('mock');
  });
});
