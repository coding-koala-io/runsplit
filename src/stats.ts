import { readConfig } from './modules/config/index.ts';
import { say, type MessageKey } from './modules/copy/messages.ts';
import { DatabaseUnavailable, openStore, type StatsData } from './modules/store/index.ts';

function section(heading: MessageKey, counts: readonly (readonly [string, number])[]): string[] {
  return [say(heading), ...(counts.length
    ? counts.map(([name, count]) => say('stats-count', { name, count }))
    : [say('stats-no-counts')])];
}

function sortedCounts(counts: Record<string, number>): [string, number][] {
  return Object.keys(counts).sort().map((name) => [name, counts[name]]);
}

export function formatStats(data: StatsData): string {
  if (data.totalRuns === 0) return say('stats-no-runs');

  const rate = data.suites === 0 ? say('stats-no-suites') : (data.waitlistJoins / data.suites * 10).toFixed(1);
  return [
    say('stats-suites', { count: data.suites }),
    ...section('stats-runs-per-suite', data.runsPerSuite.map(({ slug, runs }) => [slug, runs])),
    say('stats-fail-by-difference', { count: data.failByDifference }),
    ...section('stats-fail-by-rule', sortedCounts(data.failByRule)),
    ...section('stats-bundles-per-suite', data.bundlesPerSuite.map(({ suiteNumber, slug, downloads }) =>
      [slug ?? say('stats-suite-number', { number: suiteNumber }), downloads])),
    ...section('stats-runs-by-format', sortedCounts(data.runsByFormat)),
    ...section('stats-failed-ingests', sortedCounts(data.failedIngests)),
    say('stats-waitlist-rate', { rate }),
  ].join('\n');
}

async function runStatsCli(): Promise<number> {
  let data: StatsData;
  try {
    const databaseUrl = readConfig().databaseUrl.trim();
    if (!databaseUrl) throw new DatabaseUnavailable();
    const store = openStore(databaseUrl);
    try {
      data = await store.stats();
    } finally {
      await store.close();
    }
  } catch (error) {
    console.error(say(error instanceof DatabaseUnavailable ? 'db-down' : 'stats-read-failed'));
    return 2;
  }

  console.log(formatStats(data));
  return 0;
}

if (import.meta.main) process.exitCode = await runStatsCli();
