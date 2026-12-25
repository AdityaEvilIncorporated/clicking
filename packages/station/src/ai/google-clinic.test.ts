import { describe, expect, it } from 'vitest';
import { MOCK_DRAFT } from './adapters/mock';
import { createGoogleClinicProvider, readGoogleClinicConfig } from './google-clinic';
import { fakeFetch, geminiText, SYNTH_AUDIO } from './test-helpers';

/* T-095: the paid Google path. Its request body is checked in apps/api/src/scribe. */

const ENV = {
  GOOGLE_SCRIBE_PROJECT_ID: 'soma-made-up-test',
  GOOGLE_SCRIBE_MODEL_ID: 'gemini-3.5-flash',
  GOOGLE_SCRIBE_SA_KEY_JSON: JSON.stringify({
    client_email: 'made-up@example.test',
    private_key: 'not-a-key',
  }),
};

describe('paid Google settings', () => {
  it.each([
    ['the free AI Studio key is present', { GEMINI_DEV_SYNTHETIC_API_KEY: 'made-up' }, /remove it/],
    ['no project', { GOOGLE_SCRIBE_PROJECT_ID: '' }, /GOOGLE_SCRIBE_PROJECT_ID/],
    ['a project that is a path', { GOOGLE_SCRIBE_PROJECT_ID: 'a/../b-c-d-e' }, /PROJECT_ID/],
    ['no model', { GOOGLE_SCRIBE_MODEL_ID: ' ' }, /GOOGLE_SCRIBE_MODEL_ID/],
    ['a model without a price', { GOOGLE_SCRIBE_MODEL_ID: 'gemini-unknown' }, /no price/],
    ['no account key', { GOOGLE_SCRIBE_SA_KEY_JSON: undefined }, /GOOGLE_SCRIBE_SA_KEY_JSON/],
    ['a broken account key', { GOOGLE_SCRIBE_SA_KEY_JSON: '{leaky' }, /not a valid/],
  ])('refuses: %s', (_, over, message) => {
    expect(() => readGoogleClinicConfig({ ...ENV, ...over })).toThrow(message);
    expect(() => createGoogleClinicProvider({ ...ENV, ...over })).toThrow(message);
  });

  it('never takes the names that other parts of Soma use', () => {
    const other = {
      GCP_PROJECT_ID: 'soma-made-up-test',
      VERTEX_MODEL_ID: 'gemini-3.5-flash',
      GCP_SA_KEY_JSON: ENV.GOOGLE_SCRIBE_SA_KEY_JSON,
      GCP_ACCESS_TOKEN: 'made-up',
    };
    expect(() => createGoogleClinicProvider(other)).toThrow(/GOOGLE_SCRIBE_PROJECT_ID/);
  });

  it('calls the global address of exactly this model in this project', async () => {
    const f = fakeFetch(() => geminiText(JSON.stringify(MOCK_DRAFT)));
    const p = createGoogleClinicProvider(ENV, {
      fetch: f.fetch,
      getAccessToken: () => Promise.resolve('made-up-token'),
    });
    await p.extractFromAudio(SYNTH_AUDIO, 'audio/webm');
    expect(f.calls.map((c) => c.url)).toEqual([
      'https://aiplatform.googleapis.com/v1/projects/soma-made-up-test/locations/global/publishers/google/models/gemini-3.5-flash:generateContent',
    ]);
  });
});
