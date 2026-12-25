import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  describeSettings,
  lockedSetting,
  resolveSettings,
  setting,
  settingAccess,
  SHARED_SETTINGS,
  tokenPrefixSetting,
} from './settings';

const schema = z.object({
  greeting: setting(z.string().max(20).default('Hello'), { label: 'Greeting' }),
  days: setting(z.number().int().min(1).max(30).default(7), { label: 'Days', help: 'Help' }),
  loud: setting(z.boolean().default(false), {
    label: 'Loud',
    warning: { on: true, title: 'Loud?', text: 'Very.', accept: 'Yes' },
  }),
  size: setting(z.enum(['S', 'M']).default('M'), { label: 'Size' }),
  tags: setting(z.array(z.string()).min(1).max(3).default(['a']), { label: 'Tags' }),
  token_prefix: tokenPrefixSetting(),
  consent: lockedSetting(z.boolean().default(true)),
  hidden: z.string().default('fixed'),
});
const DEFAULTS = schema.parse({});
const row = (key: string, value: unknown, dock_id = 'demo') => ({ dock_id, key, value });

describe('dock settings', () => {
  it('uses the clinic’s values, and the default for each one that is bad or missing', () => {
    expect(resolveSettings('demo', schema, [])).toEqual(DEFAULTS);
    expect(
      resolveSettings('demo', schema, [
        row('greeting', 'Namaste'),
        row('days', 99),
        row('size', 'XXL'),
        row('loud', null),
        row('removed_setting', true),
        row('tags', ['x'], 'another-dock'),
      ]),
    ).toEqual({ ...DEFAULTS, greeting: 'Namaste' });
  });

  it('ignores a stored value for a locked setting or one that is not offered', () => {
    expect(
      resolveSettings('demo', schema, [row('consent', false), row('hidden', 'changed')]),
    ).toEqual(DEFAULTS);
    expect(settingAccess(schema, 'consent').kind).toBe('locked');
    expect(settingAccess(schema, 'hidden').kind).toBe('unknown');
    expect(settingAccess(schema, 'toString').kind).toBe('unknown');
  });

  it('reads a shared setting from the clinic, never from one dock', () => {
    const prefix = (r: ReturnType<typeof row>) => resolveSettings('demo', schema, [r]).token_prefix;
    expect(prefix(row('token_prefix', 'C', SHARED_SETTINGS))).toBe('C');
    expect(prefix(row('token_prefix', 'C'))).toBe('A');
    expect(prefix(row('token_prefix', 'Q', SHARED_SETTINGS))).toBe('A');
  });

  it('describes the form without locked and unoffered settings', () => {
    expect(describeSettings(schema)).toEqual([
      { key: 'greeting', label: 'Greeting', shared: null, kind: 'text', maxLength: 20 },
      { key: 'days', label: 'Days', help: 'Help', shared: null, kind: 'number', min: 1, max: 30 },
      {
        key: 'loud',
        label: 'Loud',
        shared: null,
        kind: 'switch',
        warning: { on: true, title: 'Loud?', text: 'Very.', accept: 'Yes' },
      },
      { key: 'size', label: 'Size', shared: null, kind: 'choice', options: ['S', 'M'] },
      { key: 'tags', label: 'Tags', shared: null, kind: 'list', max: 3 },
      {
        key: 'token_prefix',
        label: 'Letters before a token number',
        shared: 'token_prefix',
        kind: 'text',
      },
    ]);
  });
});
