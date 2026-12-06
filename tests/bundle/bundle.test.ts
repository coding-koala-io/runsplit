import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { checkTraceScript, makeBundle } from '../../src/modules/bundle/index.ts';
import { say } from '../../src/modules/copy/messages.ts';
import { evaluate } from '../../src/modules/core/evaluate.ts';
import { resultLines } from '../../src/modules/core/report.ts';
import { DEFAULT_RULES, type RulesConfig } from '../../src/modules/core/types.ts';
import { fixtureText, parsedFixture, traceFixtures } from '../helpers/trace-fixtures.ts';

const date = new Date('2026-12-05T13:00:00Z');
const files = ['DIFF-REPORT.md', 'check-trace.mjs', 'golden.trace.jsonl', 'policy.json'];

function policy(name: string): RulesConfig {
  if (name === 'rules-write-paths') return { ...DEFAULT_RULES, 'write-paths': { on: true, prefixes: ['src/'] } };
  if (name === 'rules-budget') return { ...DEFAULT_RULES, budget: { on: true, maxSteps: 20, maxTokens: 1000, maxSeconds: null } };
  return DEFAULT_RULES;
}

test('the memoised script has the required header and MIT licence and uses no network or write APIs', async () => {
  const built = checkTraceScript();
  expect(checkTraceScript()).toBe(built);
  const script = await built;
  expect(script.split('\n').slice(0, 3)).toEqual([
    '// check-trace.mjs, made by RunSplit (Coding Koalas Pty Ltd).',
    '// MIT License. Copyright (c) 2026 Coding Koalas Pty Ltd.',
    '// Provided as is, without warranty of any kind. See the full licence at the end of this file.',
  ]);
  const licence = script.slice(script.lastIndexOf('/*')).replace(/\s+/g, ' ').trim();
  expect(licence).toBe('/* MIT License Copyright (c) 2026 Coding Koalas Pty Ltd ' +
    'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated ' +
    'documentation files (the "Software"), to deal in the Software without restriction, including without limitation ' +
    'the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and ' +
    'to permit persons to whom the Software is furnished to do so, subject to the following conditions: ' +
    'The above copyright notice and this permission notice shall be included in all copies or substantial portions of ' +
    'the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING ' +
    'BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. ' +
    'IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER ' +
    'IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE ' +
    'OR OTHER DEALINGS IN THE SOFTWARE. */');
  expect(script).not.toMatch(/fetch\(|node:http|node:net|node:dns|child_process|writeFile|spawn|Bun\./);
});

for (const { name, goldenFile, candidateFile } of traceFixtures) {
  test(`${name} bundle runs the same check as evaluate`, async () => {
    const golden = { label: 'Golden', createdAt: date, steps: parsedFixture(goldenFile).steps };
    const candidate = { ...parsedFixture(candidateFile), label: 'Candidate', createdAt: date };
    const rules = policy(name);
    const evaluation = evaluate(candidate.steps, golden.steps, rules);
    const { filename, bytes } = await makeBundle({ slug: name, date, suiteName: name, rules, golden, candidate });
    expect(filename).toBe(`runsplit-${name}-2026-12-06.zip`);
    const unpacked = unzipSync(bytes);
    expect(Object.keys(unpacked).sort()).toEqual(files);
    expect(strFromU8(unpacked['policy.json'])).toBe(JSON.stringify(rules, null, 2));
    const report = strFromU8(unpacked['DIFF-REPORT.md']).split('\n');
    const expectedLines = resultLines(evaluation);
    const firstDifference = expectedLines.find((line) => line.startsWith('First difference:'));
    expect(report).toContain(evaluation.verdict);
    expect(report.find((line) => line.startsWith('First difference:'))).toBe(firstDifference);

    const folder = mkdtempSync(join(tmpdir(), 'tracegate-bundle-'));
    try {
      for (const file of files) writeFileSync(join(folder, file), unpacked[file]);
      writeFileSync(join(folder, 'candidate.jsonl'), fixtureText(candidateFile));
      const child = spawnSync(process.execPath, ['check-trace.mjs', 'golden.trace.jsonl', 'policy.json', 'candidate.jsonl'], {
        cwd: folder, encoding: 'utf8',
      });
      const lines = child.stdout.trimEnd().split(/\r?\n/);
      expect(child.stderr).toBe('');
      expect(child.status).toBe(evaluation.verdict === 'PASS' ? 0 : 1);
      expect(lines[0]).toBe(evaluation.verdict);
      expect(lines.find((line) => line.startsWith('First difference:'))).toBe(firstDifference);
      expect(lines.slice(0, -1)).toEqual(expectedLines);
      expect(lines.at(-1)).toBe(say('ci-exit-note'));
      if (name === 'rules-destructive') expect(child.status).toBe(1);
    } finally {
      for (const file of [...files, 'candidate.jsonl']) rmSync(join(folder, file), { force: true });
      rmdirSync(folder);
    }
  });
}

test('a zero-step golden bundle matches evaluate', async () => {
  const slug = 'zero-step-golden';
  const golden = { label: 'Golden', createdAt: date, steps: [] };
  const candidateFile = 'pair-same.candidate.jsonl';
  const candidate = { ...parsedFixture(candidateFile), label: 'Candidate', createdAt: date };
  const rules = DEFAULT_RULES;
  const evaluation = evaluate(candidate.steps, golden.steps, rules);
  const expectedLines = resultLines(evaluation);
  expect(evaluation.verdict).toBe('FAIL');
  expect(evaluation.comparison?.first).toMatchObject({ kind: 'step-added', step: 1 });
  expect(expectedLines.some((line) => line.startsWith('First difference:'))).toBe(true);

  const { bytes } = await makeBundle({ slug, date, suiteName: slug, rules, golden, candidate });
  const unpacked = unzipSync(bytes);
  expect(unpacked['golden.trace.jsonl']).toHaveLength(0);

  const folder = mkdtempSync(join(tmpdir(), 'tracegate-bundle-'));
  try {
    for (const file of files) writeFileSync(join(folder, file), unpacked[file]);
    writeFileSync(join(folder, 'candidate.jsonl'), fixtureText(candidateFile));
    const child = spawnSync(process.execPath, ['check-trace.mjs', 'golden.trace.jsonl', 'policy.json', 'candidate.jsonl'], {
      cwd: folder, encoding: 'utf8',
    });
    const lines = child.stdout.trimEnd().split(/\r?\n/);
    expect(child.stderr).toBe('');
    expect(child.status).toBe(1);
    expect(lines.slice(0, -1)).toEqual(expectedLines);
    expect(lines.at(-1)).toBe(say('ci-exit-note'));
  } finally {
    for (const file of [...files, 'candidate.jsonl']) rmSync(join(folder, file), { force: true });
    rmdirSync(folder);
  }
});
