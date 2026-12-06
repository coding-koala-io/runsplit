import { readConfig } from './modules/config/index.ts';
import { say } from './modules/copy/messages.ts';
import { DatabaseUnavailable, openStore, type Store } from './modules/store/index.ts';
import { normaliseEmail } from './modules/waitlist/index.ts';

type RemoveCliDeps = {
  readConfig: () => { databaseUrl: string };
  openStore: (url: string) => Pick<Store, 'removeWaitlist' | 'close'>;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
};

export async function runRemoveCli(
  argv: readonly string[],
  deps: RemoveCliDeps = { readConfig, openStore, stdout: console.log, stderr: console.error },
): Promise<number> {
  const [rawEmail] = argv;
  if (rawEmail === undefined) {
    deps.stderr(say('waitlist-remove-usage'));
    return 2;
  }

  let removed: boolean;
  try {
    const databaseUrl = deps.readConfig().databaseUrl.trim();
    if (!databaseUrl) throw new DatabaseUnavailable();
    const store = deps.openStore(databaseUrl);
    try {
      removed = await store.removeWaitlist(normaliseEmail(rawEmail));
    } finally {
      await store.close();
    }
  } catch (error) {
    deps.stderr(say(error instanceof DatabaseUnavailable ? 'db-down' : 'waitlist-remove-failed'));
    return 2;
  }

  deps.stdout(say(removed ? 'waitlist-removed' : 'waitlist-not-found'));
  return removed ? 0 : 1;
}

if (import.meta.main) process.exitCode = await runRemoveCli(process.argv.slice(2));
