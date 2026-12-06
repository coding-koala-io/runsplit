import { readdirSync, readFileSync } from 'node:fs';
import { parseTrace } from '../../src/modules/core/parse.ts';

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
