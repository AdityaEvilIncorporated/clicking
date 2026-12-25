import { describe, expect, it } from 'vitest';
import { ERROR_CODES, ERROR_MESSAGES, ErrorReplySchema, isErrorCode } from '../index';

describe('error codes (T-080)', () => {
  it('gives every code a plain sentence', () => {
    for (const code of ERROR_CODES) {
      expect(code).toMatch(/^[A-Z]+(?:_[A-Z]+)*$/);
      expect(ERROR_MESSAGES[code], code).toMatch(/^[A-Z].{10,100}\.$/);
      expect(ERROR_MESSAGES[code], code).not.toMatch(/[_{}<>]|\bSQL\b|undefined|null/);
    }
  });

  it('knows its own codes only', () => {
    expect(isErrorCode('INTERNAL_ERROR')).toBe(true);
    for (const other of ['NOPE', 'toString', '', 5, null]) expect(isErrorCode(other)).toBe(false);
  });

  it('describes the reply for an unexpected failure', () => {
    const reply = {
      ok: false,
      error: 'Unexpected server error',
      code: 'INTERNAL_ERROR',
      message: ERROR_MESSAGES.INTERNAL_ERROR,
      support_ref: 'ERR-0A1B2C3D',
    };
    expect(ErrorReplySchema.safeParse(reply).success).toBe(true);
    expect(ErrorReplySchema.safeParse({ ...reply, support_ref: 'Test Name' }).success).toBe(false);
  });
});
