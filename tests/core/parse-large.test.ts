import { expect, test } from 'bun:test';
import { MAX_JSON_BYTES, MAX_JSONL_BYTES, parseGoldenTrace, parseTrace } from '../../src/modules/core/parse.ts';
import type { ParseResult } from '../../src/modules/core/types.ts';

test('JSONL is cut at the last whole line inside the UTF-8 byte limit', () => {
  const first = '{"tool":"Read","args":{}}\r\n';
  const start = '{"tool":"Edit","args":{},"note":"';
  const end = '"}\r\n';
  const spaces = MAX_JSONL_BYTES - first.length - start.length - end.length;
  const kept = first + start + '\u00e9'.repeat(Math.floor(spaces / 2)) + ' '.repeat(spaces % 2) + end;
  const dropped = '{"tool":"Bash","args":{"email":"excess@example.invalid"}}\r\nnot json';
  const result = parseTrace(kept + dropped);
  expect(result).toEqual({
    ok: true, format: 'tracegate-jsonl', steps: [
      { index: 1, tool: 'Read', args: {}, status: 'ok' },
      { index: 2, tool: 'Edit', args: {}, status: 'ok' },
    ],
    hidden: { secrets: 0, emails: 0, phones: 0 }, skippedLines: [], keptAfterCut: 2,
  });
});

test('a trailing blank line preserves a single JSONL step ending exactly at the byte limit', () => {
  const step = '{"tool":"Read","args":{}}';
  const line = step + ' '.repeat(MAX_JSONL_BYTES - step.length - 1) + '\n';
  expect(parseTrace(line + '\n')).toEqual({
    ok: true, format: 'tracegate-jsonl', steps: [{ index: 1, tool: 'Read', args: {}, status: 'ok' }],
    hidden: { secrets: 0, emails: 0, phones: 0 }, skippedLines: [], keptAfterCut: 1,
  });
});

test('drops a line crossing the cutoff even when its JSON fits before it', () => {
  const first = '{"tool":"Read","args":{}}\n';
  const second = '{"tool":"Edit","args":{}}';
  const text = first + second + ' '.repeat(MAX_JSONL_BYTES - first.length) + '\n';
  expect(parseTrace(text)).toMatchObject({
    ok: true, steps: [{ tool: 'Read' }], skippedLines: [], keptAfterCut: 1,
  });
});

test('recognises JSONL when its first step crosses the cutoff', () => {
  const first = '{"tool":"Read","args":{"password":"' + 'x'.repeat(MAX_JSONL_BYTES) + '"}}';
  const second = '{"tool":"Edit","args":{}}';
  const expected = {
    ok: true, format: 'tracegate-jsonl', steps: [], skippedLines: [], keptAfterCut: 0,
    hidden: { secrets: 0, emails: 0, phones: 0 },
  } satisfies ParseResult;
  expect(parseTrace(first + '\n' + second)).toEqual(expected);
  expect(parseTrace('\r\n' + first + '\r\n' + second)).toEqual(expected);
  expect(parseTrace(first)).toEqual(expected);
  expect(parseTrace(first + '\n' + second + '\n' + ' '.repeat(MAX_JSON_BYTES))).toEqual(expected);
});

test('a JSON document over 50 MB gives too-large-json even on one line', () => {
  const largeValue = 'x'.repeat(MAX_JSON_BYTES);
  const compactOtel = '{"resourceSpans":[],"note":"' + largeValue + '"}';
  expect(parseTrace('{\n"resourceSpans":[],"note":"' + largeValue + '"\n}')).toEqual({
    ok: false, edgeCase: 'too-large-json',
  });
  expect(parseTrace(compactOtel)).toEqual({ ok: false, edgeCase: 'too-large-json' });
  expect(parseTrace('[{"tool":"Read","args":{},"note":"' + largeValue + '"}]')).toEqual({
    ok: false, edgeCase: 'too-large-json',
  });
});

test('text over 50 MB with a standalone JSON first line stays on the JSONL path', () => {
  const step = '{"tool":"Read","args":{}}';
  const text = '\n' + step + '\n' + '\u00e9'.repeat(MAX_JSON_BYTES / 2) + '\n' + step;
  expect(parseTrace(text)).toMatchObject({ ok: true, format: 'tracegate-jsonl', keptAfterCut: 1 });
});

test('golden JSONL keeps every step past the upload byte cutoff', () => {
  const stepCount = 4000;
  const line = JSON.stringify({ tool: 'Read', args: { text: 'plain words '.repeat(220) } }) + '\n';
  const text = line.repeat(stepCount);
  expect(text.length).toBeGreaterThan(MAX_JSONL_BYTES);

  const uploaded = parseTrace(text);
  if (!uploaded.ok) throw new Error(uploaded.edgeCase);
  expect(uploaded.keptAfterCut).toEqual(expect.any(Number));
  expect(uploaded.keptAfterCut).toBeLessThan(stepCount);

  const golden = parseGoldenTrace(text);
  if (!golden.ok) throw new Error(golden.edgeCase);
  expect(golden.steps).toHaveLength(stepCount);
  expect(golden.keptAfterCut).toBeNull();
  expect(golden.hidden).toEqual({ secrets: 0, emails: 0, phones: 0 });
});
