import { describe, expect, it } from 'vitest';
import { inviteMail, plainName } from './invite-email';

const base = {
  to: 'desk@example.test',
  name: 'Test Desk',
  role: 'receptionist',
  clinic: 'Test Clinic',
  sender: 'Test Owner',
  from: 'clinic',
  signInAt: 'https://clinic.example.test',
  added: false,
} as const;

/** What mail programs turn into a link: a scheme, or a dot or @ between two characters. */
const LINKS = /:\/\/|\S@\S|[^\s.][.][^\s.]/;

describe('names in an invitation', () => {
  it.each([
    ['http://evil.example/pay', 'http: evil. example/pay'],
    ['www.evil.example', 'www. evil. example'],
    ['ｅｖｉｌ．ｅｘａｍｐｌｅ', 'evil. example'],
    ['evil。example', 'evil. example'],
    ['evil\u200b.example', 'evil. example'],
    ['Test\r\nBcc: x@evil.example', 'Test Bcc: x at evil. example'],
    ['Test\u2028Clinic\u202egnp', 'Test Clinicgnp'],
    ['Dr.Rao Clinic', 'Dr. Rao Clinic'],
    ['Care @ Home 24/7', 'Care at Home 24/7'],
    ['टेस्ट क्लिनिक', 'टेस्ट क्लिनिक'],
  ])('%j becomes plain text', (raw, plain) => {
    expect(plainName(raw)).toBe(plain);
    expect(plainName(raw)).not.toMatch(LINKS);
  });

  it('cannot change the subject or add a line or a link', () => {
    const bad = 'Win\r\nBcc: a@evil.example\nhttps://evil.example';
    const mail = inviteMail({ ...base, clinic: bad, name: bad, sender: bad });
    const good = inviteMail(base);
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.subject).not.toMatch(LINKS);
    expect(mail.text.split('\n')).toHaveLength(good.text.split('\n').length);
    const rest = mail.text.replace(base.signInAt, '').replace(base.to, '');
    expect(rest).not.toMatch(LINKS);
  });
});

describe('the invitation email', () => {
  it('says who, which clinic, the role, where to sign in and with which address', () => {
    expect(inviteMail(base)).toEqual({
      to: 'desk@example.test',
      subject: 'You are invited to Test Clinic on Soma by AnAtom',
      text: [
        'Hello Test Desk,',
        '',
        'Test Owner invited you to join Test Clinic as a receptionist. The clinic uses Soma by AnAtom.',
        '',
        'Sign in at: https://clinic.example.test',
        'Use this email address: desk@example.test',
        '',
        'You will get a code by email each time you sign in. Never give that code to anyone.',
        'If you did not expect this email, you can ignore it.',
      ].join('\n'),
    });
  });

  it('tells someone with an account that they were added', () => {
    const mail = inviteMail({ ...base, added: true, role: 'owner' });
    expect(mail.subject).toBe('You were added to Test Clinic on Soma by AnAtom');
    expect(mail.text).toContain('Test Owner added you to Test Clinic as an owner.');
  });

  it('never calls anyone "New user"', () => {
    const unnamed = { ...base, name: 'New user', sender: 'New user' };
    expect(inviteMail(unnamed).text).toMatch(/^Hello,\n\nThe owner invited you/);
    expect(inviteMail({ ...unnamed, from: 'admin' }).text).toContain('\nAnAtom invited you');
    expect(inviteMail({ ...base, from: 'admin' }).text).toContain('Test Owner from AnAtom invited');
  });
});
