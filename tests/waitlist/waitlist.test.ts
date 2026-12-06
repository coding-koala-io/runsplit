import { expect, test } from 'bun:test';
import { openStore } from '../../src/modules/store/index.ts';
import { storedWaitlistEntry } from '../../src/modules/store/test-support.ts';
import { runRemoveCli } from '../../src/waitlist-remove.ts';
import { testDatabaseUrl } from '../helpers/test-db.ts';

const databaseUrl = testDatabaseUrl();
const at = new Date('2026-01-20T12:30:45.123Z');

test.skipIf(!databaseUrl)('removes a saved email after normalising the command argument', async () => {
  const store = openStore(databaseUrl);
  const email = `waitlist-${crypto.randomUUID()}@example.test`;
  const mixedCaseEmail = `  ${email.toUpperCase()}  `;
  const stdout: string[] = [];
  const stderr: string[] = [];
  const deps = {
    readConfig: () => ({ databaseUrl }),
    openStore,
    stdout: (line: string) => { stdout.push(line); },
    stderr: (line: string) => { stderr.push(line); },
  };
  try {
    await store.joinWaitlist(email, true, at);
    expect(await storedWaitlistEntry(store, email)).toEqual({ news: true, joined_at: at });

    expect(await runRemoveCli([mixedCaseEmail], deps)).toBe(0);
    expect(await storedWaitlistEntry(store, email)).toBeNull();
    expect(await runRemoveCli([email], deps)).toBe(1);
    expect(stdout).toEqual(['Removed that email from the waitlist.', "That email isn't on the waitlist."]);
    expect(stderr).toEqual([]);
  } finally {
    try {
      await store.removeWaitlist(email);
    } finally {
      await store.close();
    }
  }
});

test('removal reports missing arguments, missing configuration and database outages', async () => {
  const messages: string[] = [];
  const missing = {
    readConfig: () => ({ databaseUrl: '' }),
    openStore: () => { throw new Error('unexpected connection'); },
    stdout: () => { throw new Error('unexpected output'); },
    stderr: (line: string) => { messages.push(line); },
  };
  const down = {
    ...missing,
    readConfig: () => ({ databaseUrl: 'unreachable' }),
    openStore: (url: string) => openStore(url, { fault: 'db-down' }),
  };
  expect(await runRemoveCli([], missing)).toBe(2);
  expect(await runRemoveCli(['name@example.test'], missing)).toBe(2);
  expect(await runRemoveCli(['name@example.test'], down)).toBe(2);
  expect(messages).toEqual([
    'Usage: bun run waitlist:remove <email>',
    "RunSplit can't reach its database. Try again in a minute.",
    "RunSplit can't reach its database. Try again in a minute.",
  ]);
});
