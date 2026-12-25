import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NOT_SAVED, NOT_SENT, withSaveWords } from './save-errors';

beforeAll(() => vi.stubGlobal('window', { location: { origin: 'https://app.test' } }));
afterAll(() => vi.unstubAllGlobals());

const answering = (status: number, body: string) =>
  withSaveWords(async () => new Response(body, { status }));
const save = { method: 'POST' };

describe('what a failed save says', () => {
  it('replaces numbers and technical words from a failing server', async () => {
    for (const [status, body] of [
      [502, '<html>Bad gateway</html>'],
      [500, '{"ok":false,"error":"Unexpected server error"}'],
      [503, ''],
      [522, ''],
    ] as const) {
      const res = await answering(status, body)('/api/consult/x/approve', save);
      expect(res.status).toBe(status);
      expect(((await res.json()) as { error: string }).error).toBe(NOT_SAVED);
    }
  });

  it('leaves alone what the server meant to say, reads, searches and sign-in', async () => {
    const own = '{"error":"meta_cloud_not_configured"}';
    for (const [status, body, path, init] of [
      [503, own, '/api/d/followup-reminders/items/1/dispatch', save],
      [400, own, '/api/settings', save],
      [500, own, '/api/settings', undefined],
      [500, own, '/api/d/billing/patients/search', save],
      [500, own, '/api/auth/sign-in', save],
      [500, own, 'https://other.test/api/x', save],
    ] as const) {
      expect(await (await answering(status, body)(path, init)).text()).toBe(own);
    }
  });

  it('says so when the request never left', async () => {
    const offline = withSaveWords(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(offline('/api/settings', save)).rejects.toThrow(NOT_SENT);
    await expect(offline('/api/settings')).rejects.toThrow('Failed to fetch');
  });
});
