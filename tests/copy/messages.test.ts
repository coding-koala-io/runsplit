import { expect, test } from 'bun:test';
import { name } from '../../package.json';
import { MESSAGES, fill, hiddenLine, say } from '../../src/modules/copy/messages.ts';

test('product messages and package metadata use the current brand', () => {
  expect(name).toBe('runsplit');
  for (const [key, message] of Object.entries(MESSAGES)) {
    expect(message, key).not.toMatch(/tracegate/i);
  }
});

test('say fills the exact template and accepts zero', () => {
  expect(say('too-large', { n: 0 })).toBe('This trace was too large to keep whole. We kept the first 0 steps.');
  expect(say('empty')).toBe('Add a trace file or paste its text.');
  expect(say('unknown-format')).toBe("We couldn't find tool steps in this file. RunSplit reads Claude Code session files, RunSplit JSONL, OpenTelemetry spans, MCP tool calls and JSON step lists.");
  expect(say('some-bad-lines', { n: 2, 'list, first 10': '4, 5' }))
    .toBe("We skipped 2 lines we couldn't read: lines 4, 5.");
  expect(() => say('too-large')).toThrow('Missing placeholder {n}');
});

test('fill maps parameters and static segments separately without reinterpreting parameters', () => {
  expect(fill('tool-changed', { n: 0, 'candidate tool': '{name}', 'golden tool': '<old>' },
    (value) => '[' + value + ']', (text) => text.toUpperCase()))
    .toBe('STEP [0]: THE AGENT USED [{name}] WHERE THE GOLDEN RUN USED [<old>].');
  expect(() => fill('suite-created', {}, String, String)).toThrow('Missing placeholder {slug}');
});

test('hiddenLine uses the right singular and plural forms', () => {
  expect(hiddenLine({ secrets: 2, emails: 1, phones: 0 }))
    .toBe('Hidden before saving: 2 secrets, 1 email, 0 phone numbers.');
  expect(hiddenLine({ secrets: 1, emails: 0, phones: 1 }))
    .toBe('Hidden before saving: 1 secret, 0 emails, 1 phone number.');
});
