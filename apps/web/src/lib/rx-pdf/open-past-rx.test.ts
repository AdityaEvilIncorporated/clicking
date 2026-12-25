import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPastRxPdf } from './open-past-rx';

describe('openPastRxPdf', () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;

  let fakeTab: {
    closed: boolean;
    opener: unknown;
    location: { href: string };
    close: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    fakeTab = { closed: false, opener: 'self', location: { href: '' }, close: vi.fn() };
    vi.stubGlobal('window', {
      open: vi.fn(() => fakeTab),
      setTimeout: vi.fn(() => 1),
    });
    URL.createObjectURL = vi.fn(() => 'blob:mock-rx');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.stubGlobal('window', originalWindow);
    vi.stubGlobal('fetch', originalFetch);
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    vi.restoreAllMocks();
  });

  it('opens the stored PDF directly when /api/rx/:id/pdf returns 200', async () => {
    const fetchMock = vi.fn(async () => new Response('%PDF-1.4', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const fallback = vi.fn(async () => new Blob(['fallback']));

    await openPastRxPdf({ prescriptionId: 'rx-1', version: 2, fallback });

    expect(fetchMock).toHaveBeenCalledWith('/api/rx/rx-1/pdf', { credentials: 'include' });
    expect(fallback).not.toHaveBeenCalled();
    expect(fakeTab.location.href).toBe('blob:mock-rx');
    expect(fakeTab.opener).toBeNull();
    expect(fakeTab.close).not.toHaveBeenCalled();
  });

  it('uses the fallback generator when /api/rx/:id/pdf returns 404', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('missing', { status: 404 })),
    );
    const fallback = vi.fn(async () => new Blob(['%PDF-fallback'], { type: 'application/pdf' }));

    await openPastRxPdf({ prescriptionId: 'rx-2', version: 1, fallback });

    expect(fallback).toHaveBeenCalledTimes(1);
    expect(fakeTab.location.href).toBe('blob:mock-rx');
    expect(fakeTab.close).not.toHaveBeenCalled();
  });

  it('closes the blank tab and throws when the server fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('nope', { status: 500 })),
    );

    await expect(openPastRxPdf({ prescriptionId: 'rx-3', version: 1 })).rejects.toThrow(
      'Could not open this prescription PDF.',
    );
    expect(fakeTab.close).toHaveBeenCalledTimes(1);
  });
});
