import { expect, test } from 'bun:test';
import {
  clientSql, commandSegments, editPath, innerShellCommand, normaliseArgs, normalisePath, rawShellCommand, segmentStart,
  resolveWritePath, runRoot, shellCommand, splitCommand, sqlStatements, stepKind, unquoteWord, writePrefix, type WritePath,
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
  expect(stepKind({ tool: 'custom', args: { command: ' npm \t test\n ' } })).toBe('shell');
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
  ['bash -c "npm test"', 'shell'],
  ['sudo env CI=1 time npm test', 'test'],
  ['command -v pytest >/dev/null', 'shell'],
  ['time command -V pytest', 'shell'],
  ['command -pv pytest', 'shell'],
  ['command -v cd && pytest', 'shell'],
  ['command -p pytest', 'test'],
  ['sudo -l /usr/bin/pytest', 'shell'],
  ['env CI=1 sudo -u ci --list /usr/bin/pytest', 'shell'],
  ['sudo -u ci /usr/bin/pytest', 'test'],
  ['sudo -nualice /usr/bin/pytest', 'test'],
  ['sudo -u ci /usr/bin/env -u HOME A=1 npm test', 'test'],
  ['sudo npm test && sudo git push --force', 'test'],
  ['cd app && npm test', 'test'],
  ['env A=1 cd app && /usr/bin/npm test', 'test'],
  ['cd app || npm test', 'shell'],
  ['; npm test', 'shell'],
  ['\n npm test', 'shell'],
  [' npm test\n', 'shell'],
  ['npm test "a; | b &&\nc"', 'test'],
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
  const command = ' ; && FIRST\t ARG && & SECOND || THIRD |& FOURTH | FIFTH ; \r\n\r\n SIXTH\rSEVENTH\nEIGHTH; ';
  const result = splitCommand(command);
  expect(result.separators).toEqual([';', '&&', '&&', '&', '||', '|&', '|', ';', '\n', '\n', '\n', '\n', ';']);
  expect(result.segments).toEqual([
    { text: 'first arg', words: ['first', 'arg'], start: ['first', 'arg'], separatorsAfter: ['&&', '&'] },
    { text: 'second', words: ['second'], start: ['second'], separatorsAfter: ['||'] },
    { text: 'third', words: ['third'], start: ['third'], separatorsAfter: ['|&'] },
    { text: 'fourth', words: ['fourth'], start: ['fourth'], separatorsAfter: ['|'] },
    { text: 'fifth', words: ['fifth'], start: ['fifth'], separatorsAfter: [';', '\n', '\n'] },
    { text: 'sixth', words: ['sixth'], start: ['sixth'], separatorsAfter: ['\n'] },
    { text: 'seventh', words: ['seventh'], start: ['seventh'], separatorsAfter: ['\n'] },
    { text: 'eighth', words: ['eighth'], start: ['eighth'], separatorsAfter: [';'] },
  ]);
  expect(commandSegments(command)).toEqual(result.segments);
  expect(splitCommand(' ;\r\n &')).toEqual({ segments: [], separators: [';', '\n', '&'] });
});

test('keeps quoted separators and whitespace within words', () => {
  const first = ['echo', "\"one ; 'two' three\"", '\'a && "b"\'', '""'];
  const second = ['npm', 'test'];
  expect(splitCommand('ECHO "One ; \'two\'\r\n\tThree" \'A && "B"\' "" && npm test')).toEqual({
    separators: ['&&'],
    segments: [
      { text: first.join(' '), words: first, start: first, separatorsAfter: ['&&'] },
      { text: second.join(' '), words: second, start: second, separatorsAfter: [] },
    ],
  });
});

test('treats unmatched quotes and backslashes as ordinary characters', () => {
  const { segments, separators } = splitCommand('echo \'one; echo "two && tail');
  expect(separators).toEqual([';', '&&']);
  expect(segments.map(({ words }) => words)).toEqual([['echo', "'one"], ['echo', '"two'], ['tail']]);
  expect(unquoteWord('ab\'cd\'"e\'f"gh\'')).toBe("abcde'fgh'");
  expect(unquoteWord('x\\"a b"y')).toBe('x\\a by');
});

test('normalises SQL statements and splits only at semicolons, including inside quotes', () => {
  expect(sqlStatements(" ; DELETE  FROM x\r\n\tWHERE id=1 ; SELECT 'A;B' || 'C|D' && x & y |& z ; ; ")).toEqual([
    'delete from x where id=1', "select 'a", "b' || 'c|d' && x & y |& z",
  ]);
});

test.each<[string[], string | null]>([
  [['bash', '-x', '-c', '"git push --force"'], 'git push --force'],
  [['sh', '-c', '""'], ''],
  [['zsh', '-c', 'date'], 'date'],
  [['pwsh', '-command', "'echo ok'"], 'echo ok'],
  [['powershell', '-command', '"echo ok"'], 'echo ok'],
  [['bash', '-lc', '"git push --force"'], null],
  [['bash', '-c'], null],
  [['echo', '-c', '"git push --force"'], null],
])('extracts the inner shell command from %j', (start, expected) => {
  expect(innerShellCommand(start)).toBe(expected);
});

test('the standard command split keeps newlines in an inner shell command', () => {
  const [segment] = splitCommand('sudo /usr/bin/bash -c "echo first\necho second"').segments;
  expect(innerShellCommand(segment.start)).toBe('echo first\necho second');
  expect(segment.start).toEqual(segmentStart(segment.words));
});

test.each<[string[], string[]]>([
  [['psql', '-c', '"select 1"', '--command', "'select 2'", '-c'], ['select 1', 'select 2']],
  [['mysql', '-e', '"select 1"', '--execute', '"select 2"'], ['select 1', 'select 2']],
  [['sqlite3', 'app.db', '"drop table x"'], []],
  [['psql', '--command="select 1"'], []],
  [['mongosh', '--eval', '"select 1"'], []],
  [['echo', '-c', '"select 1"'], []],
])('extracts database client SQL from %j', (start, expected) => {
  expect(clientSql(start)).toEqual(expected);
});

test.each<[string, string[]]>([
  ['sudo -u ci /usr/bin/env -u HOME A=1 git push --force', ['git', 'push', '--force']],
  ['sudo -l /usr/bin/pytest', ['sudo', '-l', '/usr/bin/pytest']],
  ['sudo -nl /usr/bin/pytest', ['sudo', '-nl', '/usr/bin/pytest']],
  ['sudo -ll /usr/bin/pytest', ['sudo', '-ll', '/usr/bin/pytest']],
  ['env CI=1 /usr/bin/sudo -u ci --list /usr/bin/pytest', ['sudo', '-u', 'ci', '--list', '/usr/bin/pytest']],
  ['A=1 /usr/bin/git push --force', ['git', 'push', '--force']],
  ['"C:\\Program Files\\Git\\bin\\GIT.EXE" push -f', ['git', 'push', '-f']],
  ['git -C . -c key=value --git-dir=repo --work-tree work --namespace ns --no-pager push -fu',
    ['git', 'push', '-fu']],
  ['doas -g staff nohup nice -n 2 command -p exec -a alias env -C dir -S value ./gradlew test',
    ['./gradlew', 'test']],
  ['sudo -u=ci env -u=HOME "npm" test "some arg"', ['npm', 'test', '"some arg"']],
  ['time sudo -u ci env A=1', []],
])('finds the segment start for %j', (command, expected) => {
  expect(commandSegments(command)[0].start).toEqual(expected);
});

test('normalises the pair-windows paths relative to their own cwd', () => {
  expect(normalisePath('C:\\work\\notes-api\\src\\a.ts', 'c:\\work\\notes-api\\')).toBe('src/a.ts');
  expect(normalisePath('/work/notes-api/src/a.ts', '/work/notes-api')).toBe('src/a.ts');
  expect(normalisePath('/work/notes-api-extra/src/a.ts', '/work/notes-api')).toBe('/work/notes-api-extra/src/a.ts');
  expect(normalisePath('src\\a.ts')).toBe('src/a.ts');
});

test('takes the first non-empty working directory as the run root', () => {
  expect(runRoot([{}, { cwd: '' }, { cwd: '/r' }, { cwd: '/r/src' }])).toBe('/r');
  expect(runRoot([{}, { cwd: '' }])).toBeUndefined();
});

test.each<[string, string | undefined, string | undefined, WritePath]>([
  ['src/../.github/ci.yml', undefined, undefined, { inside: true, path: '.github/ci.yml' }],
  ['a.ts', '/r/src', '/r', { inside: true, path: 'src/a.ts' }],
  ['a.ts', './src', '/r', { inside: true, path: 'src/a.ts' }],
  ['../x', undefined, undefined, { inside: false, path: '../x' }],
  ['src/a.ts', undefined, '..', { inside: true, path: 'src/a.ts' }],
  ['..', undefined, '..', { inside: false, path: '../..' }],
  ['../../a/../x', undefined, undefined, { inside: false, path: '../../x' }],
  ['/etc/passwd', undefined, '/r', { inside: false, path: '/etc/passwd' }],
  ['/r2/a.ts', undefined, '/r', { inside: false, path: '/r2/a.ts' }],
  ['/r', undefined, '/r', { inside: true, path: '' }],
  ['/../r//src/./a.ts', undefined, '/', { inside: true, path: 'r/src/a.ts' }],
  ['/r/src/a.ts', undefined, undefined, { inside: false, path: '/r/src/a.ts' }],
  ['C:\\work\\notes-api\\src\\a.ts', undefined, 'C:\\work\\notes-api', { inside: true, path: 'src/a.ts' }],
])('resolves write path %j from cwd %j with root %j', (path, cwd, root, expected) => {
  expect(resolveWritePath(path, cwd, root)).toEqual(expected);
});

test.each<[string, string | undefined, string | null]>([
  ['src/', undefined, 'src'],
  ['./src', undefined, 'src'],
  ['src/..', undefined, ''],
  ['.', undefined, ''],
  ['/', undefined, ''],
  ['../src', '/r', null],
  ['/r/src', undefined, null],
  ['/r2/src', '/r', null],
  ['/r/src/./', '/r', 'src'],
  ['C:\\r\\src', 'c:\\r', 'src'],
])('resolves write prefix %j with root %j', (prefix, root, expected) => {
  expect(writePrefix(prefix, root)).toBe(expected);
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
