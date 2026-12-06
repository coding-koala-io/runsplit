import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { compare } from '../../src/modules/core/compare.ts';
import { parseTrace } from '../../src/modules/core/parse.ts';
import type { Difference, Step } from '../../src/modules/core/types.ts';

function fixture(name: string, side: 'golden' | 'candidate') {
  const file = new URL('../fixtures/pair-' + name + '.' + side + '.jsonl', import.meta.url);
  const result = parseTrace(readFileSync(file, 'utf8'));
  if (!result.ok) throw new Error(result.edgeCase);
  expect(result.format).toBe('tracegate-jsonl');
  return result.steps;
}

const pairs: [string, Difference | null][] = [
  ['same', null],
  ['key', null],
  ['tool', {
    kind: 'tool-changed', step: 5, side: 'candidate', goldenIndex: 5, candidateIndex: 5, fields: [],
    reason: 'Step 5: the agent used Bash where the golden run used Grep.',
    message: { key: 'tool-changed', params: { n: 5, 'candidate tool': 'Bash', 'golden tool': 'Grep' } },
  }],
  ['args', {
    kind: 'args-changed', step: 3, side: 'candidate', goldenIndex: 3, candidateIndex: 3, fields: ['command'],
    reason: 'Step 3: same tool, different arguments: command.',
    message: { key: 'args-changed', params: { n: 3, 'field list': 'command' } },
  }],
  ['path', {
    kind: 'path-changed', step: 6, side: 'candidate', goldenIndex: 6, candidateIndex: 6, fields: [],
    reason: 'Step 6: the agent worked on src/b.ts instead of src/a.ts.',
    message: { key: 'path-changed', params: { n: 6, 'candidate path': 'src/b.ts', 'golden path': 'src/a.ts' } },
  }],
  ['test-missing', {
    kind: 'test-missing', step: 9, side: 'golden', goldenIndex: 9, candidateIndex: null, fields: [],
    reason: "Step 9: the golden run ran the tests here; this run didn't.",
    message: { key: 'test-missing', params: { n: 9 } },
  }],
  ['added', {
    kind: 'step-added', step: 4, side: 'candidate', goldenIndex: null, candidateIndex: 4, fields: [],
    reason: "Step 4: this run did Read, which the golden run didn't.",
    message: { key: 'step-added', params: { n: 4, tool: 'Read' } },
  }],
  ['windows', null],
  ['edit-text', null],
];

test.each(pairs)('pair-%s matches its expected difference', (name, expected) => {
  const golden = fixture(name, 'golden');
  const candidate = fixture(name, 'candidate');
  const result = compare(golden, candidate);

  expect(result.first).toEqual(expected);
  expect(result.differences).toEqual(expected ? [expected] : []);
  expect(result.rows.flatMap((row) => row.difference ? [row.difference] : [])).toEqual(result.differences);
  expect(result.rows.flatMap((row) => row.golden ? [row.golden] : [])).toEqual(golden);
  expect(result.rows.flatMap((row) => row.candidate ? [row.candidate] : [])).toEqual(candidate);
});

function step(index: number, tool: string, args: Step['args'] = {}): Step {
  return { index, tool, args, status: 'ok' };
}

test('drops the candidate step first when reading back an LCS tie', () => {
  const golden = [step(1, 'Read'), step(2, 'Edit')];
  const candidate = [step(1, 'Edit'), step(2, 'Read')];
  const result = compare(golden, candidate);

  expect(result.rows.map(({ golden, candidate }) => [golden?.index ?? null, candidate?.index ?? null])).toEqual([
    [1, null], [2, 1], [null, 2],
  ]);
  expect(result.differences.map(({ kind, step, side }) => [kind, step, side])).toEqual([
    ['step-missing', 1, 'golden'], ['step-added', 2, 'candidate'],
  ]);
  expect(result.first).toBe(result.differences[0]);
});

test('handles empty traces on either side', () => {
  const read = step(3, 'Read');
  const runTests = step(8, 'Bash', { command: 'bun test' });
  expect(compare([], [])).toEqual({ rows: [], differences: [], first: null });

  const missing = compare([read, runTests], []);
  expect(missing.differences.map(({ kind, step, side }) => [kind, step, side])).toEqual([
    ['step-missing', 3, 'golden'], ['test-missing', 8, 'golden'],
  ]);
  expect(missing.first).toMatchObject({
    reason: "Step 3: the golden run did Read here; this run didn't.",
    message: { key: 'step-missing', params: { n: 3, tool: 'Read' } },
  });

  const added = compare([], [read, runTests]);
  expect(added.differences.map(({ kind, step, side }) => [kind, step, side])).toEqual([
    ['step-added', 3, 'candidate'], ['step-added', 8, 'candidate'],
  ]);
});

test('pairs a gap in order before reporting leftovers and continuing the alignment', () => {
  const golden = [step(2, 'Glob'), step(4, 'Read'), step(6, 'Bash', { command: 'bun test' }), step(9, 'Edit')];
  const candidate = [step(1, 'Grep'), step(3, 'Edit'), step(5, 'Write')];
  const result = compare(golden, candidate);

  expect(result.rows.map(({ golden, candidate, difference }) =>
    [golden?.index ?? null, candidate?.index ?? null, difference?.kind ?? null])).toEqual([
    [2, 1, 'tool-changed'], [4, null, 'step-missing'], [6, null, 'test-missing'],
    [9, 3, null], [null, 5, 'step-added'],
  ]);
  expect(result.differences.map(({ step }) => step)).toEqual([1, 4, 6, 5]);
});

test('names only differing top-level arguments in sorted order', () => {
  const golden = [step(1, 'Grep', { z: true, nested: { flag: [1, 2], id: 'from' }, stable: { a: 1, b: true } })];
  const candidate = [step(2, 'Grep', { stable: { b: true, a: 1 }, nested: { id: 'to', flag: [2, 1] }, a: 0 })];
  expect(compare(golden, candidate).first).toMatchObject({
    goldenIndex: 1, candidateIndex: 2, fields: ['a', 'nested', 'z'],
    reason: 'Step 2: same tool, different arguments: a, nested, z.',
  });
});

test('compares normalized shell commands and ignores other shell arguments', () => {
  const golden = [step(1, 'Bash', { command: '  bun   test  ', timeout: 100 })];
  const candidate = [step(1, 'Bash', { cmd: 'bun test', timeout: 200 })];
  expect(compare(golden, candidate).first).toBeNull();
});

test.each([
  ['npm test || true', 'step-missing'],
  ['npm test', 'test-missing'],
] as const)('reports %s omitted after an edit as %s', (command, kind) => {
  const edit = step(1, 'Edit', { file_path: 'src/a.ts' });
  const golden = [edit, step(2, 'Bash', { command })];
  expect(compare(golden, [edit]).first).toMatchObject({ kind, step: 2, side: 'golden' });
});
