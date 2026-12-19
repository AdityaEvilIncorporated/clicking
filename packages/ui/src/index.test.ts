import { describe, expect, it } from 'vitest';
import * as mod from './index';

describe('@clinic-os/ui', () => {
  it('exports a version placeholder', () => {
    expect(Object.values(mod)).toContain('0.0.0');
  });
});
