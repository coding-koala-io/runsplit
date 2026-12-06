import { expect, test } from 'bun:test';
import { MAX_STEPS, parseGoldenTrace, parseTrace } from '../../src/modules/core/parse.ts';
import { goldenJsonl } from '../../src/modules/core/report.ts';
import { parsedFixture, traceFixtures } from '../helpers/trace-fixtures.ts';

test.each(['', '\n', '  \r\n\n'])('reads blank golden text %j as zero steps', (text) => {
  expect(parseGoldenTrace(text)).toEqual({
    ok: true, format: 'tracegate-jsonl', steps: [], hidden: { secrets: 0, emails: 0, phones: 0 },
    skippedLines: [], keptAfterCut: null,
  });
});

for (const { name, goldenFile, candidateFile } of traceFixtures) {
  test(`${name} exports the same steps the app stores`, () => {
    for (const file of [goldenFile, candidateFile]) {
      const { steps } = parsedFixture(file);
      const result = parseGoldenTrace(goldenJsonl(steps));
      if (!result.ok) throw new Error(`${file}: ${result.edgeCase}`);
      expect(result.steps).toEqual(steps);
    }
  });
}

test.each([
  ['not json', { ok: false, edgeCase: 'not-json', line: 1 }],
  ['{"a":1}', { ok: false, edgeCase: 'unknown-format' }],
  ['text with a NUL\0', { ok: false, edgeCase: 'not-text' }],
] as const)('refuses golden text %j like an upload', (text, expected) => {
  expect(parseGoldenTrace(text)).toEqual(expected);
  expect(parseTrace(text)).toEqual(expected);
});

test.each([
  ['a step array', '[{"name":"Read","input":{}}]'],
  ['an OTLP document', '{\n"resourceSpans":[]\n}'],
  ['a single JSON object', '{\n"tool":"Read","args":{}\n}'],
  ['JSONL with a bad line and long output', '\nnot json\r\n' + JSON.stringify({
    tool: 'Read', args: {}, output: 'reader@example.invalid ' + 'plain words '.repeat(200),
  })],
] as const)('reads %s like an upload', (_name, text) => {
  const uploaded = parseTrace(text);
  expect(uploaded.ok).toBe(true);
  expect(parseGoldenTrace(text)).toEqual(uploaded);
});

test('keeps the shared step cap for golden JSONL', () => {
  const text = '{"tool":"Read","args":{}}\n'.repeat(MAX_STEPS + 1);
  const result = parseGoldenTrace(text);
  if (!result.ok) throw new Error(result.edgeCase);
  expect(result.steps).toHaveLength(MAX_STEPS);
  expect(result.keptAfterCut).toBe(MAX_STEPS);
});
