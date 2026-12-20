import { describe, expect, it } from 'vitest';
import { maskText, maskValue } from './mask.js';

const mask = (text: string, secrets?: Record<string, string>) =>
  maskText(text, secrets ? { secrets } : {}).text;

describe('maskText', () => {
  it('masks secret values the configuration references, also URL-encoded and in base64', () => {
    const secrets = { SMTP_PASSWORD: 'p@ss w0rd!', JIRA_API_TOKEN: 'ATATT3xFfGF0abc' };
    const text = [
      'login failed with p@ss w0rd!',
      'GET /x?token=ATATT3xFfGF0abc',
      `encoded ${encodeURIComponent('p@ss w0rd!')}`,
      `basic ${Buffer.from('ATATT3xFfGF0abc').toString('base64')}`,
    ].join('\n');

    const result = maskText(text, { secrets });

    expect(result.text).not.toContain('w0rd');
    expect(result.text).not.toContain('ATATT3xFfGF0abc');
    expect(result.text).toContain('[secret:SMTP_PASSWORD]');
    expect(result.counts.secret).toBe(4);
  });

  it('ignores secret values too short to mask safely', () => {
    expect(mask('port 25 is open', { SHORT: '25' })).toBe('port 25 is open');
  });

  it('masks credentials by their shape', () => {
    expect(mask('Authorization: Bearer abc.def-123456789')).toBe('Authorization: Bearer [token]');
    expect(
      mask('key sk-ant-api03-AbCdEfGhIjKlMnOpQrSt and ghp_0123456789abcdefghijABCDEFGHIJ'),
    ).toBe('key [token] and [token]');
    expect(mask('aws AKIAIOSFODNN7EXAMPLE')).toBe('aws [token]');
    expect(mask('postgres://app:hunter22@db.internal:5432/shop')).toBe(
      'postgres://[credentials]@db.internal:5432/shop',
    );
    expect(mask('DB_PASSWORD=hunter22 api_key: "abc123xyz"')).toBe(
      'DB_PASSWORD=[masked] api_key: "[masked]"',
    );
    expect(
      mask('jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N'),
    ).toBe('jwt [jwt]');
    expect(mask('-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----')).toBe(
      '[private-key]',
    );
  });

  it('masks personal data', () => {
    expect(mask('order by jan.kowalski@example.com from 83.12.45.7')).toBe(
      'order by [email] from [ip]',
    );
    expect(mask('call +48 601 234 567 now')).toBe('call [phone] now');
    expect(mask('card 4111 1111 1111 1111 declined')).toBe('card [card] declined');
    expect(mask('IBAN PL61 1090 1014 0000 0712 1981 2874')).toBe('IBAN [iban]');
    expect(mask('client 2001:db8::8a2e:370:7334')).toBe('client [ip]');
  });

  it('leaves ordinary diagnostics alone', () => {
    const text =
      'checkout-worker exited with code 137 at 12:30:45 after 1234567890123 ms; version 15.2.0, order 4111111111111112';
    expect(mask(text)).toBe(text);
  });
});

describe('maskValue', () => {
  it('masks every string in nested values and adds up the counts', () => {
    const { value, counts } = maskValue({
      user: 'anna@example.com',
      lines: ['from 10.0.0.1', { note: 'token=abcdef123' }],
      count: 3,
    });

    expect(value).toEqual({
      user: '[email]',
      lines: ['from [ip]', { note: 'token=[masked]' }],
      count: 3,
    });
    expect(counts).toEqual({ email: 1, ip: 1, credential: 1 });
  });
});
