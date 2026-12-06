import { hiddenLine, say } from '../copy/messages.ts';
import { formatSydney } from './time.ts';
import type { Evaluation, HiddenCounts, RuleResult, Step } from './types.ts';

function differenceLines({ comparison }: Evaluation): string[] {
  const first = comparison?.first;
  return first ? [say('first-difference', { n: first.step, kind: first.kind }), first.reason] : [];
}

function ruleDetails(rule: RuleResult): string[] {
  const lines = rule.result === 'fail' ? rule.findings.map(({ reason }) => reason) : [];
  return lines.concat(rule.notRecorded.map((unit) => say('report-not-recorded', {
    unit, note: say('not-recorded'),
  })));
}

export function resultLines(e: Evaluation): string[] {
  return [e.verdict, ...differenceLines(e), ...e.rules.flatMap(ruleDetails)];
}

function markdownText(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/[\\`*_\[\]<>&]/g, '\\$&');
}

export function diffReport(input: {
  suiteName: string;
  golden: { label: string; createdAt: Date };
  candidate: { label: string; createdAt: Date; hidden: HiddenCounts };
  evaluation: Evaluation;
}): string {
  const { suiteName, golden, candidate, evaluation } = input;
  const runParams = (run: typeof golden) => ({ label: markdownText(run.label), date: formatSydney(run.createdAt) });
  const rules = evaluation.rules.flatMap((rule) => {
    const details = ruleDetails(rule);
    if (rule.result === 'pass' && rule.reason) details.unshift(rule.reason);
    return [
      `- ${say('report-rule-result', { rule: rule.rule, result: rule.result })}`,
      ...details.map((line) => `  - ${markdownText(line)}`),
    ];
  });

  return [
    `# ${say('report-title')}`,
    '',
    `- ${say('report-suite', { label: markdownText(suiteName) })}`,
    `- ${say('report-golden', runParams(golden))}`,
    `- ${say('report-candidate', runParams(candidate))}`,
    '',
    evaluation.verdict,
    '',
    ...differenceLines(evaluation).flatMap((line) => [markdownText(line), '']),
    `## ${say('report-rule-results')}`,
    '',
    ...rules,
    '',
    hiddenLine(candidate.hidden),
    '',
    say('redaction-warning'),
    '',
    say('ci-exit-note'),
    '',
    say('comparison-warning'),
    '',
  ].join('\n');
}

export function goldenJsonl(steps: Step[]): string {
  return steps.map(({ tool, args, status, exit_code, output, tokens, duration_ms, cwd }) =>
    JSON.stringify({ tool, args, status, exit_code, output, tokens, duration_ms, cwd }) + '\n').join('');
}
