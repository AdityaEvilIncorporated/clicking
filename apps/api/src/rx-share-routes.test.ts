import { publicSiteOrigin } from '@clinic-os/dock-sdk/server';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SHARE_EXPIRY_DAYS,
  MAX_PIN_ATTEMPTS,
  PIN_LOCK_MINUTES,
  buildWhatsAppShareUrl,
  deriveDefaultPinFromPhone,
  extractClinicIdFromToken,
  generateShareToken,
  hashPin,
  hashShareToken,
  registerRxShareRoutes,
  verifyPin,
} from './rx-share-routes';
import { Hono } from 'hono';
import type { SettingsRouteVariables } from './settings-routes';

describe('rx-share-routes helpers (T-024)', () => {
  it('generates opaque zero-PHI tokens with clinic routing prefix and 64-hex SHA-256 hash', async () => {
    const clinicId = '11111111-2222-3333-4444-555555555555';
    const tokenA = generateShareToken(clinicId);
    const tokenB = generateShareToken(clinicId);

    expect(tokenA).not.toBe(tokenB);
    expect(extractClinicIdFromToken(tokenA)).toBe(clinicId);
    expect(extractClinicIdFromToken('bare-random-token-without-clinic-prefix-12345')).toBeNull();

    const hashA = await hashShareToken(tokenA);
    const hashB = await hashShareToken(tokenB);
    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
    expect(hashA).not.toBe(hashB);
    expect(await hashShareToken(tokenA)).toBe(hashA);
  });

  it('hashes 4-digit PINs with salted PBKDF2-SHA256 and verifies in constant time', async () => {
    const h1 = await hashPin('4821');
    const h2 = await hashPin('4821');

    // Different random salts produce different hashes for the same PIN.
    expect(h1).not.toBe(h2);
    expect(h1.startsWith('pbkdf2_sha256$')).toBe(true);

    expect(await verifyPin('4821', h1)).toBe(true);
    expect(await verifyPin('4821', h2)).toBe(true);
    expect(await verifyPin('4820', h1)).toBe(false);
    expect(await verifyPin('0000', h1)).toBe(false);
    expect(await verifyPin('4821', 'malformed-hash')).toBe(false);
  });

  it('derives default 4-digit PIN from last 4 digits of registered phone', () => {
    expect(deriveDefaultPinFromPhone('+919876543210')).toBe('3210');
    expect(deriveDefaultPinFromPhone('+91 98765-41978')).toBe('1978');
    expect(deriveDefaultPinFromPhone('123')).toBeNull();
  });

  it('builds a strictly neutral wa.me link with ZERO PHI (no patient name, diagnosis, drugs, or PIN)', () => {
    const url = buildWhatsAppShareUrl(
      '+919000012345',
      'https://rx.clinicos.test/p/rx/11111111222233334444555555555555.opaqueToken12345678901234',
      'Arogya Care Clinic',
    );
    expect(url.startsWith('https://wa.me/919000012345?text=')).toBe(true);
    const parsed = new URL(url);
    const text = parsed.searchParams.get('text') ?? '';

    expect(text).toContain('Arogya Care Clinic');
    expect(text).toContain('https://rx.clinicos.test/p/rx/');
    // Verify strictly neutral phrasing — no clinical PHI or PIN hints leaked.
    expect(text).toBe(
      'Your prescription from Arogya Care Clinic is ready. View & download: https://rx.clinicos.test/p/rx/11111111222233334444555555555555.opaqueToken12345678901234',
    );
    expect(text.toLowerCase()).not.toContain('pin');
    expect(text.toLowerCase()).not.toContain('paracetamol');
    expect(text.toLowerCase()).not.toContain('fever');
  });

  it('enforces brute-force lockout after 5 wrong PINs, 30-day token expiry, and zero PHI on /meta', async () => {
    const pinHash = await hashPin('1978');
    const token = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.AbCdEfGhIjKlMnOpQrStUvWxYz012345';
    const tokenHash = await hashShareToken(token);

    let now = Date.parse('2026-12-20T10:00:00.000Z');
    const state = {
      failedAttempts: 0,
      lockedUntil: null as string | null,
      expiresAt: new Date(now + DEFAULT_SHARE_EXPIRY_DAYS * 86_400_000).toISOString(),
    };

    // Fake patient DB that simulates lookup_rx_share_token, begin_rx_share_attempt and
    // record_rx_share_attempt(hash, true).
    const fakePatientDb = {
      execute: async (query: { queryChunks?: unknown[] }) => {
        const raw = JSON.stringify(query);
        if (raw.includes('lookup_rx_share_token')) {
          if (!raw.includes(tokenHash)) return [];
          return [
            {
              id: '00000000-0000-4000-8000-000000000001',
              clinic_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
              prescription_id: '00000000-0000-4000-8000-000000000002',
              patient_id: '00000000-0000-4000-8000-000000000003',
              pin_hash: pinHash,
              pdf_storage_key:
                'clinics/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/rx/00000000-0000-4000-8000-000000000002/v1.pdf',
              language: 'en',
              clinic_name: 'Arogya Care Clinic',
              doctor_meta: {
                name: 'Dr. Synthetic',
                qualifications: ['MBBS'],
                registration_number: 'TEST-12345',
                council: 'Test Council',
              },
              failed_attempts: state.failedAttempts,
              locked_until: state.lockedUntil,
              expires_at: state.expiresAt,
              created_at: '2026-12-20T10:00:00.000Z',
              last_accessed_at: null,
              prescription_version: 1,
              structured_rx: {
                chief_complaints: [],
                diagnosis: [
                  {
                    text: 'Viral Fever',
                    certainty: 'provisional',
                    source_quote: null,
                    confidence: null,
                  },
                ],
                medications: [
                  {
                    brand: 'Dolo 650',
                    generic_salt: 'Paracetamol 650 mg',
                    dose: '1 tablet',
                    frequency: '1-1-1',
                    duration: { value: 5, unit: 'days' },
                    route: 'oral',
                    instructions: 'after food',
                    source_quote: null,
                    confidence: null,
                  },
                ],
                investigations: [],
                advice: [],
                prior_meds_mentioned_not_prescribed: [],
                follow_up: null,
                audio_quality: null,
              },
              approved_at: '2026-12-20T09:55:00.000Z',
              patient_full_name: 'Synthetic Patient SecretName',
              patient_age_years: 42,
              patient_sex: 'male',
            },
          ];
        }
        if (raw.includes('begin_rx_share_attempt')) {
          const allowed = !state.lockedUntil || Date.parse(state.lockedUntil) <= now;
          if (allowed) {
            state.failedAttempts = state.lockedUntil ? 1 : state.failedAttempts + 1;
            state.lockedUntil =
              state.failedAttempts >= MAX_PIN_ATTEMPTS
                ? new Date(now + PIN_LOCK_MINUTES * 60_000).toISOString()
                : null;
          }
          return [
            { allowed, failed_attempts: state.failedAttempts, locked_until: state.lockedUntil },
          ];
        }
        if (raw.includes('record_rx_share_attempt')) {
          state.failedAttempts = 0;
          state.lockedUntil = null;
          return [];
        }
        return [];
      },
    };

    const app = new Hono<{ Variables: SettingsRouteVariables }>();
    app.use('/api/*', async (c, next) => {
      c.set('dbs', {
        control: { db: fakePatientDb, sql: {} } as never,
        clinicDb: {
          getClinicDb: async () => fakePatientDb,
        } as never,
        getDefaultPatientDb: () => fakePatientDb as never,
      });
      await next();
    });
    registerRxShareRoutes(app, { now: () => now });

    // 1. Unauthenticated /meta returns ONLY non-PHI fields.
    const metaRes = await app.request(`/api/public/rx/${token}/meta`);
    expect(metaRes.status).toBe(200);
    const metaText = await metaRes.text();
    expect(metaText).not.toContain('Synthetic Patient SecretName');
    expect(metaText).not.toContain('Dolo 650');
    expect(metaText).not.toContain('Paracetamol');
    expect(metaText).not.toContain('Viral Fever');
    expect(JSON.parse(metaText)).toEqual({
      ok: true,
      clinicName: 'Arogya Care Clinic',
      expired: false,
      lockedUntil: null,
      language: 'en',
    });

    // 2. 4 wrong PINs return 401 with decrementing attemptsRemaining; 5th locks for 15 minutes.
    for (let i = 1; i <= 4; i++) {
      const res = await app.request(`/api/public/rx/${token}/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pin: '0000' }),
      });
      expect(res.status).toBe(401);
      const body = (await res.json()) as { code: string; attemptsRemaining: number };
      expect(body.code).toBe('INVALID_PIN');
      expect(body.attemptsRemaining).toBe(MAX_PIN_ATTEMPTS - i);
    }

    const fifthRes = await app.request(`/api/public/rx/${token}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: '0000' }),
    });
    expect(fifthRes.status).toBe(429);
    const fifthBody = (await fifthRes.json()) as { code: string; lockedUntil: string };
    expect(fifthBody.code).toBe('PIN_LOCKED');
    expect(fifthBody.lockedUntil).toBeTruthy();

    // Even the correct PIN is rejected while locked.
    const lockedCorrectRes = await app.request(`/api/public/rx/${token}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: '1978' }),
    });
    expect(lockedCorrectRes.status).toBe(429);

    // After 15 minutes, the correct PIN succeeds.
    now += PIN_LOCK_MINUTES * 60_000 + 1_000;
    const okRes = await app.request(`/api/public/rx/${token}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: '1978' }),
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as {
      ok: boolean;
      prescription: { patient: { fullName: string } };
    };
    expect(okBody.ok).toBe(true);
    expect(okBody.prescription.patient.fullName).toBe('Synthetic Patient SecretName');

    // 3. After 30 days, token expires with 410 TOKEN_EXPIRED.
    now = Date.parse(state.expiresAt) + 1_000;
    const expiredMeta = await app.request(`/api/public/rx/${token}/meta`);
    expect(((await expiredMeta.json()) as { expired: boolean }).expired).toBe(true);

    const expiredVerify = await app.request(`/api/public/rx/${token}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: '1978' }),
    });
    expect(expiredVerify.status).toBe(410);
    expect(((await expiredVerify.json()) as { code: string }).code).toBe('TOKEN_EXPIRED');
  });

  it('refuses an address chosen by the browser, and any sharing without PUBLIC_ORIGIN (T-134)', async () => {
    const app = new Hono<{ Variables: SettingsRouteVariables }>();
    app.use('/api/*', async (c, next) => {
      c.set('session', {
        user: { id: '00000000-0000-4000-8000-0000000000d1' },
        activeClinicId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        activeRole: 'receptionist',
      } as never);
      c.set('storage', { kind: 'memory' } as never);
      c.set('dbs', {
        control: { db: {} } as never,
        clinicDb: {} as never,
        getDefaultPatientDb: () => ({}) as never,
      });
      await next();
    });
    registerRxShareRoutes(app);

    const share = async (body: object, env: Record<string, string>) => {
      const res = await app.request(
        '/api/rx/00000000-0000-4000-8000-000000000002/share',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ pdfBase64: 'JVBERi0xLjQK', ...body }),
        },
        env,
      );
      return { status: res.status, body: (await res.json()) as { code: string; error: string } };
    };
    const chosen = await share(
      { publicOrigin: 'https://elsewhere.test' },
      { PUBLIC_ORIGIN: 'https://public.clinicos.test' },
    );
    expect(chosen.status).toBe(400);
    expect(chosen.body.code).toBe('VALIDATION_ERROR');

    for (const env of [{}, { PUBLIC_ORIGIN: '' }, { PUBLIC_ORIGIN: 'http://public.test' }]) {
      const refused = await share({}, env as Record<string, string>);
      expect(refused.status).toBe(503);
      expect(refused.body.error).toBe(
        'Links can’t be sent yet, because the patient website’s address is not set up.',
      );
    }
  });

  it('reads the public site address: https, or http on this machine only', () => {
    expect(publicSiteOrigin(' https://public.clinicos.test/p/ ')).toBe(
      'https://public.clinicos.test',
    );
    expect(publicSiteOrigin('http://localhost:5175')).toBe('http://localhost:5175');
    for (const bad of [undefined, '', 'public.test', 'http://public.test', 'javascript:alert(1)']) {
      expect(publicSiteOrigin(bad)).toBeNull();
    }
  });
});
