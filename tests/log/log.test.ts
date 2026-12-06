import { expect, test } from 'bun:test';
import { createLogger } from '../../src/modules/log/index.ts';

test('writes only event tokens and primitive metadata', () => {
  const lines: string[] = [];
  const logger = createLogger((line) => lines.push(line));
  logger.event('ingest-failed', {
    edgeCase: 'unknown-format',
    format: 'tracegate-jsonl',
    steps: 0,
    retry: false,
    note: 'arbitrary trace text',
    account: 'fake@example.test',
    detail: 'line\nbreak',
    long: 'x'.repeat(41),
    empty: '',
    trace: 'ls',
    message: 'hello',
    cookie: 'abc123',
    requestBody: 'payload',
    contactEmail: 'redacted',
    legalUpdated: '2026-12-06',
    'unsafe field': 'value',
    at: 'overwritten',
    kind: 'overwritten',
  });

  expect(lines).toHaveLength(1);
  expect(lines[0]).not.toContain('\n');
  const { at, ...entry } = JSON.parse(lines[0]);
  expect(new Date(at).toISOString()).toBe(at);
  expect(entry).toEqual({
    kind: 'ingest-failed',
    edgeCase: 'unknown-format',
    format: 'tracegate-jsonl',
    steps: 0,
    retry: false,
  });
});

test('drops trace content and session identifiers even when they look like tokens', () => {
  const lines: string[] = [];
  const logger = createLogger((line) => lines.push(line));
  logger.event('step', {
    stdout: 'hello',
    cmd: 'pwd',
    sessionid: 'sample',
    format: 'hello',
    edgeCase: 'sample',
    code: 'mcp',
  });
  expect(lines).toHaveLength(1);
  const { at, ...entry } = JSON.parse(lines[0]);
  expect(typeof at).toBe('string');
  expect(entry).toEqual({ kind: 'step' });
});

test('drops events with an unsafe kind', () => {
  const lines: string[] = [];
  const logger = createLogger((line) => lines.push(line));
  for (const kind of ['', 'some trace text', 'fake@example.test', 'line\nbreak', 'x'.repeat(41)]) {
    logger.event(kind);
  }
  expect(lines).toEqual([]);
});
