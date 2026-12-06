import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'bun:test';
import ts from 'typescript';

test('core and copy depend only on each other and use no Bun API', () => {
  const modules = fileURLToPath(new URL('../../src/modules/', import.meta.url));
  const directories = ['core', 'copy'].map((name) => join(modules, name));
  const files = directories.flatMap((directory) => readdirSync(directory, { encoding: 'utf8', recursive: true })
    .filter((file) => file.endsWith('.ts')).map((file) => join(directory, file)));
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    expect(source).not.toMatch(/\bBun\b/);
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      expect(fileName).toMatch(/^\.\.?\//);
      expect(files).toContain(resolve(dirname(file), fileName));
    }
  }
});
