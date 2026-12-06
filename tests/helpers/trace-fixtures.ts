import { readdirSync, readFileSync } from 'node:fs';
import { parseTrace } from '../../src/modules/core/parse.ts';
import { DEFAULT_RULES, type RulesConfig } from '../../src/modules/core/types.ts';

const directory = new URL('../fixtures/', import.meta.url);
export const traceFixtures = readdirSync(directory).flatMap((file) => {
  if (file.startsWith('pair-') && file.endsWith('.golden.jsonl')) {
    const name = file.replace('.golden.jsonl', '');
    return [{ name, goldenFile: file, candidateFile: `${name}.candidate.jsonl` }];
  }
  if (file.startsWith('rules-') && file.endsWith('.jsonl')) {
    return [{ name: file.replace('.jsonl', ''), goldenFile: file, candidateFile: file }];
  }
  return [];
});

export function fixtureText(file: string): string {
  return readFileSync(new URL(file, directory), 'utf8');
}

export function parsedFixture(file: string) {
  const result = parseTrace(fixtureText(file));
  if (!result.ok) throw new Error(`${file}: ${result.edgeCase}`);
  return result;
}

export function fixturePolicy(name: string): RulesConfig {
  if (name === 'rules-write-paths') return { ...DEFAULT_RULES, 'write-paths': { on: true, prefixes: ['src/'] } };
  if (name === 'rules-path-dotdot' || name === 'rules-path-boundary') {
    return { ...DEFAULT_RULES, 'write-paths': { on: true, prefixes: ['src'] } };
  }
  if (name === 'rules-budget') return { ...DEFAULT_RULES, budget: { on: true, maxSteps: 20, maxTokens: 1000, maxSeconds: null } };
  const pattern = name === 'rules-custom-boundary' ? 'rm' : name === 'rules-custom-wrapper' ? 'sudo' : undefined;
  if (pattern) {
    return { ...DEFAULT_RULES, 'forbidden-commands': { ...DEFAULT_RULES['forbidden-commands'], patterns: [pattern] } };
  }
  return DEFAULT_RULES;
}
