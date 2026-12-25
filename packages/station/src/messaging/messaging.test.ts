import { CONSENT_NOTICES } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import { createMetaCloudWhatsAppProvider, type SendOutcome } from '../integrations/whatsapp';
import { IntegrationRegistry, type RuntimeIntegrationsSnapshot } from '../integrations/registry';
import {
  buildMessage,
  deliveryWords,
  MESSAGE_KINDS,
  parseWebhook,
  readReply,
  sameSecret,
  TEMPLATES,
  verifySignature,
} from './index';

const bytes = (text: string) => new Uint8Array(new TextEncoder().encode(text));

async function sign(secret: string, body: Uint8Array<ArrayBuffer>): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    bytes(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, body));
  return `sha256=${[...mac].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

describe('the words of a message', () => {
  it('holds the clinic, the date and the time, and nothing else', () => {
    expect(
      buildMessage({
        kind: 'appointment_reminder',
        language: 'en',
        clinicName: ' Asha\n  Clinic ',
        details: { date: '2026-12-28', time: '16:30' },
      }),
    ).toEqual({
      name: 'soma_appointment_reminder',
      language: 'en',
      body: ['Asha Clinic', '28 December 2026', '4:30 pm'],
    });
    const hi = buildMessage({
      kind: 'appointment_reminder',
      language: 'hi',
      clinicName: 'Asha Clinic',
      details: { date: '2026-12-28', time: '09:05' },
    });
    expect(hi.body[1]).toMatch(/28 दिसंबर 2026/);
    expect(hi.body[2]).toBe('सुबह 9:05 बजे');
    expect(
      buildMessage({ kind: 'rx_ready', language: 'en', clinicName: 'A', linkToken: 'tok' }),
    ).toMatchObject({ body: ['A'], buttonSuffix: 'tok' });
    expect(() => buildMessage({ kind: 'rx_ready', language: 'en', clinicName: 'A' })).toThrow();
    expect(() =>
      buildMessage({ kind: 'followup_reminder', language: 'en', clinicName: 'A' }),
    ).toThrow();
  });

  it('has templates that Meta accepts: every blank used, none at an edge, a STOP line', () => {
    for (const kind of MESSAGE_KINDS) {
      const t = TEMPLATES[kind];
      for (const text of Object.values(t.text)) {
        expect(text.body.match(/\{\{\d\}\}/g)).toEqual(t.blanks.map((_, i) => `{{${i + 1}}}`));
        expect(text.body).not.toMatch(/^\{\{|\}\}$/);
        expect(text.footer.length).toBeLessThanOrEqual(60);
        expect((text.button ?? '').length).toBeLessThanOrEqual(25);
      }
      expect(t.text.en.footer).toContain('STOP');
      expect(t.text.hi.footer).toContain('बंद');
    }
  });

  it('tells staff the state in words, never as a code', () => {
    expect(deliveryWords({ state: 'read', reason: null })).toBe('Read');
    expect(deliveryWords({ state: 'failed', reason: 'not_on_whatsapp' })).toBe(
      'Not sent: this number may not be on WhatsApp',
    );
    expect(deliveryWords({ state: 'failed', reason: 'payment_problem' })).toBe(
      'Not sent: WhatsApp did not accept it',
    );
  });
});

describe('sending through Meta', () => {
  const message = { name: 't', language: 'hi' as const, body: ['Asha'], buttonSuffix: 'tok' };
  const send = (
    answer: () => Response | Promise<Response>,
    allowedNumbers: string[] | null = ['+919000011111'],
    calls: RequestInit[] = [],
  ): Promise<SendOutcome> | undefined =>
    createMetaCloudWhatsAppProvider({
      phoneNumberId: '12345',
      accessToken: 'secret-token',
      allowedNumbers,
      fetch: (_url, init) => {
        calls.push(init ?? {});
        return Promise.resolve().then(answer);
      },
    }).sendTemplate?.('+919000011111', message, 'our-id');
  const error = (status: number, code: number) => () =>
    Response.json({ error: { code, message: 'to +919000011111' } }, { status });

  it('sends the template with our id, and refuses a number that is not on the test list', async () => {
    const calls: RequestInit[] = [];
    const ok = () => Response.json({ messages: [{ id: 'wamid.1' }] });
    expect(await send(ok, undefined, calls)).toEqual({ ok: true, messageId: 'wamid.1' });
    expect(JSON.parse(String(calls[0]?.body))).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '919000011111',
      type: 'template',
      template: {
        name: 't',
        language: { code: 'hi' },
        components: [
          { type: 'body', parameters: [{ type: 'text', text: 'Asha' }] },
          {
            type: 'button',
            sub_type: 'url',
            index: '0',
            parameters: [{ type: 'text', text: 'tok' }],
          },
        ],
      },
      biz_opaque_callback_data: 'our-id',
    });
    expect(await send(ok, [], calls)).toEqual({
      ok: false,
      reason: 'test_number_only',
      retry: false,
    });
    expect(calls).toHaveLength(1);
  });

  it('tries again only when Meta surely did not take it', async () => {
    const failed = (reason: string, retry = false) => ({ ok: false, reason, retry });
    expect(await send(error(429, 130429))).toEqual(failed('busy', true));
    expect(await send(error(400, 131056))).toEqual(failed('busy', true));
    expect(await send(error(400, 131026))).toEqual(failed('not_on_whatsapp'));
    expect(await send(error(404, 132001))).toEqual(failed('template_problem'));
    expect(await send(error(401, 190))).toEqual(failed('account_problem'));
    expect(await send(error(500, 131000))).toEqual(failed('unknown'));
    expect(await send(() => new Response('<html>', { status: 502 }))).toEqual(failed('unknown'));
    expect(await send(() => Promise.reject(new Error('+919000011111')))).toEqual(failed('unknown'));
    expect(await send(() => Response.json({}))).toEqual(failed('unknown'));
  });

  it('is refused with real data, also from the environment', async () => {
    const registry = new IntegrationRegistry();
    const real: RuntimeIntegrationsSnapshot = {
      data_mode: 'real',
      settings_version: 1,
      configs: ['x'].map(() => ({
        kind: 'whatsapp' as const,
        provider_id: 'meta_cloud',
        enabled: true,
        settings: { phoneNumberId: '12345' },
        secret_enc: null,
        version: 1,
      })),
    };
    await expect(registry.resolveWhatsAppProvider({}, real)).rejects.toThrow('real mode');
    const env = { WA_PHONE_NUMBER_ID: '12345', WA_ACCESS_TOKEN: 't' };
    await expect(registry.resolveWhatsAppProvider(env, { ...real, configs: [] })).rejects.toThrow(
      'real mode',
    );
  });

  it('sends with real data only for the version that was allowed and a consent text that says so', async () => {
    const snapshot = (allowed: number | null): RuntimeIntegrationsSnapshot => ({
      data_mode: 'real',
      settings_version: 1,
      whatsapp_real_version: allowed,
      configs: [
        {
          kind: 'whatsapp',
          provider_id: 'meta_cloud',
          enabled: true,
          settings: { phoneNumberId: '12345' },
          secret_enc: null,
          version: 7,
        },
      ],
    });
    const resolve = (allowed: number | null, notices = CONSENT_NOTICES) =>
      new IntegrationRegistry().resolveWhatsAppProvider({}, snapshot(allowed), { notices });
    expect((await resolve(7)).provider.kind).toBe('meta_cloud');
    await expect(resolve(6)).rejects.toThrow('real mode');
    await expect(resolve(null)).rejects.toThrow('real mode');
    const without = {
      ...CONSENT_NOTICES,
      en: { ...CONSENT_NOTICES.en, whatsapp_rx: 'Messages are never handled outside India.' },
    };
    await expect(resolve(7, without)).rejects.toThrow('real mode');
  });
});

describe('Meta’s callback', () => {
  it('accepts only the exact bytes signed with the app secret', async () => {
    const body = bytes('{"a":1}');
    const good = await sign('app-secret', body);
    expect(await verifySignature('app-secret', body, good)).toBe(true);
    expect(await verifySignature('app-secret', bytes('{"a":2}'), good)).toBe(false);
    expect(await verifySignature('other', body, good)).toBe(false);
    for (const bad of [undefined, '', 'sha256=', good.slice(0, -2), good.replace('256', '1')]) {
      expect(await verifySignature('app-secret', body, bad)).toBe(false);
    }
    expect(await sameSecret('abc', 'abc')).toBe(true);
    expect(await sameSecret('', 'abc')).toBe(false);
    expect(await sameSecret('abcd', 'abc')).toBe(false);
  });

  it('reads STOP and START in English and Hindi, and nothing into other texts', () => {
    for (const t of ['STOP', ' stop. ', 'Stop messages please', 'बंद', 'बंद करो', 'unsubscribe']) {
      expect(readReply(t), t).toBe(true);
    }
    for (const t of ['START', 'शुरू']) expect(readReply(t), t).toBe(false);
    for (const t of ['', 'ok', 'Please do not stop', 'when does it start', 'thanks']) {
      expect(readReply(t), t).toBeNull();
    }
  });

  it('keeps only what is meant for our number and drops the rest', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const change = (phone_number_id: string, value: object) => ({
      field: 'messages',
      value: { metadata: { phone_number_id }, ...value },
    });
    const parsed = parseWebhook(
      {
        entry: [
          {
            changes: [
              change('12345', {
                statuses: [
                  { id: 'wamid.1', status: 'read', biz_opaque_callback_data: id },
                  {
                    id: 'wamid.2',
                    status: 'failed',
                    recipient_user_id: 'IN.77',
                    biz_opaque_callback_data: 'x',
                    errors: [{ code: 131026, title: '+919000011111' }],
                  },
                  { id: 'wamid.3', status: 'warning' },
                  null,
                ],
                messages: [
                  { from: '919000011111', timestamp: '1766570000', text: { body: 'stop' } },
                  { from_user_id: 'IN.77', timestamp: '1766570000', text: { body: 'START' } },
                  {
                    from: '919000011111',
                    timestamp: '1766570000',
                    text: { body: 'my knee hurts' },
                  },
                  { timestamp: '1766570000', text: { body: 'stop' } },
                  { from: '919000011111', text: { body: 'stop' } },
                ],
              }),
              change('99999', { statuses: [{ id: 'wamid.9', status: 'sent' }] }),
            ],
          },
        ],
      },
      '12345',
    );
    const at = new Date(1766570000 * 1000);
    expect(parsed).toEqual({
      statuses: [
        { providerMessageId: 'wamid.1', messageId: id, status: 'read', reason: null, userId: null },
        {
          providerMessageId: 'wamid.2',
          messageId: null,
          status: 'failed',
          reason: 'not_on_whatsapp',
          userId: 'IN.77',
        },
      ],
      replies: [
        { phone: '+919000011111', userId: null, stop: true, at },
        { phone: null, userId: 'IN.77', stop: false, at },
      ],
    });
    for (const junk of [null, 1, 'x', [], { entry: 1 }, { entry: [{ changes: [1] }] }]) {
      expect(parseWebhook(junk, '12345')).toEqual({ statuses: [], replies: [] });
    }
  });
});
