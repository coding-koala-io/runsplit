import { expect, test } from 'bun:test';
import {
  commandSegments, editPath, normaliseArgs, normalisePath, rawShellCommand, shellCommand, stepKind,
} from '../../src/modules/core/kinds.ts';

const toolKinds = [
  ['edit', [
    'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'str_replace_editor', 'str_replace_based_edit_tool',
    'apply_patch', 'write_file', 'edit_file', 'create_file',
  ]],
  ['shell', ['Bash', 'shell', 'run_terminal_cmd', 'exec_command', 'run_command', 'terminal']],
  ['read', ['Read', 'Grep', 'Glob', 'read_file', 'list_dir', 'search']],
  ['other', ['unknown']],
] as const;

for (const [kind, tools] of toolKinds) {
  for (const tool of tools) {
    test(tool + ' is ' + kind, () => expect(stepKind({ tool, args: {} })).toBe(kind));
  }
}

test('recognises edit arguments and requires both a path and content', () => {
  for (const file of ['file_path', 'path', 'filename', 'target_file']) {
    for (const content of ['content', 'new_string', 'patch', 'diff']) {
      expect(stepKind({ tool: 'custom', args: { [file]: 'a.ts', [content]: '' } })).toBe('edit');
    }
  }
  expect(stepKind({ tool: 'custom', args: { path: 'a.ts' } })).toBe('other');
  expect(stepKind({ tool: 'custom', args: { content: 'text' } })).toBe('other');
});

test('takes the first string path and command in priority order', () => {
  expect(editPath({ args: { target_file: 'd', filename: 'c', path: 'b', file_path: 'a' } })).toBe('a');
  expect(editPath({ args: { file_path: 9, path: 'b', filename: 'c' } })).toBe('b');
  expect(editPath({ args: { filename: 'c', target_file: 'd' } })).toBe('c');
  expect(editPath({ args: { target_file: 'd' } })).toBe('d');
  expect(editPath({ args: {} })).toBeUndefined();
  expect(shellCommand({ args: { command: ' npm \t test\n ', cmd: 'ls' } })).toBe('npm test');
  expect(shellCommand({ args: { command: null, cmd: ' ls  -a  ' } })).toBe('ls -a');
  expect(shellCommand({ args: { command: 3 } })).toBeUndefined();
  expect(rawShellCommand({ args: { command: ' npm \t test\n ', cmd: 'ls' } })).toBe(' npm \t test\n ');
  expect(rawShellCommand({ args: { command: null, cmd: ' ls  -a  ' } })).toBe(' ls  -a  ');
  expect(rawShellCommand({ args: { command: 3 } })).toBeUndefined();
  expect(stepKind({ tool: 'custom', args: { command: ' npm \t test\n ' } })).toBe('test');
  expect(stepKind({ tool: 'custom', args: { cmd: 'ls' } })).toBe('shell');
});

test.each([
  [16, 'npm test', 'test'],
  // Story #4491 requires a listed command at the start of the candidate.
  [17, 'pnpm exec vitest run', 'shell'],
  [18, 'bash -lc "npm test"', 'shell'],
  [19, './node_modules/.bin/jest', 'shell'],
  [20, 'test -x .venv/bin/pytest', 'shell'],
  [21, 'npm run build', 'shell'],
  [22, 'ls tests', 'shell'],
  [23, 'echo testing', 'shell'],
] as const)('test-kind row %i', (_row, command, expected) => {
  expect(stepKind({ tool: 'Bash', args: { command } })).toBe(expected);
});

test.each([
  'bun test', 'bunx vitest', 'bunx jest', 'npm test', 'npm t', 'npm run test', 'pnpm test',
  'pnpm run test', 'yarn test', 'yarn run test', 'npx vitest', 'npx jest', 'vitest', 'jest',
  'pytest', 'python -m pytest', 'python3 -m pytest', 'uv run pytest', 'poetry run pytest', 'go test',
  'cargo test', 'dotnet test', 'mvn test', 'gradle test', './gradlew test', 'phpunit', 'rspec',
])('classifies %j as a test', (command) => {
  expect(stepKind({ tool: 'Bash', args: { command } })).toBe('test');
});

test.each([
  ['npm tst', 'shell'],
  ['jestx', 'shell'],
  ['echo npm test', 'shell'],
  ['sudo env CI=1 time npm test', 'test'],
  [' npm test\n', 'test'],
  ['npm test\ngit status', 'shell'],
  ['npm test |& tee log', 'shell'],
  ['npm test && npm run lint', 'test'],
  ['npm test && npm run lint || true', 'shell'],
  ['npm test 2>&1', 'shell'],
  ['npm test;', 'shell'],
] as const)('classifies %j as %s', (command, expected) => {
  expect(stepKind({ tool: 'Bash', args: { command } })).toBe(expected);
});

test('normalises command segments and keeps every separator after each segment', () => {
  expect(commandSegments(' ; && FIRST\t ARG && & SECOND || THIRD |& FOURTH | FIFTH ; \r\n\r\n SIXTH\rSEVENTH\nEIGHTH; '))
    .toEqual([
      { text: 'first arg', words: ['first', 'arg'], separatorsAfter: ['&&', '&'] },
      { text: 'second', words: ['second'], separatorsAfter: ['||'] },
      { text: 'third', words: ['third'], separatorsAfter: ['|&'] },
      { text: 'fourth', words: ['fourth'], separatorsAfter: ['|'] },
      { text: 'fifth', words: ['fifth'], separatorsAfter: [';', '\n', '\n'] },
      { text: 'sixth', words: ['sixth'], separatorsAfter: ['\n'] },
      { text: 'seventh', words: ['seventh'], separatorsAfter: ['\n'] },
      { text: 'eighth', words: ['eighth'], separatorsAfter: [';'] },
    ]);
});

test('normalises the pair-windows paths relative to their own cwd', () => {
  expect(normalisePath('C:\\work\\notes-api\\src\\a.ts', 'c:\\work\\notes-api\\')).toBe('src/a.ts');
  expect(normalisePath('/work/notes-api/src/a.ts', '/work/notes-api')).toBe('src/a.ts');
  expect(normalisePath('/work/notes-api-extra/src/a.ts', '/work/notes-api')).toBe('/work/notes-api-extra/src/a.ts');
  expect(normalisePath('src\\a.ts')).toBe('src/a.ts');
});

test('sorts nested arguments, drops P4.3 fields and normalises path fields', () => {
  const args = {
    z: [{ timestamp: 1, trace_id: 'trace', tool_use_id: 'tool', id: 'id', span_id: 'span', call_id: 'call',
      time: 0, start_time: 1, end_time: 2, duration_ms: 1, tokens: 2, output: 'text',
      old_string: 'old', new_string: 'new', patch: 'patch', diff: 'diff', content: 'content',
      target_file: 'C:\\work\\src\\z.ts', b: null, a: true }],
    path: 'c:\\work\\b.ts',
    a: { filename: 'c:\\work\\a.ts', file_path: 'C:\\work\\other.ts', comment: 'C:\\work\\a.ts' },
  };
  expect(JSON.stringify(normaliseArgs(args, 'c:\\work'))).toBe(JSON.stringify({
    a: { comment: 'C:\\work\\a.ts', file_path: 'other.ts', filename: 'a.ts' },
    path: 'b.ts',
    z: [{ a: true, b: null, target_file: 'src/z.ts' }],
  }));
});
