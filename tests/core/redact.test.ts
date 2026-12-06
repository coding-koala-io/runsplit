import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { emptyCounts, redactString, redactValue } from '../../src/modules/core/redact.ts';

for (const fixture of ['secret-false.jsonl', 'secret-false-2.jsonl']) {
  test(fixture + ' hides nothing', () => {
    const text = readFileSync(new URL('../fixtures/' + fixture, import.meta.url), 'utf8');
    const counts = emptyCounts();
    for (const line of text.trim().split('\n')) {
      const value: unknown = JSON.parse(line);
      expect(redactValue(value, counts)).toEqual(value);
    }
    expect(counts).toEqual({ secrets: 0, emails: 0, phones: 0 });
  });
}

const prefixCases = [
  ['sk-', 20], ['sk-proj-', 20], ['sk-ant-', 20], ['sk_live_', 12], ['rk_live_', 12],
  ['sk_test_', 12], ['ghp_', 12], ['gho_', 12], ['ghs_', 12], ['github_pat_', 12],
  ['glpat-', 12], ['npm_', 36], ['xoxb-', 12], ['xoxp-', 12], ['AKIA', 16], ['AIza', 35],
] as const;

for (const [prefix, length] of prefixCases) {
  test('hides the whole ' + prefix + ' token only', () => {
    const fake = prefix + 'X'.repeat(length);
    const counts = emptyCounts();
    expect(redactString('key=' + fake + '; next', counts)).toBe('key=[secret hidden]; next');
    expect(redactString('prefix_' + fake, counts)).toBe('prefix_' + fake);
    expect(counts).toEqual({ secrets: 1, emails: 0, phones: 0 });
  });
}

test.each([
  ['JWT', 'key=eyJfake.header.signature;', 'key=[secret hidden];'],
  ['PEM', 'before\n-----BEGIN RSA PRIVATE KEY-----\r\nfake\n-----END RSA PRIVATE KEY-----\nafter',
    'before\n[secret hidden]\nafter'],
  ['URL password', 'postgresql://user:fake%21password@example.invalid:5432/db',
    'postgresql://user:[secret hidden]@example.invalid:5432/db'],
  ['Bearer', 'Authorization: Bearer eyJfake.header.signature; next', 'Authorization: Bearer [secret hidden]; next'],
  ['Basic', 'Authorization: Basic ZmFrZTpmYWtl==', 'Authorization: Basic [secret hidden]'],
])('hides the %s shape once', (_label, input, expected) => {
  const counts = emptyCounts();
  expect(redactString(input, counts)).toBe(expected);
  expect(counts).toEqual({ secrets: 1, emails: 0, phones: 0 });
});

test('matches whole field words and leaves numbers, references and short strings alone', () => {
  const counts = emptyCounts();
  const input = {
    max_tokens: 4096, API_KEY: '$' + '{API_KEY}', total_tokens: '12345678', author: 'Jo Bloggs',
    otherKey: '$OTHER_KEY', 'client-secret': '%CLIENT_SECRET%', secret: 'short',
    password: 'hunter2hunter2', userPassword: 'invented passphrase', clientAPIKey: 'invented key',
  };
  expect(redactValue(input, counts)).toEqual({
    ...input, password: '[secret hidden]', userPassword: '[secret hidden]', clientAPIKey: '[secret hidden]',
  });
  expect(counts).toEqual({ secrets: 3, emails: 0, phones: 0 });
});

test('redacts JSON object and array text inside copied values', () => {
  const counts = emptyCounts();
  const objectText = '{ "a@example.invalid": { "password": "invented passphrase" } }';
  const arrayText = '[ { "phone": "02 1234 5678" } ]';
  const input = { nested: [{ objectText, arrayText }] };
  const redacted = redactValue(input, counts) as typeof input;
  expect(redacted).toEqual({ nested: [{
    objectText: '{"[email hidden]":{"password":"[secret hidden]"}}',
    arrayText: '[{"phone":"[phone hidden]"}]',
  }] });
  expect(redacted.nested).not.toBe(input.nested);
  expect(redacted.nested[0]).not.toBe(input.nested[0]);
  expect(input.nested[0]).toEqual({ objectText, arrayText });
  expect(counts).toEqual({ secrets: 1, emails: 1, phones: 1 });
});

test.each([
  [1, '+61 412 345 678', '[phone hidden]', 1],
  [2, '0412345678', '0412345678', 0],
  [3, '3.14159265358', '3.14159265358', 0],
  [4, '(02) 1234 5678', '[phone hidden]', 1],
  [5, '0412-345-678', '[phone hidden]', 1],
  [6, '02 1234 5678 2026-12-05', '[phone hidden] 2026-12-05', 1],
  [7, '02 1234 5678 2026-12-05T12:00:00Z', '[phone hidden] 2026-12-05T12:00:00Z', 1],
  [8, '02 1234 5678 2026-12-05 12:00:00', '[phone hidden] 2026-12-05 12:00:00', 1],
  [9, 'Tel: 02 1234 5678 0412 345 678', 'Tel: [phone hidden] [phone hidden]', 2],
  [10, '0412345678 02 1234 5678', '0412345678 [phone hidden]', 1],
  [11, 'build 1 2 3 4 5 6 7 8 9', 'build 1 2 3 4 5 6 7 8 9', 0],
] as const)('phone row %i', (_row, input, expected, phones) => {
  const counts = emptyCounts();
  expect(redactString(input, counts)).toBe(expected);
  expect(counts).toEqual({ secrets: 0, emails: 0, phones });
});

test.each([
  [12, 'X_EMAIL=a@example.invalid', 'X_EMAIL=[email hidden]'],
  [13, "curl -d 'role=user&email=dev@example.invalid'", "curl -d 'role=user&email=[email hidden]'"],
  [14, 'https://example.invalid/p/a@example.invalid', 'https://example.invalid/p/[email hidden]'],
] as const)('email row %i', (_row, input, expected) => {
  const counts = emptyCounts();
  expect(redactString(input, counts)).toBe(expected);
  expect(counts).toEqual({ secrets: 0, emails: 1, phones: 0 });
});

test('email row 15 keeps the order of colliding keys', () => {
  const counts = emptyCounts();
  const input = { 'a@example.invalid': 3, 'b@example.invalid': 4 };
  expect(Object.entries(redactValue(input, counts) as object)).toEqual([
    ['[email hidden]', 3], ['[email hidden] (2)', 4],
  ]);
  expect(counts).toEqual({ secrets: 0, emails: 2, phones: 0 });
});

test('three colliding keys keep all three values', () => {
  const counts = emptyCounts();
  const input = { 'a@example.invalid': 3, 'b@example.invalid': 4, 'c@example.invalid': 5 };
  expect(Object.entries(redactValue(input, counts) as object)).toEqual([
    ['[email hidden]', 3], ['[email hidden] (2)', 4], ['[email hidden] (3)', 5],
  ]);
  expect(counts).toEqual({ secrets: 0, emails: 3, phones: 0 });
});
