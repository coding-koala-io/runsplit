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
export type CommandSegment = { text: string; words: string[]; separatorsAfter: CommandSeparator[] };

export function rawShellCommand({ args }: Pick<Step, 'args'>): string | undefined {
  const command = typeof args.command === 'string' ? args.command : args.cmd;
  return typeof command === 'string' ? command : undefined;
}

export function commandSegments(command: string): CommandSegment[] {
  const pieces = command.trim().split(/(&&|\|\||\|&|\||&|;|\r\n|\r|\n)/);
  const segments: CommandSegment[] = [];
  let segment: CommandSegment | undefined;
  for (let index = 0; index < pieces.length; index += 2) {
    const text = pieces[index].toLowerCase().trim().replace(/\s+/g, ' ');
    if (text) {
      segment = { text, words: text.split(' '), separatorsAfter: [] };
      segments.push(segment);
    }
    const separator = pieces[index + 1] as CommandSeparator | '\r\n' | '\r' | undefined;
    if (segment && separator) {
      segment.separatorsAfter.push(separator === '\r' || separator === '\r\n' ? '\n' : separator);
    }
  }
  return segments;
}

export function isTestCommand(command: string): boolean {
  const segments = commandSegments(command);
  const candidate = segments.findIndex(({ words }) => words[0] !== 'cd');
  if (candidate === -1) return false;

  const { words } = segments[candidate];
  let firstWord = 0;
  for (const word of words) {
    if (!/^[a-z_][a-z0-9_]*=/.test(word) && word !== 'time' && word !== 'sudo' && word !== 'env') break;
    firstWord++;
  }
  const testCommand = words.slice(firstWord).join(' ');
  return TEST_COMMANDS.some((test) => testCommand === test || testCommand.startsWith(test + ' ')) &&
    segments.slice(candidate).every(({ separatorsAfter }) => separatorsAfter.every((separator) => separator === '&&'));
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
