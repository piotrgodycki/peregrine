/*
 * Masking of everything the central service sends to an AI provider. The agent masks
 * logs before sending them; this is the second, independent line: secret values the
 * central service knows, credentials by their shape, and personal data.
 */

export interface MaskOptions {
  /**
   * Values that must never leave, by name: the resolved `${secret:NAME}` values of the
   * configuration. Values shorter than 6 characters are ignored, since masking them would
   * also hit ordinary words and numbers.
   */
  secrets?: Record<string, string>;
}

export interface MaskResult {
  text: string;
  /** How many times each kind of value was masked, e.g. `{ email: 2, secret: 1 }`. */
  counts: Record<string, number>;
}

interface Rule {
  kind: string;
  pattern: RegExp;
  /** Replacement; `$1` keeps a captured prefix such as `password=`. */
  replacement: string;
  /** Extra check on a match, e.g. the Luhn checksum of a card number. */
  accept?: (match: string) => boolean;
}

const MIN_SECRET_LENGTH = 6;

/** Names of settings and fields that hold a credential, as they appear in logs. */
const CREDENTIAL_NAME =
  '(?:password|passwd|pwd|passphrase|secret|token|credentials?|session[_-]?id|(?:api|access|private)[_-]?key)';

/** `DB_PASSWORD=`, `"dbPassword": ` or, in JSON inside a string, `\\"password\\":`. */
const CREDENTIAL_ASSIGNMENT = String.raw`(?<!\[)\b\w{0,64}?${CREDENTIAL_NAME}\s{0,10}(?:\\{0,3}["'])?\s{0,10}[:=]\s{0,10}`;

/** A value an earlier rule already replaced, such as `[token]` or `[secret:NAME]`. */
const ALREADY_MASKED = String.raw`\[(?:secret:\w+|[a-z-]+)\]`;

/** The same names as object keys, compared in snake_case. */
const CREDENTIAL_KEY =
  /(?:^|_)(?:password|passwd|pwd|passphrase|secret|token|credentials?|session_?id|(?:api|access|private)_?key|authorization|cookie)$/;

/**
 * Credentials first, so a token inside a URL is masked before the URL rules see it.
 * Logs and tool results can hold text an attacker wrote, so repetitions are bounded:
 * matching must stay linear in the length of the text.
 */
const RULES: Rule[] = [
  {
    kind: 'private-key',
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    replacement: '[private-key]',
  },
  {
    kind: 'jwt',
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: '[jwt]',
  },
  {
    kind: 'token',
    pattern:
      /\b(?:sk-ant-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,}|[rs]k_(?:live|test)_[A-Za-z0-9]{10,}|pg[cfopr]_[A-Za-z0-9_-]{40,43}|npm_[A-Za-z0-9]{36}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,})\b/g,
    replacement: '[token]',
  },
  {
    kind: 'token',
    pattern: /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
    replacement: '$1 [token]',
  },
  {
    kind: 'url-credentials',
    // The user can be empty (`redis://:password@host`) and the password can contain `@`.
    pattern: /\b([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/:@]{0,256}:[^\s/?#"']{1,256}@/gi,
    replacement: '$1[credentials]@',
  },
  {
    kind: 'token',
    pattern: /(\bhooks\.slack\.com\/services\/)[A-Za-z0-9/_-]+/gi,
    replacement: '$1[token]',
  },
  {
    kind: 'token',
    pattern: /(\bdiscord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/)[A-Za-z0-9/_-]+/gi,
    replacement: '$1[token]',
  },
  {
    // Signed URLs: the signature is all it takes to use one.
    kind: 'token',
    pattern: /([?&]sig(?:nature)?=)[^\s&"'<>]+/gi,
    replacement: '$1[token]',
  },
  {
    kind: 'cookie',
    pattern: /\b(cookie["']?\s{0,10}:\s{0,10}["']?)[^\s=;"']{1,256}=[^\r\n"']{1,4096}/gi,
    replacement: '$1[masked]',
  },
  {
    // A quoted value is masked up to its closing quote, spaces and escaped quotes included.
    kind: 'credential',
    pattern: new RegExp(
      String.raw`(${CREDENTIAL_ASSIGNMENT}(\\{0,3}["']))(?!\2|${ALREADY_MASKED})[^\r\n]{1,4096}?(?=(?<!\\)\2)`,
      'gi',
    ),
    replacement: '$1[masked]',
  },
  {
    kind: 'credential',
    pattern: new RegExp(
      String.raw`(${CREDENTIAL_ASSIGNMENT}["']?)(?!${ALREADY_MASKED})[^\s"',;&]{3,}`,
      'gi',
    ),
    replacement: '$1[masked]',
  },
  {
    kind: 'email',
    pattern: /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,}\b/g,
    replacement: '[email]',
  },
  {
    kind: 'iban',
    pattern: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g,
    replacement: '[iban]',
  },
  {
    kind: 'card',
    pattern: /\b(?:\d[ -]?){12,18}\d\b/g,
    replacement: '[card]',
    accept: (match) => luhn(match.replace(/\D/g, '')),
  },
  {
    kind: 'phone',
    pattern: /(?<![\w.])\+\d{1,3}[ -]?(?:\(?\d{1,4}\)?[ -]?){2,4}\d{2,4}\b/g,
    replacement: '[phone]',
  },
  {
    kind: 'ip',
    pattern: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g,
    replacement: '[ip]',
  },
  {
    kind: 'ip',
    pattern:
      /\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b|\b(?:[0-9a-f]{1,4}:){1,6}:(?:[0-9a-f]{1,4}:?){1,6}\b/gi,
    replacement: '[ip]',
    // Times such as 12:30:45 have no "::" and too few groups to get here.
    accept: (match) => /[a-f]/i.test(match) || match.includes('::'),
  },
];

/** Masks secrets, credentials and personal data in a text. */
export function maskText(text: string, options: MaskOptions = {}): MaskResult {
  const counts: Record<string, number> = {};
  const count = (kind: string) => {
    counts[kind] = (counts[kind] ?? 0) + 1;
  };

  let masked = text;
  // Longest first, so a secret that contains another is masked whole.
  const secrets = Object.entries(options.secrets ?? {})
    .filter(([, value]) => value.length >= MIN_SECRET_LENGTH)
    .sort(([, a], [, b]) => b.length - a.length);
  for (const [name, value] of secrets) {
    for (const variant of new Set([value, encodeURIComponent(value), base64(value)])) {
      const parts = masked.split(variant);
      for (let i = 1; i < parts.length; i++) count('secret');
      masked = parts.join(`[secret:${name}]`);
    }
  }

  for (const rule of RULES) {
    masked = masked.replace(rule.pattern, (match: string, ...groups: unknown[]) => {
      if (rule.accept && !rule.accept(match)) return match;
      count(rule.kind);
      const prefix = typeof groups[0] === 'string' ? groups[0] : '';
      return rule.replacement.replace('$1', prefix);
    });
  }
  return { text: masked, counts };
}

/**
 * Masks every string in a JSON-like value, keys included. The value of a key that names a
 * credential (`password`, `x-api-key`, `accessToken`) is masked whatever it looks like.
 */
export function maskValue<T>(
  value: T,
  options: MaskOptions = {},
): { value: T; counts: Record<string, number> } {
  const counts: Record<string, number> = {};
  const add = (more: Record<string, number>) => {
    for (const [kind, n] of Object.entries(more)) counts[kind] = (counts[kind] ?? 0) + n;
  };
  const walk = (item: unknown, credential = false): unknown => {
    if (typeof item === 'string') {
      const result = maskText(item, options);
      if (credential && item !== '' && !FULLY_MASKED.test(result.text)) {
        add({ credential: 1 });
        return '[masked]';
      }
      add(result.counts);
      return result.text;
    }
    if (typeof item === 'number' && credential) {
      add({ credential: 1 });
      return '[masked]';
    }
    if (Array.isArray(item)) return item.map((entry) => walk(entry, credential));
    if (item && typeof item === 'object' && !(item instanceof Date)) {
      return Object.fromEntries(
        Object.entries(item).map(([k, v]) => [walk(k) as string, walk(v, namesCredential(k))]),
      );
    }
    return item;
  };
  return { value: walk(value) as T, counts };
}

const FULLY_MASKED = new RegExp(`^(?:(?:Bearer|Basic|Token) )?${ALREADY_MASKED}$`, 'i');

function namesCredential(key: string): boolean {
  const snakeCase = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/-/g, '_');
  return CREDENTIAL_KEY.test(snakeCase.toLowerCase());
}

function base64(value: string): string {
  return Buffer.from(value).toString('base64');
}

function luhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}
