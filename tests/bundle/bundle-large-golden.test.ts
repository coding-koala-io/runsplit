import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { unzipSync } from 'fflate';
import { makeBundle } from '../../src/modules/bundle/index.ts';
import { say } from '../../src/modules/copy/messages.ts';
import { evaluate } from '../../src/modules/core/evaluate.ts';
import { MAX_JSONL_BYTES, parseTrace } from '../../src/modules/core/parse.ts';
import { goldenJsonl, resultLines } from '../../src/modules/core/report.ts';
import { DEFAULT_RULES } from '../../src/modules/core/types.ts';

test('a golden bundle over the JSONL upload limit matches evaluate', async () => {
  const stepCount = 4_000;
  const changedStep = 3_900;
  const note = 'Read the notes and review the outline. '.repeat(26);
  const output = 'The notes describe an ordinary draft for review. '.repeat(39);
  const rows = Array.from({ length: stepCount }, (_, index) => ({
    tool: 'Read', args: { file_path: `src/notes/file-${index + 1}.ts`, note }, status: 'ok', output,
  }));

  const golden = parseTrace(JSON.stringify(rows));
  if (!golden.ok) throw new Error(golden.edgeCase);
  expect(golden.keptAfterCut).toBeNull();
  expect(golden.steps).toHaveLength(stepCount);
  expect(golden.hidden).toEqual({ secrets: 0, emails: 0, phones: 0 });
  expect(new TextEncoder().encode(goldenJsonl(golden.steps)).length).toBeGreaterThan(MAX_JSONL_BYTES);

  const date = new Date('2026-12-05T13:00:00Z');
  const slug = 'large-golden';
  const rules = DEFAULT_RULES;
  const cases = [{ verdict: 'PASS', exitCode: 0 }, { verdict: 'FAIL', exitCode: 1 }] as const;
  for (const { verdict, exitCode } of cases) {
    const candidateRows = rows.map((row, index) => verdict === 'FAIL' && index + 1 === changedStep
      ? { ...row, args: { ...row.args, file_path: 'src/notes/changed.ts' } }
      : row);
    const candidateText = JSON.stringify(candidateRows);
    const candidate = parseTrace(candidateText);
    if (!candidate.ok) throw new Error(candidate.edgeCase);
    expect(candidate.keptAfterCut).toBeNull();
    expect(candidate.steps).toHaveLength(stepCount);

    const evaluation = evaluate(candidate.steps, golden.steps, rules);
    expect(evaluation.verdict).toBe(verdict);
    if (verdict === 'FAIL') expect(evaluation.comparison?.first?.step).toBe(changedStep);
    const expectedLines = resultLines(evaluation);
    const { bytes } = await makeBundle({
      slug, date, suiteName: slug, rules,
      golden: { label: 'Golden', createdAt: date, steps: golden.steps },
      candidate: { label: 'Candidate', createdAt: date, steps: candidate.steps, hidden: candidate.hidden },
    });

    const unpacked = unzipSync(bytes);
    const folder = mkdtempSync(join(tmpdir(), 'tracegate-bundle-large-'));
    try {
      for (const [file, content] of Object.entries(unpacked)) writeFileSync(join(folder, file), content);
      writeFileSync(join(folder, 'candidate.jsonl'), candidateText);
      const child = spawnSync(process.execPath, ['check-trace.mjs', 'golden.trace.jsonl', 'policy.json', 'candidate.jsonl'], {
        cwd: folder, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
      });
      expect(child.stderr).toBe('');
      expect(child.status).toBe(exitCode);
      expect(child.stdout.trimEnd().split(/\r?\n/)).toEqual([...expectedLines, say('ci-exit-note')]);
    } finally {
      for (const file of [...Object.keys(unpacked), 'candidate.jsonl']) rmSync(join(folder, file), { force: true });
      rmdirSync(folder);
    }
  }
}, 120_000);
