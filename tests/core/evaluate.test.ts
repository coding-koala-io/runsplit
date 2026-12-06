import { expect, test } from 'bun:test';
import { evaluate } from '../../src/modules/core/evaluate.ts';
import { DEFAULT_RULES, type RulesConfig, type Step, type Verdict } from '../../src/modules/core/types.ts';

const golden: Step[] = [{ index: 1, tool: 'Read', args: { path: 'a.ts' }, status: 'ok' }];
const changed = [{ ...golden[0], args: { path: 'b.ts' } }];
const failed: Step[] = [{ ...golden[0], status: 'error' }];
const changedAndFailed: Step[] = [{ ...changed[0], status: 'error' }];
const differenceOff: RulesConfig = { ...DEFAULT_RULES, 'fail-on-difference': { on: false } };

test.each<[string, Step[], Step[] | null, RulesConfig, Verdict, string[]]>([
  ['match with passing rules', golden, golden, DEFAULT_RULES, 'PASS', []],
  ['different with difference on', changed, golden, DEFAULT_RULES, 'FAIL', ['difference']],
  ['different with difference off', changed, golden, differenceOff, 'PASS', []],
  ['match with a rule failure', failed, golden, DEFAULT_RULES, 'FAIL', ['final-exit']],
  ['different with a rule failure', changedAndFailed, golden, DEFAULT_RULES, 'FAIL', ['final-exit', 'difference']],
  ['different with a rule failure and difference off', changedAndFailed, golden, differenceOff, 'FAIL', ['final-exit']],
  ['no golden and passing rules', golden, null, DEFAULT_RULES, 'NO_GOLDEN', []],
  ['no golden and a rule failure', failed, null, DEFAULT_RULES, 'FAIL', ['final-exit']],
])('%s', (_name, candidate, reference, rules, verdict, failedNames) => {
  const evaluation = evaluate(candidate, reference, rules);
  expect(evaluation.verdict).toBe(verdict);
  expect(evaluation.failedNames).toEqual(failedNames);
  if (reference === null) expect(evaluation.comparison).toBeNull();
});

test('a stored difference supplies the comparison when there is no golden', () => {
  const first = evaluate(changed, golden, DEFAULT_RULES).comparison!.first!;
  const stored = { firstDifference: first };
  expect(evaluate(changed, null, DEFAULT_RULES, stored)).toMatchObject({
    verdict: 'FAIL', failedNames: ['difference'],
    comparison: { rows: [{ golden: null, candidate: changed[0], difference: null }], differences: [first], first },
  });
  expect(evaluate(changed, null, differenceOff, stored).verdict).toBe('PASS');
  expect(evaluate(golden, golden, DEFAULT_RULES, stored).comparison?.first).toBeNull();
  expect(evaluate(golden, null, DEFAULT_RULES, { firstDifference: null }).verdict).toBe('NO_GOLDEN');
});
