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

  it('masks credentials whatever way the log writes them', () => {
    expect(mask('aws_secret_access_key=hunter22')).toBe('aws_secret_access_key=[masked]');
    expect(mask('dbPassword=hunter22, retry 3')).toBe('dbPassword=[masked], retry 3');
    expect(mask('password="my long pass" user=bob')).toBe('password="[masked]" user=bob');
    expect(mask('password=[hunter22')).toBe('password=[masked]');
    expect(mask('password="" user="bob"')).toBe('password="" user="bob"');
    expect(mask(JSON.stringify({ password: 'a"b c', user: 'bob' }))).toBe(
      '{"password":"[masked]","user":"bob"}',
    );
    expect(mask(JSON.stringify({ body: '{"password":"hunter22","user":"bob"}' }))).toBe(
      String.raw`{"body":"{\"password\":\"[masked]\",\"user\":\"bob\"}"}`,
    );
    expect(mask('Cookie: sid=abc123; theme=dark')).toBe('Cookie: [masked]');
    expect(mask('redis://:hunter22@cache:6379 and postgres://app:p@ss@db/shop')).toBe(
      'redis://[credentials]@cache:6379 and postgres://[credentials]@db/shop',
    );
  });

  it('masks tokens of Peregrine and of the services it talks to', () => {
    const filler = 'a1B2c3D4e5'.repeat(5);
    // Assembled here, so secret scanners do not take them for real tokens.
    for (const token of [
      `pgp_${filler.slice(0, 43)}`,
      `pgo_${filler.slice(0, 43)}`,
      `pgr_${filler.slice(0, 42)}-`,
      `npm_${filler.slice(0, 36)}`,
      ['sk', 'live', filler.slice(0, 24)].join('_'),
    ]) {
      expect(mask(`used ${token} here`)).toMatch(/^used \[token\]-? here$/);
    }
    expect(mask(`POST https://hooks.slack.com/services/T000/B000/${filler} 404`)).toBe(
      'POST https://hooks.slack.com/services/[token] 404',
    );
    expect(mask(`POST https://discord.com/api/webhooks/1234567890/${filler} 404`)).toBe(
      'POST https://discord.com/api/webhooks/[token] 404',
    );
    expect(mask(`POST https://flows.example.com/run?sv=1.0&sig=${filler} 404`)).toBe(
      'POST https://flows.example.com/run?sv=1.0&sig=[token] 404',
    );
  });

  it('stays fast on long text made to slow it down', () => {
    const units = ['a.', 'a-', 'a@', 'a:', 'password ', 'password="', 'password=\\"', 'cookie: a='];
    const started = performance.now();
    for (const unit of units) mask(unit.repeat(200_000 / unit.length));
    mask(`password${' '.repeat(200_000)}`);

    // Took minutes when the time grew with the square of the length.
    expect(performance.now() - started).toBeLessThan(5000);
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

  it('masks the value of a key that names a credential', () => {
    const { value, counts } = maskValue({
      password: 'hunter22',
      token: 12345,
      headers: {
        'X-Api-Key': 'abcd1234',
        Cookie: ['sid=abc123'],
        Authorization: 'Bearer abc123456',
      },
      accessToken: 'abc',
      secret: '',
      inputTokens: 512,
      author: 'bob',
    });

    expect(value).toEqual({
      password: '[masked]',
      token: '[masked]',
      headers: { 'X-Api-Key': '[masked]', Cookie: ['[masked]'], Authorization: 'Bearer [token]' },
      accessToken: '[masked]',
      secret: '',
      inputTokens: 512,
      author: 'bob',
    });
    expect(counts).toEqual({ credential: 5, token: 1 });
  });
});
