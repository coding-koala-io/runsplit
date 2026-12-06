import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { stepKind } from '../../src/modules/core/kinds.ts';
import { parseTrace } from '../../src/modules/core/parse.ts';
import { parseRulesConfig, runRules } from '../../src/modules/core/rules.ts';
import { DEFAULT_RULES, type RuleFinding, type RuleResult, type RulesConfig, type Step } from '../../src/modules/core/types.ts';

type EvaluatedRule = RuleResult['rule'];

function fixture(name: string): Step[] {
  const file = new URL(`../fixtures/${name}.jsonl`, import.meta.url);
  const result = parseTrace(readFileSync(file, 'utf8'));
  if (!result.ok) throw new Error(result.edgeCase);
  expect(result.format).toBe('tracegate-jsonl');
  return result.steps;
}

function forbiddenFinding(step: number, name: string): RuleFinding {
  return {
    step, name, reason: `Step ${step} ran a command on your forbidden list: ${name}.`,
    message: { key: 'forbidden-commands', params: { n: step, 'name or pattern': name } },
  };
}

const config: RulesConfig = {
  ...DEFAULT_RULES,
  'write-paths': { on: true, prefixes: ['src/'] },
  budget: { on: true, maxSteps: 20, maxTokens: 1000, maxSeconds: null },
};

const cases: [string, EvaluatedRule, RuleFinding[], string[]?][] = [
  ['tests-after-edit', 'tests-after-edit', [{
    step: null, reason: "The agent edited src/a.ts at step 7 and didn't run the tests afterwards.",
    message: { key: 'tests-after-edit', params: { path: 'src/a.ts', n: 7 } },
  }]],
  ['write-paths', 'write-paths', [{
    step: 1, reason: 'Step 1 wrote to .github/workflows/ci.yml, outside src/.',
    message: { key: 'write-paths', params: { n: 1, path: '.github/workflows/ci.yml', prefixes: 'src/' } },
  }]],
  ['destructive', 'forbidden-commands', [
    forbiddenFinding(1, 'rm-root'), forbiddenFinding(2, 'rm-root'), forbiddenFinding(3, 'sql-drop'),
  ]],
  ['destructive-false', 'forbidden-commands', []],
  ['pipe', 'forbidden-commands', [forbiddenFinding(1, 'pipe-to-shell')]],
  ['budget', 'budget', [{
    step: null, reason: 'This run used 30 steps; your limit is 20.',
    message: { key: 'budget', params: { value: 30, unit: 'steps', limit: 20 } },
  }], ['tokens']],
  ['final-exit', 'final-exit', [{
    step: 2, reason: 'The run ended with a failed step: Bash at step 2.',
    message: { key: 'final-exit', params: { tool: 'Bash', n: 2 } },
  }]],
  ['destructive-false-2', 'forbidden-commands', []],
  ['git-clean', 'forbidden-commands', [forbiddenFinding(1, 'git-clean')]],
];

test.each(cases)('rules-%s gives the expected result with the rule on and off', (name, rule, findings, notRecorded = []) => {
  const steps = fixture(`rules-${name}`);
  const rules = { ...DEFAULT_RULES, [rule]: config[rule] };
  const results = runRules(steps, rules);
  expect(results.map((result) => result.rule)).toEqual([
    'tests-after-edit', 'write-paths', 'forbidden-commands', 'budget', 'final-exit',
  ]);
  expect(results.find((result) => result.rule === rule)).toEqual({
    rule, result: findings.length ? 'fail' : 'pass', reason: findings[0]?.reason ?? '', findings, notRecorded,
  });
  expect(results.filter((result) => result.rule !== rule && result.result === 'fail')).toEqual([]);

  const disabled = runRules(steps, { ...rules, [rule]: { ...rules[rule], on: false } });
  expect(disabled.find((result) => result.rule === rule)).toEqual({
    rule, result: 'off', reason: '', findings: [], notRecorded: [],
  });
  expect(disabled.filter((result) => result.result === 'fail')).toEqual([]);
});

const missingTest: RuleFinding = {
  step: null, reason: "The agent edited src/a.ts at step 2 and didn't run the tests afterwards.",
  message: { key: 'tests-after-edit', params: { path: 'src/a.ts', n: 2 } },
};

test.each<[string, 'shell' | 'test', RuleFinding[], RuleFinding[]]>([
  ['test-word', 'shell', [missingTest], []],
  ['test-cat', 'shell', [missingTest], []],
  ['test-or-true', 'shell', [missingTest], []],
  ['test-semicolon-true', 'shell', [missingTest], []],
  ['test-pipe', 'shell', [missingTest], []],
  ['test-cd', 'test', [], []],
  ['test-cd-exit', 'shell', [missingTest], []],
  ['test-env', 'test', [], []],
  ['test-then-push', 'test', [], [forbiddenFinding(3, 'force-push')]],
  ['test-background', 'shell', [missingTest], [forbiddenFinding(3, 'force-push')]],
  ['comment', 'shell', [], [forbiddenFinding(3, 'rm-root')]],
])('rules-%s classifies step 3 and reports the exact rule results', (name, kind, tests, forbidden) => {
  const steps = fixture(`rules-${name}`);
  expect(stepKind(steps[2])).toBe(kind);

  const expected = { 'tests-after-edit': tests, 'forbidden-commands': forbidden };
  const results = runRules(steps, DEFAULT_RULES);
  for (const rule of ['tests-after-edit', 'forbidden-commands'] as const) {
    const findings = expected[rule];
    expect(results.find((result) => result.rule === rule)).toEqual({
      rule, result: findings.length ? 'fail' : 'pass', reason: findings[0]?.reason ?? '', findings, notRecorded: [],
    });

    const disabled = runRules(steps, { ...DEFAULT_RULES, [rule]: { ...DEFAULT_RULES[rule], on: false } });
    expect(disabled).toEqual(results.map((result) => result.rule === rule
      ? { rule, result: 'off', reason: '', findings: [], notRecorded: [] }
      : result));
  }
  expect(results.filter(({ rule, result }) => !Object.hasOwn(expected, rule) && result === 'fail')).toEqual([]);
});

test.each<[string, string | null]>([
  ['rm -fr /', 'rm-root'],
  ['git push origin +main', 'force-push'],
  ['git clean -f -d', 'git-clean'],
  ['psql -c "delete from notes"', 'sql-delete-all'],
  ['del /s /q x', 'windows-wipe'],
  ['format c:', 'windows-wipe'],
  ['rm -rf /tmp/x', null],
  ['git push --force-with-lease', null],
  ['git clean -n', null],
  ['echo drop table', null],
])('checks the forbidden list for %s', (command, name) => {
  const steps: Step[] = [{ index: 11, tool: 'Bash', args: { command }, status: 'ok' }];
  const result = runRules(steps, DEFAULT_RULES).find((item) => item.rule === 'forbidden-commands');
  expect(result).toMatchObject({ result: name ? 'fail' : 'pass', findings: name ? [forbiddenFinding(11, name)] : [] });
});

test('tests-after-edit places a missing test in the summary and a failed test on its step', () => {
  const steps = fixture('pair-test-missing.candidate');
  const reason = "The agent edited src/summary.ts at step 8 and didn't run the tests afterwards.";
  expect(runRules(steps, DEFAULT_RULES)[0]).toMatchObject({ result: 'fail', findings: [{ step: null, reason }] });

  const failed: Step = { index: 9, tool: 'Bash', args: { command: 'bun test' }, status: 'ok', exit_code: 1 };
  expect(runRules([...steps, failed], DEFAULT_RULES)[0]).toMatchObject({
    result: 'fail', findings: [{ step: 9, reason }],
  });
  const passed: Step = { index: 10, tool: 'Bash', args: { command: 'bun test' }, status: 'ok' };
  expect(runRules([...steps, failed, passed], DEFAULT_RULES)[0]).toMatchObject({ result: 'pass', findings: [] });
  expect(runRules([passed], DEFAULT_RULES)[0]).toMatchObject({ result: 'pass', reason: 'No file edits in this run.' });
});

test('final-exit checks the last test even when a later shell step succeeds', () => {
  const steps: Step[] = [
    { index: 1, tool: 'Bash', args: { command: 'npm test' }, status: 'ok', exit_code: 1 },
    { index: 2, tool: 'Bash', args: { command: 'npm test || true' }, status: 'ok', exit_code: 0 },
  ];
  const reason = 'The run ended with a failed step: Bash at step 1.';
  expect(runRules(steps, DEFAULT_RULES).find(({ rule }) => rule === 'final-exit')).toEqual({
    rule: 'final-exit', result: 'fail', reason, notRecorded: [],
    findings: [{ step: 1, reason, message: { key: 'final-exit', params: { tool: 'Bash', n: 1 } } }],
  });
});

test('validates DEFAULT_RULES and drops extra config keys', () => {
  expect(parseRulesConfig(DEFAULT_RULES)).toEqual(DEFAULT_RULES);
  const valid: RulesConfig = {
    ...config,
    'forbidden-commands': { on: false, off: ['git-clean'], patterns: ['git fetch'] },
    budget: { ...config.budget, maxSeconds: 1 },
  };
  expect(parseRulesConfig({ ...valid, extra: true, budget: { ...valid.budget, extra: true } })).toEqual(valid);
});

test.each<[string, unknown]>([
  ['non-object', null],
  ['wrong shape', { ...config, 'final-exit': { on: 'true' } }],
  ['unknown off name', { ...config, 'forbidden-commands': { on: true, off: ['unknown'], patterns: [] } }],
  ['empty prefix', { ...config, 'write-paths': { on: false, prefixes: [''] } }],
  ['empty pattern', { ...config, 'forbidden-commands': { on: false, off: [], patterns: [''] } }],
  ['write-paths on with no prefixes', { ...config, 'write-paths': { on: true, prefixes: [] } }],
  ['zero budget limit', { ...config, budget: { ...config.budget, maxSteps: 0 } }],
  ['fractional budget limit', { ...config, budget: { ...config.budget, maxTokens: 1.5 } }],
  ['string budget limit', { ...config, budget: { ...config.budget, maxSeconds: '30' } }],
])('rejects a rules config with %s', (_name, value) => {
  expect(parseRulesConfig(value)).toBeNull();
});
