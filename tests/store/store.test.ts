import { afterEach, beforeEach, expect, test } from 'bun:test';
import { parseTrace } from '../../src/modules/core/parse.ts';
import { DEFAULT_RULES, type Difference, type Step } from '../../src/modules/core/types.ts';
import { DatabaseUnavailable, openStore, SlugTaken, type RunRow, type Store, type UsageEvent } from '../../src/modules/store/index.ts';
import { appliedMigrations, storedWaitlistEntry } from '../../src/modules/store/test-support.ts';
import { freshStore, searchEveryColumn, testDatabaseUrl } from '../helpers/test-db.ts';

const databaseUrl = testDatabaseUrl();
const databaseTest = test.skipIf(!databaseUrl);
const at = new Date('2026-01-20T12:30:45.123Z');
const difference: Difference = {
  kind: 'args-changed',
  step: 1,
  side: 'candidate',
  goldenIndex: 1,
  candidateIndex: 1,
  fields: ['path'],
  reason: 'Step 1: arguments changed.',
  message: { key: 'args-changed', params: { n: 1, 'field list': 'path' } },
};

let store: Store;

beforeEach(async () => {
  store = await freshStore();
});

afterEach(async () => {
  await store?.close();
});

function insertSuite(slug = 'example', isDemo = false) {
  return store.insertSuite({ slug, name: 'Example', description: '', rules: DEFAULT_RULES, isDemo });
}

function usage(overrides: Partial<UsageEvent> = {}): UsageEvent {
  return {
    at,
    event: 'run',
    suiteNumber: null,
    format: 'steps-array',
    steps: 0,
    verdict: 'PASS',
    failedRules: [],
    edgeCase: null,
    ...overrides,
  };
}

function run(suiteId: number, stepCount: number, overrides: Partial<RunRow> = {}): Omit<RunRow, 'id' | 'createdAt'> {
  return {
    suiteId,
    label: 'Candidate',
    format: 'steps-array',
    stepCount,
    hidden: { emails: 0, phones: 0, secrets: 0 },
    skippedLines: [],
    keptAfterCut: null,
    comparedWithRunId: null,
    firstDifference: null,
    ...overrides,
  };
}

databaseTest('migrates an empty schema once and leaves the migration record unchanged on repeat', async () => {
  const applied = await appliedMigrations(store);
  expect(applied).toEqual([
    { version: 1, applied_at: expect.any(Date) },
    { version: 2, applied_at: expect.any(Date) },
  ]);
  await Promise.all([store.migrate(), store.migrate()]);
  expect(await appliedMigrations(store)).toEqual(applied);
});

databaseTest('reports a duplicate slug as SlugTaken', async () => {
  await insertSuite();
  await expect(insertSuite()).rejects.toBeInstanceOf(SlugTaken);
});

databaseTest('preserves steps across chunks and returns the stored first difference', async () => {
  const suite = await insertSuite();
  const steps: Step[] = Array.from({ length: 1_001 }, (_, index) => ({
    index, tool: 'read', args: { nested: [{ value: null }], path: 'example.ts' }, status: 'ok',
  }));
  steps[1_000] = {
    index: 1_000, tool: 'shell', args: { paths: ['one', 'two'] }, status: 'error',
    exit_code: 0, output: '', tokens: 0, duration_ms: 3.125, cwd: '/tmp',
  };
  const input = run(suite.id, steps.length, {
    firstDifference: difference, keptAfterCut: 1_001, skippedLines: [4, 7],
  });
  const saved = await store.insertRunWithSteps(
    input, steps, usage({ suiteNumber: suite.id, steps: steps.length }), at,
  );

  expect(saved).toEqual({ ...input, createdAt: at, id: expect.any(Number) });
  expect(await store.listRuns(suite.id)).toEqual([saved]);
  expect(await store.getRun(suite.id, saved.id)).toEqual(saved);
  expect(await store.getSteps(saved.id)).toEqual(steps);
});

databaseTest('preserves NUL-delimited trace output and embedded NUL in trace strings', async () => {
  const suite = await insertSuite();
  const output = 'src/one.ts\0src/two.ts\0';
  const literalEscape = 'literal\\u0000';
  const parsed = parseTrace(JSON.stringify([
    { tool: 'shell', args: { command: 'git diff --name-only -z' }, output },
    { tool: 'read\0file', args: { nested: [{ 'name\0key': 'path\0value' }, null] }, cwd: 'src\0path' },
    { tool: 'read', args: { path: literalEscape }, output: literalEscape },
  ]));
  if (!parsed.ok) throw new Error('The test trace could not be parsed.');
  expect(parsed.steps[0].output).toBe(output);

  const firstDifference = {
    ...difference,
    reason: 'Path changed to src\0path.',
    message: { ...difference.message, params: { n: 1, 'field list': 'path\0value' } },
  };
  const input = run(suite.id, parsed.steps.length, { firstDifference });
  const saved = await store.insertRunWithSteps(input, parsed.steps, usage({ suiteNumber: suite.id }), at);

  expect(await store.getSteps(saved.id)).toEqual(parsed.steps);
  expect(saved.firstDifference).toEqual(firstDifference);
  expect(await store.getRun(suite.id, saved.id)).toEqual(saved);
  expect(await store.listRuns(suite.id)).toEqual([saved]);
});

databaseTest('rolls back the run and earlier chunks if a later step fails', async () => {
  const suite = await insertSuite();
  const steps: Step[] = Array.from({ length: 1_001 }, (_, index) => ({
    index: index % 1_000, tool: 'test', args: {}, status: 'ok',
  }));
  await expect(store.insertRunWithSteps(run(suite.id, steps.length), steps, usage(), at))
    .rejects.toMatchObject({ errno: '23505' });
  expect(await store.countRuns(suite.id)).toBe(0);
  expect((await store.stats()).runsByFormat).toEqual({});
});

databaseTest('deletes a suite, its runs and steps while preserving usage without content', async () => {
  const marker = 'trace-marker-unique-314156';
  const suite = await insertSuite();
  const saved = await store.insertRunWithSteps(
    run(suite.id, 1, { label: marker }),
    [{ index: 0, tool: 'test', args: { marker }, status: 'ok', output: marker }],
    usage({ suiteNumber: suite.id, steps: 1 }), at,
  );
  await store.setGolden(suite.id, saved.id);
  expect(await searchEveryColumn(store, marker)).toEqual([
    { table: 'runs', column: 'label' },
    { table: 'steps', column: 'args' },
    { table: 'steps', column: 'output' },
  ]);

  await store.deleteSuite(suite.id);
  expect(await store.findSuiteBySlug(suite.slug)).toBeNull();
  expect(await store.getRun(suite.id, saved.id)).toBeNull();
  expect(await searchEveryColumn(store, marker)).toEqual([]);
  expect((await store.stats()).runsByFormat).toEqual({ 'steps-array': 1 });
});

databaseTest('deleting a golden run clears both kinds of run references', async () => {
  const suite = await insertSuite();
  const golden = await store.insertRunWithSteps(run(suite.id, 0), [], usage(), at);
  const candidate = await store.insertRunWithSteps(
    run(suite.id, 0, { comparedWithRunId: golden.id, firstDifference: difference }),
    [], usage(), at,
  );
  await store.setGolden(suite.id, golden.id);
  expect((await store.findSuiteBySlug(suite.slug))?.goldenRunId).toBe(golden.id);

  await store.deleteRun(golden.id);
  expect((await store.findSuiteBySlug(suite.slug))?.goldenRunId).toBeNull();
  expect(await store.getRun(suite.id, candidate.id)).toEqual({ ...candidate, comparedWithRunId: null });
});

databaseTest('deletes only usage strictly older than the cutoff', async () => {
  await store.insertUsage(usage({ at: new Date(at.getTime() - 1), format: 'mcp' }));
  await store.insertUsage(usage());
  await store.insertUsage(usage({ at: new Date(at.getTime() + 1), format: 'otel' }));
  expect(await store.deleteUsageBefore(at)).toBe(1);
  expect((await store.stats()).runsByFormat).toEqual({ 'steps-array': 1, otel: 1 });
});

databaseTest('waitlist upsert preserves the original date and updates the news choice', async () => {
  const email = 'waitlist@example.test';
  expect(await store.joinWaitlist(email, false, at)).toEqual({ created: true });
  expect(await store.joinWaitlist(email, true, new Date(at.getTime() + 1))).toEqual({ created: false });
  expect(await storedWaitlistEntry(store, email)).toEqual({ news: true, joined_at: at });
  expect((await store.stats()).waitlistJoins).toBe(1);
  expect(await store.removeWaitlist(email)).toBe(true);
  expect(await store.removeWaitlist(email)).toBe(false);
});

databaseTest('db-down and a refused connection report a plain database error', async () => {
  const down = openStore(databaseUrl, { fault: 'db-down' });
  await expect(down.migrate()).rejects.toBeInstanceOf(DatabaseUnavailable);
  await expect(down.close()).rejects.toBeInstanceOf(DatabaseUnavailable);

  const wrongPort = new URL(databaseUrl);
  wrongPort.hostname = '127.0.0.1';
  wrongPort.port = '1';
  const refused = openStore(wrongPort.href);
  try {
    await expect(refused.stats()).rejects.toBeInstanceOf(DatabaseUnavailable);
    await expect(refused.stats()).rejects.toThrow('Database unavailable.');
  } finally {
    await refused.close();
  }
});

databaseTest('server-error fails only the run insertion', async () => {
  const failing = openStore(databaseUrl, { fault: 'server-error' });
  try {
    const suite = await insertSuite();
    await expect(failing.insertRunWithSteps(run(suite.id, 0), [], usage(), at)).rejects.toThrow('fault');
    expect(await failing.listRuns(suite.id)).toEqual([]);
  } finally {
    await failing.close();
  }
});

databaseTest('stats separate current runs, historical usage and waitlist counts', async () => {
  expect(await store.stats()).toEqual({
    suites: 0, runsPerSuite: [], failByDifference: 0, failByRule: {},
    bundlesPerSuite: [], runsByFormat: {}, failedIngests: {}, waitlistJoins: 0, totalRuns: 0,
  });
  const alpha = await insertSuite('alpha');
  const demo = await insertSuite('demo', true);
  const removed = await insertSuite('removed');
  await store.insertRunWithSteps(run(alpha.id, 0), [], usage({
    suiteNumber: alpha.id, verdict: 'FAIL', failedRules: ['budget', 'budget', 'difference'],
  }), at);
  await store.insertRunWithSteps(run(demo.id, 0, { format: 'mcp' }), [],
    usage({ suiteNumber: demo.id, format: 'mcp', verdict: 'NO_GOLDEN' }), at);
  await store.insertUsage(usage({ suiteNumber: removed.id, format: 'mcp', failedRules: ['ignored'] }));
  for (const suite of [alpha, alpha, removed]) {
    await store.insertUsage(usage({
      suiteNumber: suite.id, event: 'bundle', format: null, steps: null, verdict: null,
    }));
  }
  await store.insertUsage(usage({
    event: 'ingest-failed', edgeCase: 'unknown-format', format: null, steps: null, verdict: null,
  }));
  await store.deleteSuite(removed.id);
  await store.joinWaitlist('waitlist@example.test', false, at);
  expect(await store.stats()).toEqual({
    suites: 1,
    runsPerSuite: [{ slug: 'alpha', runs: 1 }, { slug: 'demo', runs: 1 }],
    failByDifference: 1,
    failByRule: { budget: 1 },
    bundlesPerSuite: [
      { suiteNumber: alpha.id, slug: alpha.slug, downloads: 2 },
      { suiteNumber: removed.id, slug: null, downloads: 1 },
    ],
    runsByFormat: { 'steps-array': 1, mcp: 2 },
    failedIngests: { 'unknown-format': 1 },
    waitlistJoins: 1,
    totalRuns: 2,
  });
});
