import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildPreviewWorkerSecrets,
  buildProductionWorkerSecrets,
  collectNonEmptySecrets,
  deriveDbUrl,
  deriveRoleUrl,
  PREVIEW_CONTROL_DB,
  PREVIEW_PATIENT_DB,
} from './preview-db.mjs';

describe('preview/production deploy helpers', () => {
  const base = 'postgres://avnadmin:pass@pg-preview.aivencloud.com:12345/defaultdb?sslmode=require';

  it('derives separate control and patient DB URLs preserving query params', () => {
    assert.equal(
      deriveDbUrl(base, PREVIEW_CONTROL_DB),
      'postgres://avnadmin:pass@pg-preview.aivencloud.com:12345/cos_preview_control?sslmode=require',
    );
    assert.equal(
      deriveDbUrl(base, PREVIEW_PATIENT_DB),
      'postgres://avnadmin:pass@pg-preview.aivencloud.com:12345/cos_preview_patient?sslmode=require',
    );
  });

  it('derives clinic_app login URLs without admin credentials', () => {
    const url = deriveRoleUrl(base, PREVIEW_PATIENT_DB, 'clinic_app', 'ephemeral_pw');
    assert.equal(
      url,
      'postgres://clinic_app:ephemeral_pw@pg-preview.aivencloud.com:12345/cos_preview_patient?sslmode=require',
    );
    assert.equal(url.includes('avnadmin'), false);
  });

  it('filters out empty or undefined optional secrets', () => {
    assert.deepEqual(
      collectNonEmptySecrets({
        AI_MODE: 'dev_synthetic',
        GEMINI_DEV_SYNTHETIC_API_KEY: '',
        UPSTASH_REDIS_REST_URL: undefined,
        CONTROL_DATABASE_URL: 'postgres://...',
      }),
      {
        AI_MODE: 'dev_synthetic',
        CONTROL_DATABASE_URL: 'postgres://...',
      },
    );
  });

  it('sets preview AI_MODE based on GEMINI_DEV_SYNTHETIC_API_KEY', () => {
    const withoutKey = buildPreviewWorkerSecrets({
      CONTROL_DATABASE_URL: 'postgres://c',
      DEFAULT_PATIENT_DATABASE_URL: 'postgres://p',
      CLINIC_DB_ENCRYPTION_KEY: 'key',
    });
    assert.equal(withoutKey.APP_ENV, 'preview');
    assert.equal(withoutKey.AI_MODE, 'mock');
    assert.equal('GEMINI_DEV_SYNTHETIC_API_KEY' in withoutKey, false);

    const withKey = buildPreviewWorkerSecrets({
      CONTROL_DATABASE_URL: 'postgres://c',
      DEFAULT_PATIENT_DATABASE_URL: 'postgres://p',
      AUTH_DATABASE_URL: 'postgres://auth',
      CLINIC_DB_ENCRYPTION_KEY: 'key',
      GEMINI_DEV_SYNTHETIC_API_KEY: 'ai-studio-key',
      VERTEX_MODEL_ID: 'gemini-2.5-flash',
      BREVO_API_KEY: 'xkeysib-preview',
      BREVO_FROM_EMAIL: 'otp@example.test',
      BREVO_FROM_NAME: 'Clinic OS Preview',
      STORAGE_SWEEPER_DATABASE_URL: 'postgres://preview-must-not-forward',
    });
    assert.equal(withKey.APP_ENV, 'preview');
    assert.equal(withKey.AI_MODE, 'dev_synthetic');
    assert.equal(withKey.AUTH_DATABASE_URL, 'postgres://auth');
    assert.equal(withKey.GEMINI_DEV_SYNTHETIC_API_KEY, 'ai-studio-key');
    assert.equal(withKey.VERTEX_MODEL_ID, 'gemini-2.5-flash');
    assert.equal(withKey.BREVO_API_KEY, 'xkeysib-preview');
    assert.equal(withKey.BREVO_FROM_EMAIL, 'otp@example.test');
    assert.equal(withKey.BREVO_FROM_NAME, 'Clinic OS Preview');
    assert.equal('STORAGE_SWEEPER_DATABASE_URL' in withKey, false);
  });

  it('points preview sign-in at the sites, unless an address is set', () => {
    const url = { CONTROL_DATABASE_URL: 'postgres://c' };
    const byDefault = buildPreviewWorkerSecrets(url);
    assert.equal(byDefault.BETTER_AUTH_URL, 'https://dev.clinic-os-web.pages.dev');
    assert.equal(
      byDefault.WEB_ORIGIN,
      'https://dev.clinic-os-web.pages.dev,https://dev.clinic-os-admin.pages.dev',
    );
    const set = { ...url, PAGES_PROJECT_PREFIX: 'x', WEB_ORIGIN: 'https://own.example.test' };
    assert.equal(buildPreviewWorkerSecrets(set).BETTER_AUTH_URL, 'https://dev.x-web.pages.dev');
    assert.equal(buildPreviewWorkerSecrets(set).WEB_ORIGIN, 'https://own.example.test');
  });

  it('gives the desk QR code the public site: always its own on preview, only https live', () => {
    const live = { PUBLIC_ORIGIN: 'https://live.example.test' };
    assert.equal(
      buildPreviewWorkerSecrets(live).PUBLIC_ORIGIN,
      'https://dev.clinic-os-public.pages.dev',
    );
    assert.equal(buildProductionWorkerSecrets(live).PUBLIC_ORIGIN, 'https://live.example.test');
    assert.equal('PUBLIC_ORIGIN' in buildProductionWorkerSecrets({}), false);
    for (const PUBLIC_ORIGIN of [
      'http://live.example.test',
      'live.example.test',
      'https://x.test/p',
    ]) {
      assert.throws(() => buildProductionWorkerSecrets({ PUBLIC_ORIGIN }), /PUBLIC_ORIGIN/);
    }
  });

  it('gives the preview Worker a files bucket only with its key', () => {
    const PREVIEW_FILES_BUCKET = 'files';
    assert.equal('GCS_BUCKET' in buildPreviewWorkerSecrets({ PREVIEW_FILES_BUCKET }), false);
    const both = buildPreviewWorkerSecrets({
      PREVIEW_FILES_BUCKET,
      PREVIEW_FILES_SA_KEY_JSON: '{}',
    });
    assert.equal(both.GCS_BUCKET, 'files');
    assert.equal(both.GCP_SA_KEY_JSON, '{}');
  });

  it('forces AI_MODE=vertex_mumbai and strips GEMINI_DEV_SYNTHETIC_API_KEY in production', () => {
    const prod = buildProductionWorkerSecrets({
      CONTROL_DATABASE_URL: 'postgres://c',
      DEFAULT_PATIENT_DATABASE_URL: 'postgres://p',
      AUTH_DATABASE_URL: 'postgres://auth',
      STORAGE_SWEEPER_DATABASE_URL: 'postgres://sweeper',
      CLINIC_DB_ENCRYPTION_KEY: 'key',
      BETTER_AUTH_SECRET: 'auth',
      BREVO_API_KEY: 'xkeysib-prod',
      BREVO_FROM_EMAIL: 'otp@example.in',
      BREVO_FROM_NAME: 'Clinic OS',
      GEMINI_DEV_SYNTHETIC_API_KEY: 'must-never-leak',
      CONTROL_OWNER_DATABASE_URL: 'must-never-leak',
      PATIENT_OWNER_DATABASE_URL: 'must-never-leak',
      GCP_PROJECT_ID: 'proj',
    });
    assert.equal(prod.APP_ENV, 'production');
    assert.equal(prod.AI_MODE, 'vertex_mumbai');
    assert.equal(prod.AUTH_DATABASE_URL, 'postgres://auth');
    assert.equal(prod.STORAGE_SWEEPER_DATABASE_URL, 'postgres://sweeper');
    assert.equal(prod.BREVO_API_KEY, 'xkeysib-prod');
    assert.equal(prod.BREVO_FROM_EMAIL, 'otp@example.in');
    assert.equal(prod.BREVO_FROM_NAME, 'Clinic OS');
    assert.equal('GEMINI_DEV_SYNTHETIC_API_KEY' in prod, false);
    assert.equal('CONTROL_OWNER_DATABASE_URL' in prod, false);
    assert.equal('PATIENT_OWNER_DATABASE_URL' in prod, false);
    assert.equal(prod.GCP_PROJECT_ID, 'proj');
  });
});
