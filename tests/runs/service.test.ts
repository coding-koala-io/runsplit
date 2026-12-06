import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test';
import { say } from '../../src/modules/copy/messages.ts';
import { DEFAULT_RULES, type ParseFailure } from '../../src/modules/core/types.ts';
import { createLogger } from '../../src/modules/log/index.ts';
import {
  addRun, createSuite, deleteRun, deleteSuite, loadRunView, loadSuiteView, promote, pruneUsage,
  recordBundleDownload, slugify, updateDescription, updateRules,
} from '../../src/modules/runs/index.ts';
import { openStore } from '../../src/modules/store/index.ts';
import { searchEveryColumn, testDatabaseUrl } from '../helpers/test-db.ts';
import { fixtureText } from '../helpers/trace-fixtures.ts';

const databaseUrl = testDatabaseUrl();
const store = openStore(databaseUrl);
const at = new Date('2037-01-02T03:04:05.789Z');
const referenceText = fixtureText('pair-path.golden.jsonl');
const candidateText = fixtureText('pair-path.candidate.jsonl');
const log = createLogger(() => {});
let slug: string;

beforeEach(() => {
  slug = `runs-service-${crypto.randomUUID()}`;
});

afterEach(async () => {
  for (const ownedSlug of await store.slugsStartingWith(slug)) await deleteSuite(store, ownedSlug);
  await store.queryText('DELETE FROM usage WHERE at = $1', [at]);
});

afterAll(() => store.close());

async function saved(text = referenceText, options: { label?: string; slug?: string } = {}) {
  const outcome = await addRun(store, log, { slug, text, channel: 'web', ...options }, at);
  if (!outcome.ok) throw new Error(outcome.message);
  return outcome;
}

async function usageAt(date = at) {
  const rows = await store.queryText('SELECT * FROM usage WHERE at = $1 ORDER BY id', [date]);
  return rows.map(({ id: _id, ...row }) => row);
}

const failedUsage = (edgeCase: string) => ({
  at, event: 'ingest-failed', suite_number: null, format: null, steps: null, verdict: null, failed_rules: [],
  edge_case: edgeCase,
});

test('suite names are validated, slugs are unique, and deletion removes trace content', async () => {
  expect(slugify('  Pick / a Suite!  ')).toBe('pick-a-suite');
  expect(slugify('!?')).toBe('suite');
  for (const name of [' ', '\0', 'x'.repeat(81)]) {
    expect(await createSuite(store, { name })).toEqual({ ok: false, field: 'name', message: say('suite-name-invalid') });
  }
  const first = await createSuite(store, { name: `  ${slug}  ` });
  const second = await createSuite(store, { name: slug });
  if (!first.ok || !second.ok) throw new Error('Expected two suites');
  expect(first.suite).toMatchObject({ name: slug, slug, rules: DEFAULT_RULES });
  expect(second.suite.slug).toBe(`${slug}-2`);

  const marker = `saved-marker-${slug}`;
  const { run } = await saved(JSON.stringify({ tool: 'Read', args: { path: marker } }));
  expect(await searchEveryColumn(store, marker)).toContainEqual({ table: 'steps', column: 'args' });
  expect(await deleteSuite(store, slug)).toBe(true);
  expect(await searchEveryColumn(store, marker)).toEqual([]);
  expect(await loadRunView(store, slug, run.id)).toBeNull();
  expect(await runUsageFrom(first.suite.id)).toBe(true);
});

test('removes NULs from stored suite text and run labels', async () => {
  const created = await createSuite(store, { name: 'Ab\0c', description: 'x\0y' });
  if (!created.ok) throw new Error(created.message);
  try {
    expect(created.suite.slug).toBe('abc');
    expect(await store.findSuiteBySlug('abc')).toMatchObject({ name: 'Abc', description: 'xy' });
    expect(await updateDescription(store, 'abc', '\0new\0 notes\0')).toBe(true);
    expect((await store.findSuiteBySlug('abc'))?.description).toBe('new notes');

    const { run } = await saved(referenceText, { slug: 'abc', label: 'v\x001' });
    expect((await store.getRun(created.suite.id, run.id))?.label).toBe('v1');
  } finally {
    await store.deleteSuite(created.suite.id);
  }
});

async function runUsageFrom(suiteId: number): Promise<boolean> {
  return (await usageAt()).some((row) => row.event === 'run' && row.suite_number === suiteId);
}

test('a new suite starts without a golden run, and promotion sets the reference for future runs', async () => {
  const first = await saved();
  expect(first.suiteCreated).toBe(true);
  expect(first.suite).toMatchObject({ slug, name: slug, goldenRunId: null, rules: DEFAULT_RULES });
  expect(first.evaluation.verdict).toBe('NO_GOLDEN');
  expect(first.path).toBe(`/suites/${slug}/runs/${first.run.id}`);
  expect((await loadSuiteView(store, slug))?.next).toEqual({ added: true, promoted: false, downloaded: false });
  expect(await promote(store, slug, first.run.id)).toBe(true);

  const second = await saved(candidateText);
  expect(second.suiteCreated).toBe(false);
  expect(second.run.comparedWithRunId).toBe(first.run.id);
  expect(second.evaluation.verdict).toBe('FAIL');
  expect(second.evaluation.comparison?.first?.kind).toBe('path-changed');

  expect(await promote(store, slug, second.run.id)).toBe(true);
  const candidate = await loadRunView(store, slug, second.run.id);
  expect(candidate?.golden?.run.id).toBe(first.run.id);
  expect(candidate?.evaluation.verdict).toBe('FAIL');
  expect((await loadRunView(store, slug, first.run.id))?.evaluation.verdict).toBe('NO_GOLDEN');
  const history = await loadSuiteView(store, slug);
  expect(history?.golden?.id).toBe(second.run.id);
  expect(history?.runs.map(({ run, verdict, firstKind }) => [run.id, verdict, firstKind])).toEqual([
    [second.run.id, 'FAIL', 'path-changed'], [first.run.id, 'NO_GOLDEN', null],
  ]);
});

test('views use updated rules while the run and usage retain their ingest data', async () => {
  const first = await saved();
  await promote(store, slug, first.run.id);
  const second = await saved(candidateText);
  expect(await updateRules(store, slug, { ...DEFAULT_RULES, 'fail-on-difference': { on: false } })).toBe(true);
  const view = await loadRunView(store, slug, second.run.id);
  expect(view?.evaluation.verdict).toBe('PASS');
  expect(view?.run.firstDifference).toEqual(second.run.firstDifference);
  expect((await loadSuiteView(store, slug))?.runs[0]).toMatchObject({ verdict: 'PASS', firstKind: 'path-changed' });
  expect((await usageAt())[1]).toMatchObject({ verdict: 'FAIL', failed_rules: ['difference'] });
});

test('deleting the golden run leaves its stored difference visible on the candidate', async () => {
  const first = await saved();
  await promote(store, slug, first.run.id);
  const second = await saved(candidateText);
  expect(await deleteRun(store, slug, first.run.id)).toBe(true);
  expect(await loadRunView(store, slug, first.run.id)).toBeNull();
  const view = await loadRunView(store, slug, second.run.id);
  expect(view?.golden).toBeNull();
  expect(view?.evaluation.comparison?.first).toEqual(second.run.firstDifference);
  const history = await loadSuiteView(store, slug);
  expect(history?.golden).toBeNull();
  expect(history?.next.promoted).toBe(false);
  expect(history?.runs[0]).toMatchObject({ verdict: 'FAIL', firstKind: 'path-changed' });
});

test('suite operations respect ownership and persist description updates', async () => {
  const other = await saved(referenceText, { slug: `${slug}-other` });
  await createSuite(store, { name: slug });
  expect(await loadRunView(store, slug, other.run.id)).toBeNull();
  expect(await promote(store, slug, other.run.id)).toBe(false);
  expect(await deleteRun(store, slug, other.run.id)).toBe(false);
  const missing = `${slug}-missing`;
  expect(await loadSuiteView(store, missing)).toBeNull();
  expect(await promote(store, missing, other.run.id)).toBe(false);
  expect(await deleteRun(store, missing, other.run.id)).toBe(false);
  expect(await deleteSuite(store, missing)).toBe(false);
  expect(await updateDescription(store, missing, 'notes')).toBe(false);
  expect(await updateRules(store, missing, DEFAULT_RULES)).toBe(false);
  expect(await updateDescription(store, slug, 'notes')).toBe(true);
  expect((await loadSuiteView(store, slug))?.suite.description).toBe('notes');
});

const invalidInputs: { edgeCase: ParseFailure; text: () => string; message: string }[] = [
  { edgeCase: 'empty', text: () => ' ', message: say('empty') },
  { edgeCase: 'not-text', text: () => 'binary\0data', message: say('not-text') },
  { edgeCase: 'not-json', text: () => '\ninvalid line', message: `${say('not-json', { n: 2 })} ${say('unknown-format')}` },
  { edgeCase: 'unknown-format', text: () => '{"example":true}', message: say('unknown-format') },
  { edgeCase: 'too-large-json', text: () => `["${'a'.repeat(50 * 1024 * 1024)}"]`, message: say('too-large-json') },
];

for (const { edgeCase, text, message } of invalidInputs) {
  test(`${edgeCase} records only the failed ingest`, async () => {
    expect(await addRun(store, log, { slug, text: text(), channel: 'api' }, at)).toEqual({ ok: false, edgeCase, message });
    expect(await store.findSuiteBySlug(slug)).toBeNull();
    expect(await usageAt()).toEqual([failedUsage(edgeCase)]);
  });
}

test('server faults write only the error kind and a failed-ingest row, and database faults return db-down', async () => {
  const existing = await createSuite(store, { name: slug });
  if (!existing.ok) throw new Error(existing.message);
  const lines: string[] = [];
  const faultLog = createLogger((line) => lines.push(line));
  const input = { slug, text: referenceText, channel: 'api' } as const;
  const faulty = openStore(databaseUrl, { fault: 'server-error' });
  try {
    expect(await addRun(faulty, faultLog, input, at)).toEqual({ ok: false, edgeCase: 'server-error', message: say('server-error') });
  } finally {
    await faulty.close();
  }
  const offline = openStore(databaseUrl, { fault: 'db-down' });
  expect(await addRun(offline, faultLog, input, at)).toEqual({ ok: false, edgeCase: 'db-down', message: say('db-down') });
  expect(lines.map((line) => JSON.parse(line))).toEqual([{ at: expect.any(String), kind: 'server-error' }]);
  expect(await store.listRuns(existing.suite.id)).toEqual([]);
  expect(await usageAt()).toEqual([failedUsage('server-error')]);
});

test('a failed first run rolls back its suite, and a successful retry creates it', async () => {
  const faulty = openStore(databaseUrl, { fault: 'server-error' });
  try {
    const failure = await addRun(faulty, log, { slug, text: referenceText, channel: 'cli' }, at);
    expect(failure).toEqual({ ok: false, edgeCase: 'server-error', message: say('server-error') });
  } finally {
    await faulty.close();
  }
  expect(await store.findSuiteBySlug(slug)).toBeNull();
  expect(await usageAt()).toEqual([failedUsage('server-error')]);

  const retry = await saved();
  expect(retry.suiteCreated).toBe(true);
  expect(await store.listRuns(retry.suite.id)).toEqual([retry.run]);
  expect((await usageAt())[1]).toMatchObject({ event: 'run', suite_number: retry.suite.id });
});

test('concurrent first runs with different capitalization share one suite', async () => {
  const results = await Promise.all([saved(), saved(referenceText, { slug: slug.toUpperCase() })]);
  expect(results.filter(({ suiteCreated }) => suiteCreated)).toHaveLength(1);
  expect(results[0].suite.id).toBe(results[1].suite.id);
  expect(await store.listRuns(results[0].suite.id)).toHaveLength(2);
});

test('an existing mixed-case slug keeps its baseline when a lowercase run arrives', async () => {
  const legacy = `${slug}-Legacy`;
  const suite = await store.insertSuite({ slug: legacy, name: slug, description: '', rules: DEFAULT_RULES, isDemo: false });
  const reference = await saved(referenceText, { slug: legacy });
  expect(reference.suite.id).toBe(suite.id);
  expect(await promote(store, legacy, reference.run.id)).toBe(true);

  const candidate = await saved(candidateText, { slug: legacy.toLowerCase() });
  expect(candidate.suite.id).toBe(suite.id);
  expect(candidate.evaluation.verdict).toBe('FAIL');
  expect(await store.findSuiteBySlug(legacy.toLowerCase())).toBeNull();
});

test('label lengths are checked after trimming, and trace and label redactions are counted together', async () => {
  const input = { slug, text: referenceText, channel: 'web' } as const;
  expect(await addRun(store, log, { ...input, label: 'x'.repeat(81) }, at)).toEqual({
    ok: false, edgeCase: 'label-too-long', message: say('label-too-long'),
  });
  expect(await store.findSuiteBySlug(slug)).toBeNull();
  const email = 'fixture@example.test';
  const { run } = await saved(JSON.stringify({ tool: 'Read', args: { path: email } }), { label: `  ${email}  ` });
  expect(run.label).toBe('[email hidden]');
  expect(run.hidden).toEqual({ secrets: 0, emails: 2, phones: 0 });
  expect((await loadRunView(store, slug, run.id))?.steps[0].args.path).toBe('[email hidden]');
  expect((await saved(referenceText, { label: `\0  ${'x'.repeat(80)}  \0` })).run.label).toBe('x'.repeat(80));
});

test('cut, skipped-line and no-step notices are available when adding and viewing runs', async () => {
  const bad = await saved(fixtureText('bad-lines.jsonl'));
  expect(bad.notices).toEqual(["We skipped 2 lines we couldn't read: lines 3, 8."]);
  expect((await loadRunView(store, slug, bad.run.id))?.notices).toEqual(bad.notices);
  const cut = await saved('{"tool":"Read","args":{}}\n'.repeat(5001));
  expect(cut.run.stepCount).toBe(5000);
  expect(cut.notices).toEqual([say('too-large', { n: 5000 })]);
  const empty = await saved('{"resourceSpans":[]}');
  expect(empty.run.stepCount).toBe(0);
  expect(empty.notices).toEqual([say('no-steps')]);
});

test('run and bundle usage store only their listed fields', async () => {
  const { suite, run } = await saved(referenceText, { label: 'fixture label' });
  await promote(store, slug, run.id);
  await recordBundleDownload(store, suite, at);
  expect((await loadSuiteView(store, slug))?.next).toEqual({ added: true, promoted: true, downloaded: true });
  expect(await usageAt()).toEqual([
    { at, event: 'run', suite_number: suite.id, format: 'tracegate-jsonl', steps: 7, verdict: 'NO_GOLDEN', failed_rules: [], edge_case: null },
    { at, event: 'bundle', suite_number: suite.id, format: null, steps: null, verdict: null, failed_rules: [], edge_case: null },
  ]);
});

test('pruning retains rows from 364 and 365 days ago and removes rows from 366 days ago', async () => {
  // Put the fixture before routine test rows, so pruning leaves their data outside the cutoff.
  const now = new Date('1900-01-01T00:00:00Z');
  const dates = [364, 365, 366].map((age) => new Date(now.getTime() - age * 86_400_000));
  try {
    for (const date of dates) {
      await store.insertUsage({
        at: date, event: 'ingest-failed', suiteNumber: null, format: null, steps: null, verdict: null,
        failedRules: [], edgeCase: 'empty',
      });
    }
    expect(await pruneUsage(store, now)).toBe(1);
    expect(await usageAt(dates[0])).toHaveLength(1);
    expect(await usageAt(dates[1])).toHaveLength(1);
    expect(await usageAt(dates[2])).toEqual([]);
  } finally {
    for (const date of dates) await store.queryText('DELETE FROM usage WHERE at = $1', [date]);
  }
});
