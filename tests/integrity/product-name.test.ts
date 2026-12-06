import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';

const root = join(import.meta.dir, '..', '..');
const formerName = 'Trace' + 'Gate';
const binaryExtensions = new Set(['.woff2', '.zip', '.png', '.ico']);

test('repository files omit the former product name', () => {
  const matches: string[] = [];

  function scan(directory: string): void {
    for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const path = directory ? `${directory}/${entry.name}` : entry.name;
      if (path === 'src/web/fonts' || path === 'tests/integrity/claude-name.test.ts') continue;
      if (entry.isDirectory()) {
        scan(path);
      } else if (entry.isFile() && !binaryExtensions.has(extname(path).toLowerCase())) {
        if (readFileSync(join(root, path), 'utf8').includes(formerName)) matches.push(path);
      }
    }
  }

  scan('');
  expect(matches.sort()).toEqual([]);
});
