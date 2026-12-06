import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { MAX_STEPS, parseTrace } from '../../src/modules/core/parse.ts';

function fixture(name: string): string {
  return readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8');
}

function success(text: string) {
  const result = parseTrace(text);
  if (!result.ok) throw new Error(result.edgeCase);
  return result;
}

test.each([
  ['marker-claude.jsonl', 'claude-code', 'fern', '0101'],
  ['marker-tracegate.jsonl', 'tracegate-jsonl', 'hazel', '0102'],
  ['marker-otel.json', 'otel', 'alder', '0103'],
  ['marker-mcp.json', 'mcp', 'willow', '0104'],
  ['marker-steps.json', 'steps-array', 'rowan', '0105'],
] as const)('%s is detected and redacted', (name, format, plant, phone) => {
  const text = fixture(name);
  const result = success(text);
  expect(result.format).toBe(format);
  expect(result.steps.map(({ index, tool }) => [index, tool])).toEqual([
    [1, 'Read'], [2, 'Edit'], [3, 'Grep'], [4, 'Bash'],
  ]);
  expect(result.hidden).toEqual({ secrets: 1, emails: 1, phones: 1 });
  expect(result.skippedLines).toEqual([]);
  expect(result.keptAfterCut).toBeNull();
  const serialized = JSON.stringify(result);
  for (const value of [`invented-${plant}-key`, `${plant}@example.invalid`, `+1 202 555 ${phone}`]) {
    expect(text.split(value)).toHaveLength(2);
    expect(serialized).not.toContain(value);
  }
});

test('Claude joins results by tool-use ID and assigns usage once per message', () => {
  const { steps } = success(fixture('marker-claude.jsonl'));
  expect(steps[0]).toMatchObject({
    output: '[email hidden]\n[phone hidden]', status: 'ok', tokens: 21, cwd: '/work/fern-notes',
  });
  expect(steps[1]).toMatchObject({ output: 'Edited', status: 'ok' });
  expect(steps[1].tokens).toBeUndefined();
  expect(steps[2]).toMatchObject({ output: 'Pattern missing', status: 'error' });
});

test('Claude assigns usage to the first tool use across rows with the same message ID', () => {
  const usage = { input_tokens: 8, output_tokens: 4 };
  const text = [
    { id: 'split', usage, content: [{ type: 'tool_use', name: 'Read', input: {} }] },
    { id: 'split', usage, content: [{ type: 'tool_use', name: 'Edit', input: {} }] },
    { id: 'usage-later', content: [{ type: 'tool_use', name: 'Grep', input: {} }] },
    { id: 'usage-later', usage, content: [{ type: 'tool_use', name: 'Bash', input: {} }] },
  ].map((message) => JSON.stringify({ type: 'assistant', message })).join('\n');
  expect(success(text).steps.map(({ tokens }) => tokens)).toEqual([12, undefined, 12, undefined]);
});

test.each([{ input_tokens: 8, output_tokens: 4 }, { output_tokens: 4 }])(
  'Claude includes later output tokens in the message total', (usage) => {
    const text = [
      { id: 'split', usage: { input_tokens: 8 }, content: [{ type: 'tool_use', name: 'Read', input: {} }] },
      { id: 'split', usage, content: [{ type: 'tool_use', name: 'Edit', input: {} }] },
    ].map((message) => JSON.stringify({ type: 'assistant', message })).join('\n');
    expect(success(text).steps.map(({ tokens }) => tokens)).toEqual([12, undefined]);
  },
);

test('OTLP orders epoch nanoseconds exactly and computes durations from the difference', () => {
  const { steps } = success(fixture('marker-otel.json'));
  expect(steps[0]).toMatchObject({
    duration_ms: 0.000005, status: 'ok', output: '[email hidden]\n[phone hidden]',
    args: { file_path: 'notes.txt', api_key: '[secret hidden]' },
  });
  expect(steps[1]).toMatchObject({ duration_ms: 2, status: 'error' });
  expect(steps[2].duration_ms).toBeUndefined();
});

test('MCP uses typed request IDs and reads direct paired responses', () => {
  const { steps } = success(fixture('marker-mcp.json'));
  expect(steps[0]).toMatchObject({ status: 'ok', output: '[email hidden]\n[phone hidden]' });
  expect(steps[1]).toMatchObject({ status: 'error', output: 'Edit failed' });
  expect(steps[2].status).toBe('error');
  expect(steps[3]).toMatchObject({ status: 'ok', output: 'Passed' });
});

test('redacts JSON inside an individual MCP text block before joining output', () => {
  const text = JSON.stringify([
    { id: 1, method: 'tools/call', params: { name: 'Read', arguments: {} } },
    { id: 1, result: { content: [
      { type: 'text', text: '{"password":"invented-cedar-password"}' },
      { type: 'text', text: 'Tool finished' },
    ] } },
  ]);
  const { steps, hidden } = success(text);
  expect(steps[0].output).toBe('{"password":"[secret hidden]"}\nTool finished');
  expect(hidden).toEqual({ secrets: 1, emails: 0, phones: 0 });
});

test.each([
  [['{"password":', '"invented-larch-password"}'], '{"password":"[secret hidden]"}'],
  [['{"password":"invented-larch-password"}', ' '], '{"password":"[secret hidden]"}'],
  [['-----BEGIN PRIVATE KEY-----', 'invented-private-key', '-----END PRIVATE KEY-----'], '[secret hidden]'],
])('still redacts output whose parts form one secret-bearing string', (output, expected) => {
  const { steps, hidden } = success(JSON.stringify({ tool: 'Read', args: {}, output }));
  expect(steps[0].output).toBe(expected);
  expect(hidden).toEqual({ secrets: 1, emails: 0, phones: 0 });
});

test('keeps optional fields recorded on listed steps', () => {
  const { steps } = success(fixture('marker-tracegate.jsonl'));
  expect(steps[0].cwd).toBe('/work/hazel-notes');
  expect(steps[2].status).toBe('error');
  expect(steps[3]).toMatchObject({ exit_code: 0, duration_ms: 12, tokens: 7, status: 'ok' });
});

test.each([['big.jsonl', 'tracegate-jsonl'], ['big-otel.json', 'otel']] as const)(
  '%s keeps the first 5,000 steps', (name, format) => {
    const result = success(fixture(name));
    expect(result.format).toBe(format);
    expect(result.steps).toHaveLength(MAX_STEPS);
    expect(result.keptAfterCut).toBe(MAX_STEPS);
    expect(result.steps.at(-1)).toMatchObject({ index: 5000, args: { file_path: 'notes-5000.txt' } });
  },
);

test('bad lines keep their original line numbers and do not interrupt the parse', () => {
  const result = success(fixture('bad-lines.jsonl').replaceAll('\r\n', '\n').replaceAll('\n', '\r\n'));
  expect(result.steps).toHaveLength(10);
  expect(result.skippedLines).toEqual([3, 8]);
  expect(result.steps.at(-1)).toMatchObject({ index: 10, args: { file_path: 'notes-10.txt' } });
});

test('rejects readable JSON with no matching format', () => {
  expect(parseTrace(fixture('unknown.json'))).toEqual({ ok: false, edgeCase: 'unknown-format' });
  expect(parseTrace('null')).toEqual({ ok: false, edgeCase: 'unknown-format' });
});

test.each(['', ' \r\n\t '])('rejects empty trace %j', (text) => {
  expect(parseTrace(text)).toEqual({ ok: false, edgeCase: 'empty' });
});

test('reports the first failing nonblank line when none parse', () => {
  expect(parseTrace('hello\nworld')).toEqual({ ok: false, edgeCase: 'not-json', line: 1 });
  expect(parseTrace('\r\n  \r\nhello\r\nworld')).toEqual({ ok: false, edgeCase: 'not-json', line: 3 });
});

test('rejects NUL and more than ten percent control characters', () => {
  expect(parseTrace('long enough text to make the NUL sparse\0')).toEqual({ ok: false, edgeCase: 'not-text' });
  expect(parseTrace('12345678\u0085')).toEqual({ ok: false, edgeCase: 'not-text' });
  expect(parseTrace('123456789\u0085')).toEqual({ ok: false, edgeCase: 'not-json', line: 1 });
});

test('recognises traces without tool steps and prefers Claude over RunSplit on JSONL', () => {
  const text = '{"tool":"Read","args":{}}\n{"type":"assistant","message":{"content":[{"type":"text","text":"Hello"}]}}';
  expect(success(text)).toEqual({
    ok: true, format: 'claude-code', steps: [], hidden: { secrets: 0, emails: 0, phones: 0 },
    skippedLines: [], keptAfterCut: null,
  });
  expect(success('{"resourceSpans":[]}').steps).toEqual([]);
  expect(success('[{"request":{"method":"tools/list"},"response":{"tools":[]}}]').steps).toEqual([]);
});

test('wraps non-object arguments and redacts nested argument keys, tool and cwd', () => {
  const text = JSON.stringify([
    { tool: 'read@example.invalid', args: [{ 'nested@example.invalid': '+1 202 555 0106' }], cwd: '/work/cwd@example.invalid' },
    { name: 'Edit', arguments: null, input: { ignored: true } },
    { tool: 'Bash', input: 'bun test' },
  ]);
  const { format, steps, hidden } = success(text);
  expect(format).toBe('steps-array');
  expect(steps.map(({ tool, args, cwd }) => ({ tool, args, cwd }))).toEqual([
    { tool: '[email hidden]', args: { value: [{ '[email hidden]': '[phone hidden]' }] }, cwd: '/work/[email hidden]' },
    { tool: 'Edit', args: { value: null }, cwd: undefined },
    { tool: 'Bash', args: { value: 'bun test' }, cwd: undefined },
  ]);
  expect(hidden).toEqual({ secrets: 0, emails: 3, phones: 1 });
});

test('redacts the full output before cutting it at 2,000 characters', () => {
  const prefix = 'x'.repeat(1993) + ' ';
  const output = prefix + 'ghp_' + 'X'.repeat(24) + ' later@example.invalid';
  const result = success(JSON.stringify({ tool: 'Bash', args: {}, output }));
  expect(result.steps[0].output).toBe(prefix + '[secre');
  expect(result.steps[0].output).toHaveLength(2000);
  expect(result.hidden).toEqual({ secrets: 1, emails: 1, phones: 0 });
});

test('counts only kept steps after the step limit', () => {
  const kept = '{"tool":"Read","args":{}}';
  const excess = '{"tool":"Read","args":{"email":"excess@example.invalid"}}';
  const text = (kept + '\n').repeat(MAX_STEPS);
  expect(success(text).keptAfterCut).toBeNull();
  expect(success(text + excess)).toMatchObject({ keptAfterCut: MAX_STEPS, hidden: { emails: 0 } });
});

test('never throws for a deterministic set of random input strings', () => {
  let state = 123456789;
  function next() {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state;
  }
  for (let sample = 0; sample < 200; sample++) {
    const text = Array.from({ length: next() % 200 }, () => String.fromCharCode(next() >>> 16)).join('');
    expect(() => parseTrace(text)).not.toThrow();
  }
});
