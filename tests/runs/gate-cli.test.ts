import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test';
import { runGateCli } from '../../src/gate.ts';
import { say } from '../../src/modules/copy/messages.ts';
import { createLogger } from '../../src/modules/log/index.ts';
import { loadSuiteView, promote } from '../../src/modules/runs/index.ts';
import { openStore, type Store } from '../../src/modules/store/index.ts';
import { testDatabaseUrl } from '../helpers/test-db.ts';
import { fixtureText } from '../helpers/trace-fixtures.ts';

const databaseUrl = testDatabaseUrl();
const store = openStore(databaseUrl);
const log = createLogger(() => {});
let slug: string;

beforeEach(() => {
  slug = `runs-gate-${crypto.randomUUID()}`;
});

afterEach(async () => {
  for (const spelling of [slug, slug.toUpperCase()]) {
    const suite = await store.findSuiteBySlug(spelling);
    if (!suite) continue;
    await store.deleteSuite(suite.id);
    await store.queryText('DELETE FROM usage WHERE suite_number = $1', [suite.id]);
  }
});

afterAll(() => store.close());

async function gate(argv: string[], target: Store | null = store) {
  const lines: string[] = [];
  const exit = await runGateCli(argv, {
    store: target, log, out: (line) => lines.push(line), readFile: async (file) => fixtureText(file),
  });
  return { exit, lines };
}

test('gate creates a suite, reports NO_GOLDEN and PASS with exit 0, and reports FAIL with exit 1', async () => {
  const reference = 'pair-path.golden.jsonl';
  expect(await gate([slug, reference, '--label', 'reference'])).toEqual({
    exit: 0, lines: ['NO_GOLDEN', say('suite-created', { slug })],
  });
  const view = await loadSuiteView(store, slug);
  const first = view?.runs[0].run;
  expect(first?.label).toBe('reference');
  if (!first) throw new Error('Expected a saved run');
  expect(await promote(store, slug, first.id)).toBe(true);

  expect(await gate([slug, reference])).toEqual({ exit: 0, lines: ['PASS'] });
  const difference = await gate([slug, 'pair-path.candidate.jsonl']);
  expect(difference.exit).toBe(1);
  expect(difference.lines.slice(0, 2)).toEqual(['FAIL', say('first-difference', { n: 6, kind: 'path-changed' })]);
  expect(await gate([slug.toUpperCase(), 'pair-path.candidate.jsonl'])).toEqual(difference);
  expect(await store.findSuiteBySlug(slug.toUpperCase())).toBeNull();
});

test('gate reports usage and T3 on help, and exit 2 for invalid arguments or an unreadable file', async () => {
  const usage = say('gate-usage');
  expect(await gate(['--help'], null)).toEqual({ exit: 0, lines: [usage, say('upload-warning')] });
  for (const argv of [[], [slug], [slug, '--label'], [slug, 'trace.jsonl', '--label'], [slug, 'trace.jsonl', '--other', 'label']]) {
    expect(await gate(argv)).toEqual({ exit: 2, lines: [usage] });
  }
  const file = 'missing-trace.jsonl';
  expect(await gate([slug, file])).toEqual({ exit: 2, lines: [say('file-unreadable', { file })] });
  expect(await store.findSuiteBySlug(slug)).toBeNull();
});

test('gate exits 2 when the database is unavailable or the service refuses a label', async () => {
  const argv = [slug, 'pair-path.golden.jsonl'];
  const offline = openStore(databaseUrl, { fault: 'db-down' });
  for (const target of [null, offline]) {
    expect(await gate(argv, target)).toEqual({ exit: 2, lines: [say('db-down')] });
  }
  expect(await gate([...argv, '--label', 'x'.repeat(81)])).toEqual({ exit: 2, lines: [say('label-too-long')] });
  expect(await store.findSuiteBySlug(slug)).toBeNull();
});
