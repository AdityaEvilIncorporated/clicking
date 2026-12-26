import { describe, expect, it } from 'vitest';
import { canOpenAfterSignIn, landingPath, resolvePostSignInPath } from './post-sign-in-path';

describe('landingPath', () => {
  it('maps each role to its home page', () => {
    expect(landingPath('owner')).toBe('/overview');
    expect(landingPath('doctor')).toBe('/consult');
    expect(landingPath('receptionist')).toBe('/reception');
    expect(landingPath('nurse')).toBe('/reception');
  });
});

describe('resolvePostSignInPath', () => {
  describe('missing or auth/setup targets', () => {
    it.each([null, undefined, '', '   ', '/', '/login', '/login?x=1', '/onboarding'])(
      'falls back to role home for %j',
      (next) => {
        expect(resolvePostSignInPath(next, 'receptionist')).toBe('/reception');
        expect(resolvePostSignInPath(next, 'doctor')).toBe('/consult');
        expect(resolvePostSignInPath(next, 'owner')).toBe('/overview');
      },
    );
  });

  describe('unsafe external and non-path targets', () => {
    it.each([
      'https://evil.example/consult',
      'http://localhost:5173/reception',
      '//evil.example/reception',
      '/\\evil.example',
      'javascript:alert(1)',
      'consult',
      ' /consult',
      '/consult\n/evil',
      '/consult\r\n',
    ])('rejects %j and falls back to role home', (next) => {
      expect(resolvePostSignInPath(next, 'receptionist')).toBe('/reception');
      expect(resolvePostSignInPath(next, 'doctor')).toBe('/consult');
      expect(resolvePostSignInPath(next, 'owner')).toBe('/overview');
    });

    it('normalizes traversal before checking role access', () => {
      expect(resolvePostSignInPath('/patients/../consult', 'receptionist')).toBe('/reception');
      expect(resolvePostSignInPath('/patients/../overview', 'doctor')).toBe('/consult');
      expect(resolvePostSignInPath('/patients/../billing', 'doctor')).toBe('/consult');
    });
  });

  describe('receptionist', () => {
    it.each([
      '/reception',
      '/reception-queue',
      '/patients',
      '/patients/p-1?tab=rx',
      '/appointments',
      '/billing',
      '/fee-tally',
      '/qr-checkin',
      '/settings',
    ])('keeps allowed target %s', (next) => {
      expect(resolvePostSignInPath(next, 'receptionist')).toBe(next);
    });

    it.each([
      '/consult',
      '/consult/enc-1',
      '/consult?encounter=enc-1',
      '/ambient-scribe',
      '/quick-dictate',
      '/templates',
      '/templates-formulary',
      '/overview',
      '/docks',
    ])('redirects disallowed cross-role target %s to /reception', (next) => {
      expect(resolvePostSignInPath(next, 'receptionist')).toBe('/reception');
    });
  });

  describe('doctor', () => {
    it.each([
      '/consult',
      '/consult/enc-1',
      '/consult?encounter=enc-1',
      '/reception-queue',
      '/patients',
      '/patients/p-1',
      '/templates',
      '/templates-formulary',
      '/settings',
    ])('keeps allowed target %s', (next) => {
      expect(resolvePostSignInPath(next, 'doctor')).toBe(next);
    });

    it.each([
      '/billing',
      '/fee-tally',
      '/appointments',
      '/qr-checkin',
      '/reception',
      '/overview',
      '/docks',
    ])('redirects disallowed target %s to /consult when front desk is off', (next) => {
      expect(resolvePostSignInPath(next, 'doctor')).toBe('/consult');
    });

    it.each(['/billing', '/fee-tally', '/appointments', '/qr-checkin', '/reception'])(
      'keeps front-desk target %s when doctorsFrontDesk is on',
      (next) => {
        expect(resolvePostSignInPath(next, 'doctor', { doctorsFrontDesk: true })).toBe(next);
      },
    );

    it('still blocks owner-only targets when doctorsFrontDesk is on', () => {
      expect(resolvePostSignInPath('/overview', 'doctor', { doctorsFrontDesk: true })).toBe(
        '/consult',
      );
      expect(resolvePostSignInPath('/docks', 'doctor', { doctorsFrontDesk: true })).toBe(
        '/consult',
      );
    });
  });

  describe('owner', () => {
    it.each([
      '/overview',
      '/docks',
      '/consult',
      '/consult/enc-1',
      '/reception',
      '/reception-queue',
      '/patients',
      '/billing',
      '/fee-tally',
      '/appointments',
      '/qr-checkin',
      '/templates',
      '/settings',
    ])('keeps allowed target %s', (next) => {
      expect(resolvePostSignInPath(next, 'owner')).toBe(next);
    });
  });
});

describe('canOpenAfterSignIn', () => {
  it('checks exact root segment boundaries', () => {
    expect(canOpenAfterSignIn('/reception-queue', 'doctor')).toBe(true);
    expect(canOpenAfterSignIn('/reception', 'doctor')).toBe(false);
    expect(canOpenAfterSignIn('/reception/sub', 'doctor')).toBe(false);
    expect(canOpenAfterSignIn('/overview', 'owner')).toBe(true);
    expect(canOpenAfterSignIn('/overview', 'receptionist')).toBe(false);
  });
});

describe('nurse and normalized double-slash safety', () => {
  it('blocks owner-only routes for nurse and rejects /patients/..//evil.example', () => {
    expect(resolvePostSignInPath('/overview', 'nurse')).toBe('/reception');
    expect(resolvePostSignInPath('/docks', 'nurse')).toBe('/reception');
    expect(resolvePostSignInPath('/reception', 'nurse')).toBe('/reception');
    expect(resolvePostSignInPath('/consult', 'nurse')).toBe('/consult');
    expect(resolvePostSignInPath('/patients/..//evil.example', 'receptionist')).toBe('/reception');
  });
});

describe('lab technician routing (T-155)', () => {
  it('lands on /lab-lite and allows only /lab-lite and /settings', () => {
    expect(landingPath('lab')).toBe('/lab-lite');
    expect(resolvePostSignInPath('/lab-lite', 'lab')).toBe('/lab-lite');
    expect(resolvePostSignInPath('/settings', 'lab')).toBe('/settings');
    for (const blocked of ['/consult', '/reception', '/patients', '/overview', '/billing']) {
      expect(canOpenAfterSignIn(blocked, 'lab')).toBe(false);
      expect(resolvePostSignInPath(blocked, 'lab')).toBe('/lab-lite');
    }
  });
});
