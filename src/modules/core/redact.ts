import { MESSAGES } from '../copy/messages.ts';
import type { HiddenCounts } from './types.ts';

const { 'secret-hidden': SECRET, 'email-hidden': EMAIL, 'phone-hidden': PHONE } = MESSAGES;
const SECRET_WORDS = new Set([
  'TOKEN', 'SECRET', 'PASSWORD', 'PASSWD', 'KEY', 'APIKEY', 'AUTH', 'AUTHORIZATION', 'CREDENTIAL', 'COOKIE',
]);
const REFERENCE = /^(?:\$\{[^}]*\}|\$[A-Za-z_]\w*|%[A-Za-z_]\w*%)$/;
const EMAIL_ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

// Match credential containers before tokens so a token inside one is counted only once.
const SHAPES = new RegExp([
  /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----\r?\n[\s\S]*?-----END \1-----/,
  /(?<![\w+.-])([a-zA-Z][a-zA-Z\d+.-]*:\/\/[^\s:\/@?#"'<>]+:)[^\s\/@?#"'<>]+(?=@[a-zA-Z\d\[])/,
  /(?<![\w-])((?:Bearer|Basic) )[^\s"'\x60,;<>()[\]{}]+/,
  /(?<![\w-])eyJ[\w-]*\.[\w-]+\.[\w-]+(?![\w-]|\.[\w-])/,
  /(?<![\w-])(?:sk-(?:proj-|ant-|(?!(?:proj|ant)-))[\w-]{20,}|(?:sk_live_|rk_live_|sk_test_|ghp_|gho_|ghs_|github_pat_|glpat-|xoxb-|xoxp-)[\w-]+|npm_[A-Za-z\d]{36}|AKIA[A-Z\d]{16}|AIza[\w-]{35})(?![\w-])/,
].map((pattern) => pattern.source).join('|'), 'g');

export function emptyCounts(): HiddenCounts {
  return { secrets: 0, emails: 0, phones: 0 };
}

function secretField(key: string, value: string): boolean {
  if (value.length < 8 || /^\d+$/.test(value) || REFERENCE.test(value)) return false;
  return key.replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z\d])([A-Z])/g, '$1_$2')
    .toUpperCase().split(/[_-]/).some((word) => SECRET_WORDS.has(word));
}

function redactPhones(value: string, counts: HiddenCounts): string {
  const starts = /(?:\+\d+|\(\d+\)|0\d*)/g;
  const attachedBefore = /[\w+.(\-]/;
  const nextGroup = /(?:\+\d+|\(\d+\)|\d+)/y;
  const nextSeparator = /[ -](?=[+(]?\d)|[:./](?=\d)/y;
  const attachedAfter = /\w|\.\d/y;
  let result = '';
  let start = 0;
  let nextNumber = -1;
  for (let match = starts.exec(value); match; match = starts.exec(value)) {
    if (match.index !== nextNumber && attachedBefore.test(value[match.index - 1] ?? '')) continue;
    const first = match[0];
    let digits = first.replace(/\D/g, '').length;
    let end = starts.lastIndex;
    let joined = false;
    const separator = value[end];
    while ((separator === ' ' || separator === '-') && value[end] === separator) {
      nextGroup.lastIndex = end + 1;
      const group = nextGroup.exec(value)?.[0];
      if (!group) break;
      if (digits >= 9 && /^[0+(]/.test(group)) {
        nextNumber = end + 1;
        break;
      }
      if (group.startsWith('+') || group.startsWith('(')) break;
      nextSeparator.lastIndex = nextGroup.lastIndex;
      const after = nextSeparator.exec(value)?.[0];
      if (after && after !== separator) break;
      digits += group.length;
      end = nextGroup.lastIndex;
      joined = true;
    }
    starts.lastIndex = end;
    attachedAfter.lastIndex = end;
    if (digits < 9 || digits > 15 || (!joined && !first.startsWith('+')) || attachedAfter.test(value)) continue;
    counts.phones++;
    result += value.slice(start, match.index) + PHONE;
    start = end;
  }
  return result + value.slice(start);
}

function redactText(value: string, counts: HiddenCounts, field?: string): string {
  const priorSecrets = counts.secrets;
  const shaped = value.replace(SHAPES, (_match, _label, urlPrefix?: string, authPrefix?: string) => {
    counts.secrets++;
    return (urlPrefix ?? authPrefix ?? '') + SECRET;
  });
  if (field !== undefined && secretField(field, value)) {
    if (counts.secrets === priorSecrets) counts.secrets++;
    return SECRET;
  }
  const withoutEmails = shaped.replace(EMAIL_ADDRESS, () => {
    counts.emails++;
    return EMAIL;
  });
  return redactPhones(withoutEmails, counts);
}

function redactStringValue(value: string, counts: HiddenCounts, field?: string): string {
  const first = value.trimStart()[0];
  if ((first === '{' || first === '[') && (field === undefined || !secretField(field, value))) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      return redactText(value, counts, field);
    }
    const redacted = redactValue(parsed, counts);
    try {
      return JSON.stringify(redacted);
    } catch {
      // Native JSON.stringify can exhaust the stack on deeply nested JSON.
      return stringifyDeepJson(redacted);
    }
  }
  return redactText(value, counts, field);
}

function stringifyDeepJson(value: unknown): string {
  const parts: string[] = [];
  const pending: ({ value: unknown } | string)[] = [{ value }];
  while (pending.length) {
    const item = pending.pop()!;
    if (typeof item === 'string') {
      parts.push(item);
      continue;
    }
    const { value } = item;
    if (value === null || typeof value !== 'object') {
      parts.push(JSON.stringify(value));
      continue;
    }
    const array = Array.isArray(value);
    const entries = Object.entries(value);
    parts.push(array ? '[' : '{');
    pending.push(array ? ']' : '}');
    for (let index = entries.length - 1; index >= 0; index--) {
      const [key, child] = entries[index];
      pending.push({ value: child });
      if (!array) pending.push(JSON.stringify(key) + ':');
      if (index > 0) pending.push(',');
    }
  }
  return parts.join('');
}

export function redactString(value: string, counts: HiddenCounts): string {
  return redactStringValue(value, counts);
}

export function redactValue(value: unknown, counts: HiddenCounts): unknown {
  const pending: { source: object; copy: object }[] = [];
  const copies = new WeakMap<object, object>();
  const copyValue = (source: unknown, field?: string): unknown => {
    if (typeof source === 'string') return redactStringValue(source, counts, field);
    if (source === null || typeof source !== 'object') return source;
    const previous = copies.get(source);
    if (previous) return previous;
    const copy = Array.isArray(source) ? new Array(source.length) : {};
    copies.set(source, copy);
    pending.push({ source, copy });
    return copy;
  };

  const result = copyValue(value);
  while (pending.length) {
    const { source, copy } = pending.pop()!;
    const array = Array.isArray(source);
    const nextSuffix = new Map<string, number>();
    for (const [key, child] of Object.entries(source)) {
      const base = array ? key : redactString(key, counts);
      let name = base;
      if (Object.hasOwn(copy, name)) {
        let suffix = nextSuffix.get(base) ?? 2;
        do {
          name = base + ' (' + suffix++ + ')';
        } while (Object.hasOwn(copy, name));
        nextSuffix.set(base, suffix);
      }
      Object.defineProperty(copy, name, {
        value: copyValue(child, array ? undefined : key), enumerable: true, writable: true, configurable: true,
      });
    }
  }
  return result;
}
