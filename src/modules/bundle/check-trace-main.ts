import { readFileSync } from 'node:fs';
import { say } from '../copy/messages.ts';
import { evaluate } from '../core/evaluate.ts';
import { parseGoldenTrace, parseTrace } from '../core/parse.ts';
import { resultLines } from '../core/report.ts';
import { parseRulesConfig } from '../core/rules.ts';
import type { ParseResult } from '../core/types.ts';

function readFile(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    console.error(say('file-unreadable', { file }));
    return null;
  }
}

function readTrace(file: string, parse: (text: string) => ParseResult) {
  const text = readFile(file);
  if (text === null) return null;
  const parsed = parse(text);
  if (!parsed.ok) {
    console.error(say(parsed.edgeCase, { n: parsed.line ?? 1 }));
    return null;
  }
  return parsed.steps;
}

function readPolicy(file: string) {
  const text = readFile(file);
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = null;
  }
  const rules = parseRulesConfig(value);
  if (rules === null) console.error(say('policy-invalid', { file }));
  return rules;
}

function main(args: string[]): number {
  if (args.length !== 3) {
    console.error(say('check-trace-usage'));
    return 2;
  }
  const [goldenFile, policyFile, candidateFile] = args;
  const golden = readTrace(goldenFile, parseGoldenTrace);
  if (golden === null) return 2;
  const candidate = readTrace(candidateFile, parseTrace);
  if (candidate === null) return 2;
  const rules = readPolicy(policyFile);
  if (rules === null) return 2;

  const evaluation = evaluate(candidate, golden, rules);
  console.log([...resultLines(evaluation), say('ci-exit-note')].join('\n'));
  return evaluation.verdict === 'PASS' ? 0 : 1;
}

process.exitCode = main(process.argv.slice(2));
