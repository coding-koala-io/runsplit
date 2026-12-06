import { readFile } from 'node:fs/promises';
import { readConfig } from './modules/config/index.ts';
import { say } from './modules/copy/messages.ts';
import { resultLines } from './modules/core/report.ts';
import { createLogger, type Logger } from './modules/log/index.ts';
import { addRun } from './modules/runs/index.ts';
import { openStore, type Store } from './modules/store/index.ts';

export async function runGateCli(
  argv: string[],
  deps: { store: Store | null; log: Logger; out: (line: string) => void; readFile: (path: string) => Promise<string> },
): Promise<number> {
  const { out, store, log } = deps;
  if (argv.length === 1 && argv[0] === '--help') {
    out(say('gate-usage'));
    out(say('upload-warning'));
    return 0;
  }

  const [slug, file, option, label] = argv;
  if (!slug || slug.startsWith('-') || !file || file.startsWith('-') ||
      (argv.length !== 2 && (argv.length !== 4 || option !== '--label' || label === undefined))) {
    out(say('gate-usage'));
    return 2;
  }
  if (!store) {
    out(say('db-down'));
    return 2;
  }

  let text: string;
  try {
    text = await deps.readFile(file);
  } catch {
    out(say('file-unreadable', { file }));
    return 2;
  }

  const outcome = await addRun(store, log, { slug, text, label, channel: 'cli' });
  if (!outcome.ok) {
    out(outcome.message);
    return 2;
  }
  for (const line of resultLines(outcome.evaluation)) out(line);
  for (const notice of outcome.notices) out(notice);
  if (outcome.suiteCreated) out(say('suite-created', { slug: outcome.suite.slug }));
  return outcome.evaluation.verdict === 'FAIL' ? 1 : 0;
}

if (import.meta.main) {
  const log = createLogger();
  let store: Store | null = null;
  let code = 2;
  try {
    const databaseUrl = readConfig().databaseUrl.trim();
    store = databaseUrl ? openStore(databaseUrl) : null;
    code = await runGateCli(process.argv.slice(2), { store, log, out: console.log, readFile: (file) => readFile(file, 'utf8') });
  } catch {
    log.event('server-error');
    console.log(say('server-error'));
  } finally {
    try {
      await store?.close();
    } catch {
      log.event('server-error');
    }
  }
  process.exit(code);
}
