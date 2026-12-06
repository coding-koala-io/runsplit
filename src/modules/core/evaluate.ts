import { compare } from './compare.ts';
import { runRules } from './rules.ts';
import type { Comparison, Difference, Evaluation, RulesConfig, Step } from './types.ts';

export function evaluate(candidate: Step[], golden: Step[] | null, rules: RulesConfig,
  stored?: { firstDifference: Difference | null }): Evaluation {
  let comparison: Comparison | null = null;
  if (golden !== null) {
    comparison = compare(golden, candidate);
  } else if (stored?.firstDifference) {
    comparison = {
      rows: candidate.map((step) => ({ golden: null, candidate: step, difference: null })),
      differences: [stored.firstDifference],
      first: stored.firstDifference,
    };
  }

  const results = runRules(candidate, rules);
  const failedNames: string[] = results.filter(({ result }) => result === 'fail').map(({ rule }) => rule);
  if (comparison?.first && rules['fail-on-difference'].on) failedNames.push('difference');

  const verdict = failedNames.length ? 'FAIL' : comparison === null ? 'NO_GOLDEN' : 'PASS';
  return { verdict, comparison, rules: results, failedNames };
}
