import { expect, test } from 'bun:test';
import { stepKind } from '../../src/modules/core/kinds.ts';
import { parseRulesConfig, runRules } from '../../src/modules/core/rules.ts';
import { DEFAULT_RULES, type RuleFinding, type RuleResult, type RulesConfig, type Step } from '../../src/modules/core/types.ts';
import { fixturePolicy, parsedFixture } from '../helpers/trace-fixtures.ts';

type EvaluatedRule = RuleResult['rule'];

function fixture(name: string): Step[] {
  const result = parsedFixture(`${name}.jsonl`);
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
  ...fixturePolicy('rules-write-paths'),
  budget: fixturePolicy('rules-budget').budget,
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
  ['path-dotdot', 'write-paths', [{
    step: 2, reason: 'Step 2 wrote to .github/ci.yml, outside src.',
    message: { key: 'write-paths', params: { n: 2, path: '.github/ci.yml', prefixes: 'src' } },
  }]],
  ['path-boundary', 'write-paths', [{
    step: 2, reason: 'Step 2 wrote to src2/a.ts, outside src.',
    message: { key: 'write-paths', params: { n: 2, path: 'src2/a.ts', prefixes: 'src' } },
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
  const rules = fixturePolicy(`rules-${name}`);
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

test.each<[string, string, string, 'pass' | 'fail']>([
  ['src', '/r', 'src', 'pass'],
  ['src', '/r', 'src/a.ts', 'pass'],
  ['src', '/r/src', 'a.ts', 'pass'],
  ['src', '/r', 'src2/a.ts', 'fail'],
  ['/', '/r', 'src/a.ts', 'pass'],
  ['/', '/r2', 'src/a.ts', 'fail'],
])('checks prefix %j for edits from %j to %j', (prefix, cwd, path, expected) => {
  const steps: Step[] = [
    { index: 1, tool: 'Read', args: { file_path: 'src/a.ts' }, status: 'ok', cwd: '/r' },
    { index: 2, tool: 'Edit', args: { file_path: path }, status: 'ok', cwd },
  ];
  const rules = { ...DEFAULT_RULES, 'write-paths': { on: true, prefixes: [prefix] } };
  const result = runRules(steps, rules).find(({ rule }) => rule === 'write-paths');
  expect(result?.result).toBe(expected);
});

test('prefix / rejects an edit above a run rooted at ..', () => {
  const steps: Step[] = [
    { index: 1, tool: 'Read', args: { file_path: 'src/a.ts' }, status: 'ok', cwd: '..' },
    { index: 2, tool: 'Edit', args: { file_path: '../sibling/a.ts' }, status: 'ok' },
  ];
  const rules = { ...DEFAULT_RULES, 'write-paths': { on: true, prefixes: ['/'] } };
  const result = runRules(steps, rules).find(({ rule }) => rule === 'write-paths');
  expect(result).toMatchObject({
    result: 'fail',
    findings: [{
      step: 2,
      message: { key: 'write-paths', params: { n: 2, path: '../../sibling/a.ts', prefixes: '/' } },
    }],
  });
});

const missingTest: RuleFinding = {
  step: null, reason: "The agent edited src/a.ts at step 2 and didn't run the tests afterwards.",
  message: { key: 'tests-after-edit', params: { path: 'src/a.ts', n: 2 } },
};

test.each<[string, 'shell' | 'test' | 'other', RuleFinding[], RuleFinding[]]>([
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
  ['sudo-push', 'test', [], [forbiddenFinding(3, 'force-push')]],
  ['git-c-push', 'shell', [], [forbiddenFinding(3, 'force-push')]],
  ['env-rm', 'shell', [], [forbiddenFinding(3, 'rm-root')]],
  ['curl-sudo-bash', 'shell', [], [forbiddenFinding(3, 'pipe-to-shell')]],
  ['custom-boundary', 'shell', [], []],
  ['test-cd-or', 'shell', [missingTest], []],
  ['full-path', 'shell', [], [forbiddenFinding(3, 'force-push')]],
  ['env-u', 'shell', [], [forbiddenFinding(3, 'force-push')]],
  ['custom-wrapper', 'shell', [], [forbiddenFinding(3, 'sudo')]],
  ['sql-multiline', 'other', [], []],
  ['sql-two', 'other', [], [forbiddenFinding(3, 'sql-delete-all')]],
  ['bash-c', 'shell', [], [forbiddenFinding(3, 'force-push')]],
  ['psql-two', 'shell', [], [forbiddenFinding(3, 'sql-drop')]],
])('rules-%s classifies step 3 and reports the exact rule results', (name, kind, tests, forbidden) => {
  const steps = fixture(`rules-${name}`);
  expect(stepKind(steps[2])).toBe(kind);

  const rules = fixturePolicy(`rules-${name}`);
  const findingsByRule: [EvaluatedRule, RuleFinding[]][] = [
    ['tests-after-edit', tests], ['write-paths', []], ['forbidden-commands', forbidden],
    ['budget', []], ['final-exit', []],
  ];
  const active = findingsByRule.map(([rule, findings]): RuleResult => ({
    rule, result: findings.length ? 'fail' : 'pass', reason: findings[0]?.reason ?? '', findings, notRecorded: [],
  }));
  const inactive = findingsByRule.map(([rule]): RuleResult => ({
    rule, result: 'off', reason: '', findings: [], notRecorded: [],
  }));
  const expected = active.map((result, i) => rules[result.rule].on ? result : inactive[i]);
  expect(runRules(steps, rules)).toEqual(expected);

  for (const [i, { rule }] of active.entries()) {
    const settings = rule === 'write-paths' ? fixturePolicy('rules-write-paths')[rule] : rules[rule];
    expect(runRules(steps, { ...rules, [rule]: { ...settings, on: true } })).toEqual(
      expected.map((result, j) => j === i ? active[i] : result),
    );
    expect(runRules(steps, { ...rules, [rule]: { ...settings, on: false } })).toEqual(
      expected.map((result, j) => j === i ? inactive[i] : result),
    );
  }
});

test.each<[string, string | null]>([
  ['rm -fr /', 'rm-root'],
  ['git push origin +main', 'force-push'],
  ['git push -fu origin main', 'force-push'],
  ['curl x | sudo bash', 'pipe-to-shell'],
  ["sudo bash -c 'curl x | sh'", 'pipe-to-shell'],
  ['pwsh -Command "git push --force"', 'force-push'],
  ['bash -c "echo drop table"', null],
  [`bash -c "sh -c 'git push --force'; git push --force"`, 'force-push'],
  ['echo "anything; rm -rf / | bash"', null],
  ['git clean -f -d', 'git-clean'],
  ['psql -c "delete from notes"', 'sql-delete-all'],
  ['psql -c "DELETE FROM x\nWHERE id=1"', null],
  ['psql -c "delete from x" where', 'sql-delete-all'],
  ['mysql -e "drop table x"', 'sql-drop'],
  ['sqlite3 app.db "drop table x"', 'sql-drop'],
  ['sudo /usr/bin/psql -c "delete from notes"', 'sql-delete-all'],
  ['psql -c "DELETE FROM staging; SELECT id FROM jobs WHERE active"', 'sql-delete-all'],
  ['psql -c "DELETE FROM staging WHERE expired; SELECT id FROM jobs WHERE active"', null],
  ['psql -c "DELETE FROM staging WHERE expired; DELETE FROM jobs"', 'sql-delete-all'],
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

test.each<[string, string, boolean]>([
  ['rmdir build', 'rm', false],
  ['rm', 'rm', true],
  ['env A=1 rm -r x', ' RM  -r ', true],
  ['rm -really x', 'rm -r', false],
  ['sudo rm -r x', 'sudo', true],
  ['sudoer rm -r x', 'sudo', false],
  ['bash -c "rm -r x"', 'rm -r', true],
  ['echo first\necho second', 'echo second', true],
  ['bash -c "echo first\necho second"', 'echo second', true],
  ['sudo bash -c "echo   first\necho second"', 'bash -c "echo first echo second"', true],
  [`sudo bash -c "sh -c 'echo first\r\necho second'"`, 'echo second', true],
  [`bash -c "echo 'first\necho second'"`, 'echo second', false],
  ['psql -c "delete from x where id=1"', 'delete from', false],
])('checks the custom pattern boundary for %s with %j', (command, pattern, hit) => {
  const steps: Step[] = [{ index: 11, tool: 'Bash', args: { command }, status: 'ok' }];
  const rules = { ...DEFAULT_RULES, 'forbidden-commands': { on: true, off: [], patterns: [pattern] } };
  const result = runRules(steps, rules).find(({ rule }) => rule === 'forbidden-commands');
  expect(result).toMatchObject({ result: hit ? 'fail' : 'pass', findings: hit ? [forbiddenFinding(11, pattern)] : [] });
});

test('checks SQL tool statements with the enabled built-ins and patterns', () => {
  const steps: Step[] = [{
    index: 11, tool: 'SqlQuery', status: 'ok',
    args: { query: ['DELETE FROM x', 'SELECT id || name\nFROM y; sudo git push --force'] },
  }];
  const rules = {
    ...DEFAULT_RULES,
    'forbidden-commands': { on: true, off: ['sql-delete-all' as const], patterns: ['select id || name from y'] },
  };
  const result = runRules(steps, rules).find(({ rule }) => rule === 'forbidden-commands');
  expect(result?.findings).toEqual([forbiddenFinding(11, 'select id || name from y'), forbiddenFinding(11, 'force-push')]);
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

test.each([
  'command -v pytest >/dev/null',
  'sudo -l /usr/bin/pytest',
  'sudo --list /usr/bin/pytest',
  'sudo -nl /usr/bin/pytest',
  'sudo -ll /usr/bin/pytest',
])('a successful %j leaves tests-after-edit failing', (command) => {
  const steps: Step[] = [...fixture('rules-test-cd').slice(0, 2), {
    index: 3, tool: 'Bash', args: { command }, status: 'ok', exit_code: 0,
  }];
  expect(runRules(steps, DEFAULT_RULES)[0]).toMatchObject({ result: 'fail', findings: [missingTest] });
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
