import jsQR from 'jsqr';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkinBaseUrl } from '../api/checkin-link';
import { CheckinActions, CheckinCard } from '../ui/CheckinCard';
import { loadCheckinLink } from '../ui/checkin-link';
import { Poster } from '../ui/Poster';
import { QrCode, QUIET_ZONE } from '../ui/QrCode';

const URL_A = 'https://public.example.test/p/checkin/synthetic-clinic';
const noop = () => undefined;

/** Paints the rendered SVG's squares into pixels and reads them with a QR decoder. */
function decodeDrawnCode(html: string): string | undefined {
  const size = Number(/viewBox="0 0 (\d+) \1"/.exec(html)?.[1]);
  const path = /<path d="([^"]+)" fill="#000"/.exec(html)?.[1] ?? '';
  const scale = 4;
  const side = size * scale;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (const [, x, y] of path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
    for (let dy = 0; dy < scale; dy++) {
      for (let dx = 0; dx < scale; dx++) {
        const i = ((Number(y) * scale + dy) * side + Number(x) * scale + dx) * 4;
        pixels.fill(0, i, i + 3);
      }
    }
  }
  return jsQR(pixels, side, side)?.data;
}

function stubApi(baseUrl: string | null, settingsStatus = 200) {
  vi.stubGlobal('fetch', async (url: string) =>
    url === '/api/settings'
      ? Response.json(
          { clinic: { slug: 'synthetic-clinic', name: 'Synthetic Clinic' } },
          { status: settingsStatus },
        )
      : Response.json({ checkinBaseUrl: baseUrl, settings: { symptom_chips: ['Fever'] } }),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('desk QR code', () => {
  it('reads back as the exact public check-in address', () => {
    const html = renderToString(<QrCode value={URL_A} />);
    expect(decodeDrawnCode(html)).toBe(URL_A);
    expect(QUIET_ZONE).toBeGreaterThanOrEqual(4);
  });

  it('prints the clinic name, the code and both languages on an A5 poster', () => {
    const html = renderToString(<Poster url={URL_A} clinicName="Synthetic Clinic" />);
    expect(decodeDrawnCode(html)).toBe(URL_A);
    expect(html).toContain('Synthetic Clinic');
    expect(html).toContain('size: A5 portrait');
    expect(html).toContain('lang="en"');
    expect(html).toContain('lang="hi"');
  });

  it('is built from the public site address the server is given', async () => {
    stubApi(checkinBaseUrl('https://public.example.test/'));
    expect((await loadCheckinLink())?.url).toBe(URL_A);
  });

  it('accepts only an https public address, or a local one in development', () => {
    expect(checkinBaseUrl(undefined)).toBeNull();
    expect(checkinBaseUrl(' ')).toBeNull();
    expect(checkinBaseUrl('public.example.test')).toBeNull();
    expect(checkinBaseUrl('http://public.example.test')).toBeNull();
    expect(checkinBaseUrl('http://localhost:5175')).toBe('http://localhost:5175/p/checkin');
  });

  it('gives no link when the clinic or the public address cannot be loaded', async () => {
    stubApi(null);
    expect(await loadCheckinLink()).toBeNull();
    stubApi('https://public.example.test/p/checkin', 500);
    expect(await loadCheckinLink()).toBeNull();
    vi.stubGlobal('fetch', async () => {
      throw new Error('offline');
    });
    expect(await loadCheckinLink()).toBeNull();
  });

  it('says so and turns printing off without a link', () => {
    const html = renderToString(
      <>
        <CheckinActions link={{ status: 'failed' }} />
        <CheckinCard link={{ status: 'failed' }} onRetry={noop} />
      </>,
    );
    expect(html).toContain('could not be loaded');
    expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
    expect(html).not.toContain('<path d="M4 4h1v1h-1z');
    expect(html).not.toContain('arogya');
  });
});
