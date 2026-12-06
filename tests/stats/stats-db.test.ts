import { expect, test } from 'bun:test';
import { DEFAULT_RULES } from '../../src/modules/core/types.ts';
import { openStore, type UsageEvent } from '../../src/modules/store/index.ts';
import { formatStats } from '../../src/stats.ts';
import { testDatabaseUrl } from '../helpers/test-db.ts';

const databaseUrl = testDatabaseUrl();

test.skipIf(!databaseUrl)('formats counts from stored runs, usage events and waitlist joins', async () => {
  const store = openStore(databaseUrl);
  const slug = `stats-${crypto.randomUUID()}`;
  const email = `${slug}@example.test`;
  const at = new Date();

  try {
    await store.migrate();
    const before = await store.stats();
    const suite = await store.insertSuite({ slug, name: 'Stats', description: '', rules: DEFAULT_RULES, isDemo: false });
    const usage: UsageEvent = {
      at, event: 'run', suiteNumber: suite.id, format: 'steps-array', steps: 1,
      verdict: 'FAIL', failedRules: ['difference', 'budget'], edgeCase: null,
    };
    const run = {
      suiteId: suite.id, label: 'Stats run', format: 'steps-array' as const, stepCount: 1,
      hidden: { emails: 0, phones: 0, secrets: 0 }, skippedLines: [],
      keptAfterCut: null, comparedWithRunId: null, firstDifference: null,
    };
    try {
      await store.insertRunWithSteps(run, [{ index: 0, tool: 'read', args: {}, status: 'ok' }], usage, at);
      await store.insertRunWithSteps(run, [{ index: 0, tool: 'read', args: {}, status: 'ok' }],
        { ...usage, verdict: 'PASS', failedRules: [] }, at);
      const activity = { ...usage, format: null, steps: null, verdict: null, failedRules: [] };
      await store.insertUsage({ ...activity, event: 'bundle' });
      await store.insertUsage({ ...activity, event: 'ingest-failed', suiteNumber: null, edgeCase: 'not-json' });
      await store.joinWaitlist(email, false, at);

      const suites = before.suites + 1;
      const waitlistJoins = before.waitlistJoins + 1;
      const data = await store.stats();
      expect(data.totalRuns).toBe(before.totalRuns + 2);
      expect(data.waitlistJoins).toBe(waitlistJoins);
      expect(formatStats(data).split('\n')).toEqual(expect.arrayContaining([
        `Suites: ${suites}`,
        `  ${slug}: 2`,
        `FAIL runs by difference: ${before.failByDifference + 1}`,
        `  budget: ${(before.failByRule.budget ?? 0) + 1}`,
        `  ${slug}: 1`,
        `  steps-array: ${(before.runsByFormat['steps-array'] ?? 0) + 2}`,
        `  not-json: ${(before.failedIngests['not-json'] ?? 0) + 1}`,
        `Waitlist joins per 10 suites: ${(waitlistJoins / suites * 10).toFixed(1)}`,
      ]));
    } finally {
      await store.removeWaitlist(email);
      await store.deleteSuite(suite.id);
    }
  } finally {
    await store.close();
  }
});
