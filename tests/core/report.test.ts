import { expect, test } from 'bun:test';
import { evaluate } from '../../src/modules/core/evaluate.ts';
import { parseTrace } from '../../src/modules/core/parse.ts';
import { diffReport, goldenJsonl, resultLines } from '../../src/modules/core/report.ts';
import { DEFAULT_RULES, type RulesConfig } from '../../src/modules/core/types.ts';
import { parsedFixture, traceFixtures } from '../helpers/trace-fixtures.ts';

const T8 = 'RunSplit hides keys, passwords, emails and phone numbers it recognises. It can miss some. Check a trace before you upload it.';
const T17 = "Exit 0 means this run matched the golden run's steps and passed this suite's side-effect rules. It doesn't mean the agent's work is correct or safe. RunSplit checks recorded traces after a run; it doesn't stop an agent while it runs.";
const T20 = "RunSplit compares recorded agent traces with fixed rules. It doesn't run your agent, can't see what the trace doesn't record, and can miss problems. A PASS covers this suite's golden run and rules only.";

test('report includes the result, each rule, Sydney dates, hidden counts and exact notices', () => {
  const golden = parsedFixture('pair-test-missing.golden.jsonl').steps;
  const candidate = parsedFixture('pair-test-missing.candidate.jsonl').steps;
  const rules: RulesConfig = { ...DEFAULT_RULES, budget: { on: true, maxSteps: null, maxTokens: null, maxSeconds: 10 } };
  const evaluation = evaluate(candidate, golden, rules);
  const lines = resultLines(evaluation);
  expect(lines).toEqual([
    'FAIL',
    'First difference: step 9, test-missing',
    "Step 9: the golden run ran the tests here; this run didn't.",
    "The agent edited src/summary.ts at step 8 and didn't run the tests afterwards.",
    'seconds: Not recorded in this trace',
  ]);

  const report = diffReport({
    suiteName: 'Summary checks',
    golden: { label: 'Reference', createdAt: new Date('2026-12-05T12:59:00Z') },
    candidate: { label: 'Latest run', createdAt: new Date('2026-12-05T13:00:00Z'), hidden: { secrets: 2, emails: 1, phones: 0 } },
    evaluation,
  });
  expect(report).toStartWith('# RunSplit diff report\n');
  for (const line of [
    ...lines, T8, T17, T20,
    'Suite: Summary checks', 'Golden run: Reference (2026-12-05 23:59)', 'Candidate run: Latest run (2026-12-06 00:00)',
    'tests-after-edit: fail', 'write-paths: off', 'forbidden-commands: pass', 'budget: pass', 'final-exit: pass',
    'Hidden before saving: 2 secrets, 1 email, 0 phone numbers.',
  ]) expect(report).toContain(line);
  expect(report).not.toMatch(/[\p{Extended_Pictographic}\u2600-\u26ff\u2700-\u27bf]/u);
});

for (const { name, goldenFile } of traceFixtures) {
  test(`${name} golden steps round-trip through RunSplit JSONL`, () => {
    const { steps } = parsedFixture(goldenFile);
    const text = goldenJsonl(steps);
    expect(text.trimEnd().split('\n')).toHaveLength(steps.length);
    const reparsed = parseTrace(text);
    if (!reparsed.ok) throw new Error(reparsed.edgeCase);
    expect(reparsed.format).toBe('tracegate-jsonl');
    expect(reparsed.steps).toEqual(steps);
  });
}
