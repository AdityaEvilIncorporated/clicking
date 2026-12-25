import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchLogoDataUrl } from './logo';

const URL_OK = '/api/settings/logo?key=clinics%2Fc%2Flogos%2Fa.png';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('logo for the printed prescription (T-074)', () => {
  it('prints without a logo when there is none, it is elsewhere, or it cannot be read', async () => {
    const fetch = vi.fn(() => Promise.reject(new Error('offline')));
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('createImageBitmap', vi.fn());
    expect(await fetchLogoDataUrl(null)).toBeNull();
    expect(await fetchLogoDataUrl('https://elsewhere.example/logo.png')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(await fetchLogoDataUrl(URL_OK)).toBeNull();
  });

  it('gives up after three seconds rather than hold up the print', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => undefined)),
    );
    vi.stubGlobal('createImageBitmap', vi.fn());
    const got = fetchLogoDataUrl(URL_OK);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await got).toBeNull();
  });
});
