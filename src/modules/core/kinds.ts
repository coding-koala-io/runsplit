import type { Step, StepKind } from './types.ts';

const EDIT_TOOLS = new Set([
  'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'str_replace_editor', 'str_replace_based_edit_tool',
  'apply_patch', 'write_file', 'edit_file', 'create_file',
]);
const SHELL_TOOLS = new Set(['Bash', 'shell', 'run_terminal_cmd', 'exec_command', 'run_command', 'terminal']);
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'read_file', 'list_dir', 'search']);
const TEST_COMMANDS = [
  'bun test', 'bunx vitest', 'bunx jest', 'npm test', 'npm t', 'npm run test', 'pnpm test',
  'pnpm run test', 'yarn test', 'yarn run test', 'npx vitest', 'npx jest', 'vitest', 'jest',
  'pytest', 'python -m pytest', 'python3 -m pytest', 'uv run pytest', 'poetry run pytest', 'go test',
  'cargo test', 'dotnet test', 'mvn test', 'gradle test', './gradlew test', 'phpunit', 'rspec',
];
const PATH_KEYS = ['file_path', 'path', 'filename', 'target_file'];
const EDIT_CONTENT_KEYS = ['content', 'new_string', 'patch', 'diff'];
const IGNORED_KEYS = new Set([
  'id', 'tool_use_id', 'call_id', 'span_id', 'trace_id', 'timestamp', 'time', 'start_time', 'end_time',
  'duration_ms', 'tokens', 'output', ...EDIT_CONTENT_KEYS, 'old_string',
]);

export function editPath({ args }: Pick<Step, 'args'>): string | undefined {
  for (const key of PATH_KEYS) {
    const path = args[key];
    if (typeof path === 'string') return path;
  }
}

export function shellCommand({ args }: Pick<Step, 'args'>): string | undefined {
  const command = typeof args.command === 'string' ? args.command : args.cmd;
  return typeof command === 'string' ? command.trim().replace(/\s+/g, ' ') : undefined;
}

export type CommandSeparator = ';' | '&&' | '||' | '|&' | '|' | '&' | '\n';
export type CommandSegment = { text: string; words: string[]; start: string[]; separatorsAfter: CommandSeparator[] };

const WRAPPER_OPTIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ['sudo', ['-u', '-g']],
  ['doas', ['-u', '-g']],
  ['env', ['-u', '-c', '-s']],
  ['time', []],
  ['nohup', []],
  ['nice', ['-n']],
  ['command', []],
  ['exec', ['-a']],
]);
const WRAPPER_INSPECTION_OPTIONS: ReadonlyMap<string, RegExp> = new Map([
  ['command', /^-p*v[pv]*$/],
  // Sudo list mode allows A, B, k, N, n and S before l in the same group. The words are lower-cased.
  ['sudo', /^(?:--list$|-[abkns]*l)/],
]);
const GIT_OPTIONS = ['-c', '--git-dir', '--work-tree', '--namespace'];
const ASSIGNMENT = /^[a-z_][a-z0-9_]*=/;
const COMMAND_SHELLS = new Set(['sh', 'bash', 'zsh', 'pwsh', 'powershell']);
const SQL_OPTIONS = new Set(['-c', '-e', '--command', '--execute']);
export const SQL_CLIENTS: ReadonlySet<string> = new Set(['psql', 'mysql', 'sqlite3', 'sqlcmd', 'mongosh']);

export function rawShellCommand({ args }: Pick<Step, 'args'>): string | undefined {
  const command = typeof args.command === 'string' ? args.command : args.cmd;
  return typeof command === 'string' ? command : undefined;
}

export function unquoteWord(word: string): string {
  return word.replace(/'([^']*)'|"([^"]*)"/g, (_pair, single, double) => single ?? double);
}

function skipOptions(words: string[], index: number, optionsWithValue: readonly string[], stopAt?: RegExp): number {
  while (words[index]?.startsWith('-')) {
    if (stopAt?.test(words[index])) break;
    // Only the exact option spelling consumes another word. An attached value stays with the option.
    index += optionsWithValue.includes(words[index]) ? 2 : 1;
  }
  return index;
}

export function segmentStart(words: string[]): string[] {
  let index = 0;
  while (index < words.length) {
    let program = unquoteWord(words[index]);
    if (/^(?:\/|[a-z]:)/i.test(program)) {
      program = program.slice(Math.max(program.lastIndexOf('/'), program.lastIndexOf('\\')) + 1).replace(/\.exe$/, '');
    }
    if (ASSIGNMENT.test(program)) {
      index++;
      continue;
    }
    const options = WRAPPER_OPTIONS.get(program);
    if (options) {
      const next = skipOptions(words, index + 1, options, WRAPPER_INSPECTION_OPTIONS.get(program));
      if (words[next]?.startsWith('-')) {
        return [program, ...words.slice(index + 1)];
      }
      index = next;
      continue;
    }
    const args = program === 'git' ? skipOptions(words, index + 1, GIT_OPTIONS) : index + 1;
    return [program, ...words.slice(args)];
  }
  return [];
}

function separatorAt(command: string, index: number): CommandSeparator | undefined {
  const character = command[index];
  const next = command[index + 1];
  switch (character) {
    case '&': return next === '&' ? '&&' : '&';
    case '|':
      if (next === '|') return '||';
      return next === '&' ? '|&' : '|';
    case ';': return ';';
    case '\r':
    case '\n': return '\n';
  }
}

export function splitCommand(command: string): { segments: CommandSegment[]; separators: CommandSeparator[] } {
  const segments: CommandSegment[] = [];
  const separators: CommandSeparator[] = [];
  let segment: CommandSegment | undefined;
  let sourceWords: string[] = [];
  let wordStart = 0;

  function finishWord(end: number) {
    if (end > wordStart) sourceWords.push(command.slice(wordStart, end).toLowerCase());
  }

  function finishSegment() {
    if (sourceWords.length === 0) return;
    const words = sourceWords.map((word) => word.replace(/\s+/g, ' '));
    const start = segmentStart(words);
    segment = { text: words.join(' '), words, start, separatorsAfter: [] };
    const argument = innerShellArgumentIndex(start);
    if (argument !== -1) {
      // The arguments in start are a suffix of the segment's words.
      const wordIndex = sourceWords.length - start.length + argument;
      const sourceWord = sourceWords[wordIndex];
      if (/[\r\n]/.test(sourceWord)) {
        words[wordIndex] = sourceWord;
        start[argument] = sourceWord;
      }
    }
    segments.push(segment);
    sourceWords = [];
  }

  for (let index = 0; index < command.length; index++) {
    const character = command[index];
    if (character === "'" || character === '"') {
      const end = command.indexOf(character, index + 1);
      if (end !== -1) index = end;
      continue;
    }

    const separator = separatorAt(command, index);
    if (!separator && !/\s/.test(character)) continue;

    finishWord(index);
    if (separator) {
      finishSegment();
      separators.push(separator);
      segment?.separatorsAfter.push(separator);
      index += command[index] === '\r' && command[index + 1] === '\n' ? 1 : separator.length - 1;
    }
    wordStart = index + 1;
  }
  finishWord(command.length);
  finishSegment();
  return { segments, separators };
}

export function commandSegments(command: string): CommandSegment[] {
  return splitCommand(command).segments;
}

export function sqlStatements(text: string): string[] {
  return text.toLowerCase().split(';').map((statement) => statement.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

function innerShellArgumentIndex(start: string[]): number {
  if (!COMMAND_SHELLS.has(start[0])) return -1;
  for (let index = 1; index + 1 < start.length; index++) {
    if (start[index] === '-c' || start[index] === '-command') return index + 1;
  }
  return -1;
}

export function innerShellCommand(start: string[]): string | null {
  const index = innerShellArgumentIndex(start);
  return index === -1 ? null : unquoteWord(start[index]);
}

export function clientSql(start: string[]): string[] {
  if (!SQL_CLIENTS.has(start[0])) return [];
  const texts: string[] = [];
  for (let index = 1; index + 1 < start.length; index++) {
    if (SQL_OPTIONS.has(start[index])) texts.push(unquoteWord(start[index + 1]));
  }
  return texts;
}

export function isTestCommand(command: string): boolean {
  const { segments, separators } = splitCommand(command);
  const candidate = segments.find(({ start }) => start[0] !== 'cd');
  if (!candidate || !separators.every((separator) => separator === '&&')) return false;
  const testCommand = candidate.start.join(' ');
  return TEST_COMMANDS.some((test) => testCommand === test || testCommand.startsWith(test + ' '));
}

export function stepKind(step: Pick<Step, 'tool' | 'args'>): StepKind {
  if (EDIT_TOOLS.has(step.tool) ||
      (editPath(step) !== undefined && EDIT_CONTENT_KEYS.some((key) => Object.hasOwn(step.args, key)))) {
    return 'edit';
  }
  const command = rawShellCommand(step);
  if (SHELL_TOOLS.has(step.tool) || command !== undefined) {
    return command !== undefined && isTestCommand(command) ? 'test' : 'shell';
  }
  return READ_TOOLS.has(step.tool) ? 'read' : 'other';
}

function pathWithSlashes(path: string): string {
  return path.replaceAll('\\', '/').replace(/^[A-Z](?=:)/, (drive) => drive.toLowerCase());
}

export function normalisePath(path: string, cwd?: string): string {
  const normalised = pathWithSlashes(path);
  if (!cwd) return normalised;
  const prefix = pathWithSlashes(cwd).replace(/\/+$/, '') + '/';
  return normalised.startsWith(prefix) ? normalised.slice(prefix.length) : normalised;
}

const ABSOLUTE_PATH_START = /^(?:\/|[a-z]:)/i;
const PARENT_PATH_START = /^\.\.(?:\/|$)/;

function resolvePath(path: string, base?: string): string {
  let joined = pathWithSlashes(path);
  if (base && !ABSOLUTE_PATH_START.test(joined)) joined = base + '/' + joined;

  const start = joined.match(ABSOLUTE_PATH_START)?.[0] ?? '';
  const parts: string[] = [];
  for (const part of joined.slice(start.length).split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (parts.length && parts.at(-1) !== '..') parts.pop();
    else if (!start) parts.push(part);
  }

  const anchor = start.endsWith(':') ? start + '/' : start;
  return anchor + parts.join('/');
}

function pathFromRoot(path: string, root: string | undefined): string | null {
  if (!root) {
    return ABSOLUTE_PATH_START.test(path) || PARENT_PATH_START.test(path) ? null : path;
  }
  if (path === root) return '';
  const boundary = root.endsWith('/') ? root : root + '/';
  if (!path.startsWith(boundary)) return null;
  const relative = path.slice(boundary.length);
  return PARENT_PATH_START.test(relative) ? null : relative;
}

export function runRoot(steps: Pick<Step, 'cwd'>[]): string | undefined {
  return steps.find(({ cwd }) => typeof cwd === 'string' && cwd !== '')?.cwd;
}

export type WritePath = { inside: boolean; path: string };

export function resolveWritePath(path: string, cwd: string | undefined, root: string | undefined): WritePath {
  const resolvedRoot = root === undefined ? undefined : resolvePath(root);
  const base = cwd ? resolvePath(cwd, resolvedRoot) : resolvedRoot;
  const resolved = resolvePath(path, base);
  const relative = pathFromRoot(resolved, resolvedRoot);
  return { inside: relative !== null, path: relative ?? resolved };
}

export function writePrefix(prefix: string, root: string | undefined): string | null {
  const resolved = resolvePath(prefix);
  if (resolved === '/') return '';
  if (ABSOLUTE_PATH_START.test(resolved)) return pathFromRoot(resolved, root === undefined ? undefined : resolvePath(root));
  return PARENT_PATH_START.test(resolved) ? null : resolved;
}

function normaliseValue(value: unknown, cwd?: string): unknown {
  if (Array.isArray(value)) return value.map((item: unknown) => normaliseValue(item, cwd));
  if (value !== null && typeof value === 'object') return normaliseArgs(value as Record<string, unknown>, cwd);
  return value;
}

export function normaliseArgs(args: Record<string, unknown>, cwd?: string): Record<string, unknown> {
  return Object.fromEntries(Object.keys(args).sort().filter((key) => !IGNORED_KEYS.has(key)).map((key) => {
    const value = args[key];
    return [key, typeof value === 'string' && PATH_KEYS.includes(key)
      ? normalisePath(value, cwd)
      : normaliseValue(value, cwd)];
  }));
}
