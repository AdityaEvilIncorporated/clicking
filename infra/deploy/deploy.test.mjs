// node --test infra/deploy/
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  checkHyperdrives,
  HYPERDRIVES,
  hyperdriveBindings,
  hyperdriveProblem,
  readApiConfig,
  withBindings,
} from './api-config.mjs';
import { bucketProblems, checkFilesBucket } from './check-files-bucket.mjs';
import { pagesConfig, PROXY, RAZORPAY_RELAY, SERVER_PROXY } from './pages-site.mjs';

const ids = Object.fromEntries(HYPERDRIVES.map((h) => [h.id, `id-${h.binding}`]));
const good = (h) => ({ caching: { disabled: true }, origin: { user: h.user, database: h.db } });
const reply = (result, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => ({ success: status < 400, result }),
});

describe('Hyperdrive bindings at deploy time', () => {
  it('adds four bindings to one environment and changes nothing else', () => {
    const before = readApiConfig();
    const after = withBindings(before, 'preview', hyperdriveBindings(ids));
    assert.deepEqual(after.env.preview.hyperdrive[0], {
      binding: 'HD_CONTROL',
      id: 'id-HD_CONTROL',
    });
    assert.equal(after.env.preview.hyperdrive.length, 4);
    delete after.env.preview.hyperdrive;
    assert.deepEqual(after, before);
    assert.throws(() => withBindings(before, 'nope', []), /no environment/);
  });

  it('accepts no ids, refuses some, and never binds the migration owner', () => {
    assert.equal(hyperdriveBindings({}), null);
    assert.throws(
      () => hyperdriveBindings({ ...ids, HYPERDRIVE_AUTH_ID: ' ' }),
      /Missing: HYPERDRIVE_AUTH_ID/,
    );
    assert.equal(
      HYPERDRIVES.some((h) => /owner|postgres/.test(h.user)),
      false,
    );
  });

  it('refuses a configuration with caching, or another role or database', async () => {
    const h = HYPERDRIVES[0];
    assert.equal(hyperdriveProblem(h, good(h)), null);
    assert.match(hyperdriveProblem(h, { ...good(h), caching: {} }), /caching is on/);
    assert.match(hyperdriveProblem(h, { ...good(h), caching: undefined }), /caching is on/);
    assert.match(
      hyperdriveProblem(h, { ...good(h), origin: { user: 'soma_owner', database: h.db } }),
      /role/,
    );
    assert.match(
      hyperdriveProblem(h, { ...good(h), origin: { user: h.user, database: 'x' } }),
      /database/,
    );
    const byId = (url) => HYPERDRIVES.find((x) => url.endsWith(`/id-${x.binding}`));
    await checkHyperdrives(ids, async (url) => reply(good(byId(url))));
    await assert.rejects(
      checkHyperdrives(ids, async () => reply(null, 403)),
      /Hyperdrive: Read/,
    );
  });
});

describe('files bucket', () => {
  const ok = { location: 'ASIA-SOUTH1', softDeletePolicy: { retentionDurationSeconds: '0' } };
  it('accepts a Mumbai bucket that really deletes', () => {
    assert.deepEqual(bucketProblems(ok), []);
    assert.deepEqual(bucketProblems({ ...ok, versioning: { enabled: false } }), []);
  });
  it('refuses soft delete, versioning, holds and any other place', () => {
    const refused = (change, reason) =>
      assert.match(bucketProblems({ ...ok, ...change }).join(), reason);
    refused({ softDeletePolicy: { retentionDurationSeconds: '604800' } }, /soft delete/);
    refused({ softDeletePolicy: undefined }, /soft delete/);
    refused({ versioning: { enabled: true } }, /versioning/);
    refused({ retentionPolicy: { retentionPeriod: '1' } }, /retention/);
    refused({ defaultEventBasedHold: true }, /hold/);
    refused({ location: 'US' }, /ASIA-SOUTH1/);
    refused({ location: 'ASIA' }, /ASIA-SOUTH1/);
  });
  it('signs in with the key and never repeats it in an error', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const private_key = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const key = JSON.stringify({ client_email: 'x@example.test', private_key });
    const google = async (url) =>
      url.includes('oauth2')
        ? { ok: true, json: async () => ({ access_token: 't' }) }
        : { ok: true, json: async () => ok };
    assert.deepEqual(await checkFilesBucket('b', key, google), []);
    await assert.rejects(
      checkFilesBucket('b', 'SECRET{', google),
      (e) => !e.message.includes('SECRET'),
    );
    await assert.rejects(
      checkFilesBucket('b', key, async () => ({ ok: false, status: 401 })),
      /401/,
    );
  });
});

describe('sites', () => {
  it('binds only previews to the preview Worker', () => {
    const c = pagesConfig('clinic-os-web', 'clinic-os-api-preview');
    assert.equal(c.services, undefined);
    assert.equal(c.env.preview.services[0].service, 'clinic-os-api-preview');
    assert.equal(
      pagesConfig('clinic-os-web', 'clinic-os-api').services[0].service,
      'clinic-os-api',
    );
  });
  it('sends /api to the Worker with address, method, headers and body unchanged', async () => {
    const { onRequest } = await import(`data:text/javascript,${encodeURIComponent(PROXY)}`);
    const seen = [];
    const env = { API: { fetch: async (r) => (seen.push(r), new Response('{}')) } };
    const request = new Request('https://site.test/api/auth/x?y=1', {
      method: 'POST',
      headers: { cookie: 'a=b' },
      body: 'hello',
    });
    await onRequest({ request, env });
    assert.equal(seen[0], request);
    await onRequest({ request: new Request('https://site.test/api/health'), env });
    assert.equal(seen[1].url, 'https://site.test/health');
  });
  it('sends /api to our own server with the key, the site and the visitor', async (t) => {
    const c = pagesConfig('clinic-os-web', 'https://api.example.test/');
    assert.deepEqual([c.vars.API_ORIGIN, c.services], ['https://api.example.test', undefined]);
    const { onRequest } = await import(`data:text/javascript,${encodeURIComponent(SERVER_PROXY)}`);
    const seen = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      seen.push(new Request(url, { ...init, duplex: 'half' }));
      return new Response('{}');
    });
    const env = { API_ORIGIN: c.vars.API_ORIGIN, API_PROXY_KEY: 'secret' };
    await onRequest({
      env,
      request: new Request('https://site.test/api/auth/x?y=1', {
        method: 'POST',
        body: 'hello',
        headers: {
          cookie: 'a=b',
          'cf-connecting-ip': '192.0.2.7',
          // A visitor can't choose what the server is told.
          'x-soma-visitor-ip': '10.0.0.1',
          'x-soma-site': 'https://evil.test',
        },
      }),
    });
    const [r] = seen;
    assert.equal(r.url, 'https://api.example.test/api/auth/x?y=1');
    assert.equal(await r.text(), 'hello');
    assert.deepEqual(
      ['cookie', 'x-soma-proxy-key', 'x-soma-site', 'x-soma-visitor-ip'].map((h) =>
        r.headers.get(h),
      ),
      ['a=b', 'secret', 'https://site.test', '192.0.2.7'],
    );
    await onRequest({ env, request: new Request('https://site.test/api/health') });
    assert.equal(seen[1].url, 'https://api.example.test/health');
    t.mock.method(globalThis, 'fetch', async () => {
      throw new Error('down');
    });
    const down = await onRequest({ env, request: new Request('https://site.test/api/x') });
    assert.equal(down.status, 502);
  });

  it('passes the server’s calls on to Razorpay, and nobody else’s', async (t) => {
    const { onRequest } = await import(
      `data:text/javascript,${encodeURIComponent(RAZORPAY_RELAY)}`
    );
    const seen = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      seen.push(new Request(url, init));
      return Response.json({ id: 1 }, { status: 401, headers: { 'set-cookie': 'a=b' } });
    });
    const env = { API_PROXY_KEY: 'secret' };
    const call = (path, headers, body) =>
      onRequest({
        env,
        request: new Request(`https://site.test/relay/razorpay/${path}`, {
          headers,
          ...(body ? { method: 'POST', body } : {}),
        }),
      });
    for (const headers of [{}, { 'x-soma-proxy-key': 'wrong' }]) {
      assert.equal((await call('orders', headers)).status, 403);
    }
    const open = await onRequest({
      env: {},
      request: new Request('https://site.test/relay/razorpay/orders'),
    });
    assert.deepEqual([open.status, seen.length], [403, 0]);

    const key = { 'x-soma-proxy-key': 'secret', authorization: 'Basic x', cookie: 'a=b' };
    const answer = await call('orders?receipt=1', key, '{"a":1}');
    assert.equal(answer.status, 401);
    assert.equal(answer.headers.get('x-soma-relay'), 'razorpay');
    assert.equal(answer.headers.get('set-cookie'), null);
    const [r] = seen;
    assert.deepEqual(
      [r.method, r.url, await r.text()],
      ['POST', 'https://api.razorpay.com/v1/orders?receipt=1', '{"a":1}'],
    );
    assert.deepEqual(
      ['authorization', 'x-soma-proxy-key', 'cookie'].map((h) => r.headers.get(h)),
      ['Basic x', null, null],
    );

    t.mock.method(globalThis, 'fetch', async () => {
      throw new Error('down');
    });
    const down = await call('orders', key);
    assert.deepEqual([down.status, down.headers.get('x-soma-relay')], [502, null]);
  });
});

describe('page rules of the three sites (T-059)', () => {
  const read = (path) => readFileSync(new URL(`../../apps/${path}`, import.meta.url), 'utf8');
  const allRules = (site) => {
    const out = new Map();
    let current = null;
    for (const line of read(`${site}/public/_headers`).split('\n')) {
      if (!line.trim() || line.startsWith('#')) continue;
      // Cloudflare ignores a line over 2,000 characters.
      assert.ok(line.length < 2000);
      if (!line.startsWith(' ')) {
        current = [];
        out.set(line.trim(), current);
      } else {
        assert.ok(current);
        current.push(line);
      }
    }
    return out;
  };
  const rules = (site) => {
    const lines = allRules(site).get('/*');
    assert.ok(lines);
    return Object.fromEntries(
      lines.map((line) => {
        const [, name, value] = /^ {2}([\w-]+): (.+)$/.exec(line);
        return [name, value];
      }),
    );
  };

  for (const site of ['web', 'admin', 'public']) {
    it(`${site}: no inline scripts, no outside hosts, no frames`, () => {
      const r = rules(site);
      const csp = Object.fromEntries(
        r['Content-Security-Policy'].split('; ').map((d) => {
          const [name, ...sources] = d.split(' ');
          return [name, sources];
        }),
      );
      assert.deepEqual(csp['default-src'], ["'none'"]);
      assert.deepEqual(csp['frame-ancestors'], ["'none'"]);
      assert.deepEqual(csp['object-src'], ["'none'"]);
      assert.deepEqual(csp['base-uri'], ["'none'"]);
      const extra = site === 'web' ? ["'wasm-unsafe-eval'", 'blob:'] : [];
      assert.deepEqual(csp['script-src'], ["'self'", ...extra]);
      for (const source of Object.values(csp).flat()) {
        assert.match(source, /^('self'|'none'|'unsafe-inline'|'wasm-unsafe-eval'|blob:|data:)$/);
      }
      assert.equal(r['X-Content-Type-Options'], 'nosniff');
      assert.equal(r['X-Frame-Options'], 'DENY');
      assert.equal(r['Referrer-Policy'], 'same-origin');
      assert.match(r['Strict-Transport-Security'], /^max-age=31536000/);
      const microphone = site === 'web' ? 'microphone=(self)' : 'microphone=()';
      assert.ok(r['Permissions-Policy'].split(', ').includes(microphone));
      // The rules would stop these.
      assert.doesNotMatch(read(`${site}/index.html`), /<script(?![^>]*\bsrc=)|\son\w+=|https?:/);
    });
  }

  it('public /p/embed/book/* relaxes framing only and keeps strict script/source CSP', () => {
    const embedLines = allRules('public').get('/p/embed/book/*');
    assert.ok(embedLines);
    assert.ok(embedLines.includes('  ! X-Frame-Options'));
    const cspLine = embedLines.find((l) => l.startsWith('  Content-Security-Policy: '));
    assert.ok(cspLine);
    const csp = Object.fromEntries(
      cspLine
        .slice('  Content-Security-Policy: '.length)
        .split('; ')
        .map((d) => {
          const [name, ...sources] = d.split(' ');
          return [name, sources];
        }),
    );
    assert.deepEqual(csp['default-src'], ["'none'"]);
    assert.deepEqual(csp['script-src'], ["'self'"]);
    assert.deepEqual(csp['object-src'], ["'none'"]);
    assert.deepEqual(csp['frame-ancestors'], [
      'https:',
      'http://localhost:*',
      'http://127.0.0.1:*',
    ]);
  });
});
