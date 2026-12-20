import { describe, expect, it } from 'vitest';
import { signSigV4 } from './sigv4';

// AWS SigV4 test suite credentials (public example values, not real keys).
const credentials = {
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
};
const now = new Date('2015-08-30T12:36:00Z');

describe('signSigV4 (Web Crypto)', () => {
  it('matches the AWS test suite get-vanilla vector', async () => {
    const headers = await signSigV4({
      method: 'GET',
      url: new URL('https://example.amazonaws.com/'),
      headers: {},
      body: '',
      region: 'us-east-1',
      service: 'service',
      credentials,
      now,
    });
    expect(headers.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, ' +
        'SignedHeaders=host;x-amz-date, ' +
        'Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
    );
    expect(headers['x-amz-date']).toBe('20150830T123600Z');
  });

  it('matches the AWS test suite get-vanilla-query-order-key-case vector', async () => {
    const headers = await signSigV4({
      method: 'GET',
      url: new URL('https://example.amazonaws.com/?Param2=value2&Param1=value1'),
      headers: {},
      body: '',
      region: 'us-east-1',
      service: 'service',
      credentials,
      now,
    });
    expect(headers.authorization).toContain(
      'Signature=b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500',
    );
  });

  it('adds the session token and content hash when asked', async () => {
    const headers = await signSigV4({
      method: 'POST',
      url: new URL(
        'https://bedrock-runtime.ap-south-1.amazonaws.com/model/in.anthropic.claude-x%3A0/invoke',
      ),
      headers: { 'content-type': 'application/json' },
      body: '{}',
      region: 'ap-south-1',
      service: 'bedrock',
      credentials: { ...credentials, sessionToken: 'session-example' },
      now,
      contentSha256Header: true,
    });
    expect(headers['x-amz-security-token']).toBe('session-example');
    expect(headers['x-amz-content-sha256']).toBe(
      '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a',
    );
    expect(headers.authorization).toContain(
      'SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token',
    );
  });
});
