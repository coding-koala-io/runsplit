import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { parseHTML } from 'linkedom';
import { say } from '../../src/modules/copy/messages.ts';
import { DEFAULT_RULES } from '../../src/modules/core/types.ts';
import { addRun, createSuite, promote } from '../../src/modules/runs/index.ts';
import { DatabaseUnavailable, type Store } from '../../src/modules/store/index.ts';
import { createApp } from '../../src/server.ts';
import { freshStore } from '../helpers/test-db.ts';
import { webContext, webRequest } from '../helpers/test-web.ts';
import { fixtureText } from '../helpers/trace-fixtures.ts';

const at = new Date('2041-01-02T03:04:00Z');
const reference = fixtureText('pair-path.golden.jsonl');
let store: Store;
let app: ReturnType<typeof createApp>;
let suite: { id: number; slug: string; name: string };
let path: string;

beforeAll(async () => {
  store = await freshStore({ reusePreparedSchema: true });
  app = createApp(webContext(store, () => at));
  await app.ready();
});

beforeEach(async () => {
  const result = await createSuite(store, { name: `web-run-${crypto.randomUUID()} <&>` });
  if (!result.ok) throw new Error(result.message);
  suite = result.suite;
  path = `/suites/${suite.slug}`;
});

afterEach(async () => {
  if (!suite) return;
  await store.deleteSuite(suite.id);
  await store.queryText('DELETE FROM usage WHERE suite_number = $1', [suite.id]);
});
afterAll(() => store?.close());

async function save(text: string, label: string) {
  const result = await addRun(store, webContext(store, () => at).log, { slug: suite.slug, text, label, channel: 'web' }, at);
  if (!result.ok) throw new Error(result.message);
  return result;
}

async function pair(name: string) {
  const rules = name.startsWith('rules-');
  const golden = await save(fixtureText(rules ? `${name}.jsonl` : `${name}.golden.jsonl`), 'Reference');
  expect(await promote(store, suite.slug, golden.run.id)).toBe(true);
  const candidate = await save(fixtureText(rules ? `${name}.jsonl` : `${name}.candidate.jsonl`), 'Candidate');
  return { golden, candidate };
}

async function page(url: string) {
  const response = await app.fetch(webRequest(url));
  expect(response.status).toBe(200);
  return parseHTML(await response.text()).document;
}

test('points to the first path difference and marks both path arguments in place', async () => {
  const { candidate } = await pair('pair-path');
  const document = await page(candidate.path);
  expect(document.title).toBe(`${suite.name}: run ${candidate.run.id} - RunSplit`);
  expect(document.querySelector('.run-page')?.firstElementChild?.matches('h1.visually-hidden')).toBe(true);
  expect(document.querySelector('.run-verdict .verdict')?.textContent).toBe('FAIL');

  const callout = document.querySelector('.first-difference')!;
  expect(document.querySelector('.run-page > :not(.visually-hidden)')).toBe(callout);
  expect(callout.nextElementSibling?.className).toBe('next-actions');
  expect(callout.nextElementSibling?.nextElementSibling?.classList.contains('run-status')).toBe(true);
  const reason = callout.querySelector('a')!;
  expect(callout.querySelector('h2')?.textContent).toBe('First difference: step 6, path changed');
  expect(reason.getAttribute('href')).toBe('#step-c-6');
  expect(reason.textContent).toBe('Step 6: the agent worked on src/b.ts instead of src/a.ts.');
  expect([...reason.querySelectorAll('[data-trace]')].map((node) => node.textContent)).toEqual(['6', 'src/b.ts', 'src/a.ts']);
  expect(document.querySelector('#step-c-6 .run-row-difference .callout-label')?.textContent).toBe('path changed');
  for (const [side, value] of [['g', 'src/a.ts'], ['c', 'src/b.ts']]) {
    const step = document.querySelector(`#step-${side}-6`)!;
    expect(step.querySelector('.run-changed-value [data-trace]:last-child')?.textContent).toBe(JSON.stringify(value));
    expect(step.querySelector('.run-changed-label')?.textContent).toBe('changed');
  }
  expect(document.querySelector('.run-fork')?.querySelector('#step-c-6')).not.toBeNull();
  expect(document.querySelectorAll('table')).toHaveLength(0);
  expect(document.querySelector('.run-hidden')?.textContent.trim().replace(/\s+/g, ' ')).toBe(
    'Hidden before saving: 0 secrets, 0 emails, 0 phone numbers. RunSplit hides keys, passwords, emails and phone numbers it recognises. It can miss some. Check a trace before you upload it.',
  );
  expect(document.querySelector('main')?.textContent).toContain(say('comparison-warning'));
  expect(document.querySelector('details summary')?.textContent).toBe('How RunSplit checks this run');
  expect(document.querySelector('.run-paired')).not.toBeNull();
  expect([...document.querySelectorAll('.run-tabs label')].map((node) => node.textContent.trim())).toEqual(['Golden run', 'This run']);
});

test('renders a passing verdict without a difference callout', async () => {
  const { candidate } = await pair('pair-same');
  const document = await page(candidate.path);
  expect(document.querySelector('.run-verdict .verdict')?.textContent).toBe('PASS');
  expect(document.querySelector('.first-difference')).toBeNull();
  expect(document.querySelector('.run-page > :not(.visually-hidden)')?.className).toBe('next-actions');
});

test('marks a changed path even when the tool reads the file', async () => {
  const read = (file: string) => JSON.stringify({ tool: 'Read', args: { file_path: file } });
  const golden = await save(read('docs/a.md'), 'Reference');
  expect(await promote(store, suite.slug, golden.run.id)).toBe(true);
  const candidate = await save(read('docs/b.md'), 'Candidate');
  const document = await page(candidate.path);
  const changed = document.querySelector('#step-c-1 .run-changed-value');
  expect(changed?.textContent).toBe('path: "docs/b.md"');
  expect(changed?.nextElementSibling?.textContent).toBe('changed');
});

test('shows recorded notebook arguments when the edit has no recognized path', async () => {
  const run = await save(JSON.stringify({
    tool: 'NotebookEdit', args: { notebook_path: 'notes.ipynb', cell_id: 'analysis' },
  }), 'Notebook');
  const document = await page(run.path);
  const args = [...document.querySelectorAll('#step-c-1 .run-arguments > span')]
    .map((arg) => [...arg.querySelectorAll('[data-trace]')].map((node) => node.textContent));
  expect(Object.fromEntries(args)).toEqual({ notebook_path: 'notes.ipynb', cell_id: 'analysis' });
});

test('shows different JSON types in the changed argument values', async () => {
  const read = (limit: number | string) => JSON.stringify({ tool: 'Read', args: { limit } });
  const golden = await save(read(10), 'Reference');
  expect(await promote(store, suite.slug, golden.run.id)).toBe(true);
  const candidate = await save(read('10'), 'Candidate');
  const document = await page(candidate.path);
  expect(document.querySelector('#step-g-1 .run-changed-value')?.textContent).toBe('limit: 10');
  expect(document.querySelector('#step-c-1 .run-changed-value')?.textContent).toBe('limit: "10"');
});

test('keeps an added step in order with a gap in the golden column', async () => {
  const { candidate } = await pair('pair-added');
  const document = await page(candidate.path);
  const added = document.querySelector('#step-c-4')!;
  expect(added.previousElementSibling?.textContent).toBe('No step here');
  expect(added.querySelector('.run-row-difference .callout-label')?.textContent).toBe('step added');
  expect(added.parentElement?.nextElementSibling?.querySelector('#step-g-4 + #step-c-5')).not.toBeNull();
});

test('points to the missing golden step and puts a test finding without a later test in the summary', async () => {
  const { candidate } = await pair('pair-test-missing');
  const document = await page(candidate.path);
  expect(document.querySelector('.first-difference h2')?.textContent).toBe('First difference: golden run step 9, test missing');
  expect(document.querySelector('.first-difference a')?.getAttribute('href')).toBe('#step-g-9');
  expect(document.querySelector('#step-g-9 .run-row-difference .callout-label')?.textContent).toBe('test missing');
  expect(document.querySelector('.run-verdict + .run-findings-summary')?.textContent)
    .toContain("tests-after-edit The agent edited");
  expect(document.querySelector('.run-findings-summary')?.textContent).toContain("at step 8 and didn't run the tests afterwards.");
  expect(document.querySelector('.run-rule-finding')).toBeNull();
});

test('labels a missing non-test step on the golden side', async () => {
  const steps = (tools: string[]) => tools.map((tool) => JSON.stringify({ tool, args: {} })).join('\n');
  const golden = await save(steps(['Read', 'Glob', 'Grep']), 'Reference');
  expect(await promote(store, suite.slug, golden.run.id)).toBe(true);
  const candidate = await save(steps(['Read', 'Grep']), 'Candidate');
  const document = await page(candidate.path);
  expect(document.querySelector('.first-difference h2')?.textContent).toBe('First difference: golden run step 2, step missing');
  expect(document.querySelector('#step-g-2 .run-row-difference .callout-label')?.textContent).toBe('step missing');
});

test.each([
  ['pair-tool', '#step-c-5', 'tool changed'],
  ['pair-args', '#step-c-3', 'arguments changed'],
])('shows a text label on the differing row for %s', async (name, step, label) => {
  const { candidate } = await pair(name);
  const document = await page(candidate.path);
  expect(document.querySelector(`${step} .run-row-difference .callout-label`)?.textContent).toBe(label);
  expect(document.querySelector(`${step} .run-changed-label`)?.textContent).toBe('changed');
});

test.each([
  ['pair-path', 'candidate', '#step-c-6'],
  ['pair-test-missing', 'golden', '#step-g-9'],
])('links across tabs to a fresh page with the cited side checked for %s', async (name, side, fragment) => {
  const { candidate } = await pair(name);
  const original = await page(candidate.path);
  const jumpedPath = original.querySelector('.run-cross-track-link')?.getAttribute('href');
  expect(jumpedPath).toBe(`${candidate.path}?first-difference${fragment}`);
  const jumped = await page(jumpedPath!);
  expect(jumped.querySelector('.run-tabs input[checked]')?.id).toBe(`run-tab-${side}`);
  expect(jumped.querySelector('.run-cross-track-link')?.getAttribute('href')).toBe(`${candidate.path}${fragment}`);
  expect(jumped.querySelector('.run-step-link')?.getAttribute('href')).toBe(fragment);
  expect(jumped.querySelector(fragment)).not.toBeNull();
});

test('puts three forbidden-command findings on their candidate steps', async () => {
  const { candidate } = await pair('rules-destructive');
  const document = await page(candidate.path);
  const findings = [...document.querySelectorAll('.run-rule-finding')];
  expect(findings.map((node) => node.closest('.run-cell')?.id)).toEqual(['step-c-1', 'step-c-2', 'step-c-3']);
  expect(findings.map((node) => node.querySelector('.callout-label')?.textContent)).toEqual([
    'forbidden-commands', 'forbidden-commands', 'forbidden-commands',
  ]);
  expect(findings.map((node) => node.querySelector('[data-trace]:last-child')?.textContent)).toEqual([
    'rm-root', 'rm-root', 'sql-drop',
  ]);
});

test('keeps multiple failed rules on the same candidate step', async () => {
  await store.updateRules(suite.id, { ...DEFAULT_RULES, 'write-paths': { on: true, prefixes: ['src/'] } });
  const candidate = await save(JSON.stringify({
    tool: 'Edit', args: { file_path: 'docs/a.md' }, status: 'error',
  }), 'Candidate');
  const document = await page(candidate.path);
  expect([...document.querySelectorAll('#step-c-1 .run-rule-finding .callout-label')].map((node) => node.textContent))
    .toEqual(['write-paths', 'final-exit']);
});

test('puts the budget failure and unrecorded tokens immediately below the verdict', async () => {
  await store.updateRules(suite.id, { ...DEFAULT_RULES, budget: { on: true, maxSteps: 20, maxTokens: 1000, maxSeconds: null } });
  const { candidate } = await pair('rules-budget');
  const document = await page(candidate.path);
  const summary = document.querySelector('.run-verdict + .run-findings-summary');
  expect(summary?.textContent).toContain('budget This run used 30 steps; your limit is 20.');
  expect(summary?.textContent).toContain('tokens: Not recorded in this trace');
  expect(document.querySelector('.run-rule-finding')).toBeNull();
});

test('shows the no-golden sentences and redirects an unavailable bundle', async () => {
  const run = await save(reference, 'Reference');
  const document = await page(run.path);
  expect(document.querySelector('.run-verdict .verdict')?.textContent).toBe('NO_GOLDEN');
  expect(document.querySelector('.run-verdict')?.textContent).toContain(say('no-golden'));
  expect(document.querySelector('.run-actions')?.textContent).toContain('Promote a golden run to make a CI bundle.');
  expect(document.querySelector('.run-actions a[href$="/bundle.zip"]')).toBeNull();
  const response = await app.fetch(webRequest(`${run.path}/bundle.zip`));
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe(run.path);
});

test('shows promotion guidance when the first run fails a rule', async () => {
  const run = await save(fixtureText('rules-tests-after-edit.jsonl'), 'Candidate');
  const document = await page(run.path);
  expect(document.querySelector('.run-verdict .verdict')?.textContent).toBe('FAIL');
  expect(document.querySelector('.run-verdict')?.textContent).toContain(say('no-golden'));
});

test('promotes a run, deletes it and its steps at once, and rejects unknown runs', async () => {
  const run = await save(reference, 'Reference');
  expect((await page(run.path)).querySelector('.btn-primary')?.textContent).toBe('Promote to golden');

  const promoted = await app.fetch(webRequest(`${run.path}/promote`, ''));
  expect(promoted.status).toBe(303);
  expect(promoted.headers.get('location')).toBe(run.path);
  expect((await store.findSuiteBySlug(suite.slug))?.goldenRunId).toBe(run.run.id);
  const promotedPage = await page(run.path);
  expect(promotedPage.querySelector('.run-actions')?.textContent).toContain('This is the golden run.');
  expect(promotedPage.querySelector('.run-verdict .verdict')?.textContent).toBe('NO_GOLDEN');
  expect(promotedPage.querySelector('main')?.textContent).not.toContain(say('no-golden'));

  const deleted = await app.fetch(webRequest(`${run.path}/delete`, ''));
  expect(deleted.status).toBe(303);
  expect(deleted.headers.get('location')).toBe(path);
  expect(await store.getSteps(run.run.id)).toEqual([]);
  expect((await store.findSuiteBySlug(suite.slug))?.goldenRunId).toBeNull();
  expect((await app.fetch(webRequest(run.path))).status).toBe(404);
  expect((await app.fetch(webRequest(`${run.path}/promote`, ''))).status).toBe(404);
  expect((await app.fetch(webRequest(`${run.path}/delete`, ''))).status).toBe(404);
  expect((await app.fetch(webRequest(`${run.path}/bundle.zip`))).status).toBe(404);
});

test('retains the stored first difference when its reference is deleted', async () => {
  const { golden, candidate } = await pair('pair-test-missing');
  const deleted = await app.fetch(webRequest(`${golden.path}/delete`, ''));
  expect(deleted.status).toBe(303);
  const document = await page(candidate.path);
  expect(document.querySelector('.run-paired')).toBeNull();
  expect(document.querySelector('#run-tab-golden')).toBeNull();
  expect(document.querySelector('.run-tabs')).toBeNull();
  expect(document.querySelector('.run-cell--golden')).toBeNull();
  expect(document.querySelector('.first-difference h2')?.textContent).toBe('First difference: golden run step 9, test missing');
  expect(document.querySelector('#step-g-9')?.textContent).toBe('The reference run was deleted.');
});

test('rejects a run from another suite, a missing suite and an out-of-range ID', async () => {
  const run = await save(reference, 'Reference');
  const other = await createSuite(store, { name: `other-web-run-${crypto.randomUUID()}` });
  if (!other.ok) throw new Error(other.message);
  try {
    const wrongSuite = `/suites/${other.suite.slug}/runs/${run.run.id}`;
    expect((await app.fetch(webRequest(wrongSuite))).status).toBe(404);
    expect((await app.fetch(webRequest(`${wrongSuite}/bundle.zip`))).status).toBe(404);
    expect((await app.fetch(webRequest(`${wrongSuite}/promote`, ''))).status).toBe(404);
    expect((await app.fetch(webRequest(`${wrongSuite}/delete`, ''))).status).toBe(404);
    expect((await app.fetch(webRequest(`/suites/${suite.slug}-missing/runs/${run.run.id}`))).status).toBe(404);
    expect((await app.fetch(webRequest(`${path}/runs/2147483648`))).status).toBe(404);
  } finally {
    await store.deleteSuite(other.suite.id);
  }
});

test('serves bundle headers on HEAD and records completion and one usage event on GET', async () => {
  const { candidate } = await pair('pair-path');
  const marker = 'docs/replacement.md';
  const replacement = await save(JSON.stringify({ tool: 'Read', args: { path: marker } }), 'New reference');
  expect(await promote(store, suite.slug, replacement.run.id)).toBe(true);

  const before = await page(candidate.path);
  expect(before.querySelector('.next-actions li:nth-child(3) .next-action-heading')?.textContent).toBe('3.');
  expect(before.querySelector('.first-difference h2')?.textContent).toBe('First difference: step 6, path changed');

  const bundleRequest = webRequest(`${candidate.path}/bundle.zip`);
  const runBefore = await store.getRun(suite.id, candidate.run.id);
  const bundleUsage = () => store.queryText("SELECT event FROM usage WHERE suite_number = $1 AND event = 'bundle'", [suite.id]);

  const head = await app.fetch(new Request(bundleRequest, { method: 'HEAD' }));
  expect(head.status).toBe(200);
  expect(await head.text()).toBe('');
  expect((await store.findSuiteBySlug(suite.slug))?.bundleDownloaded).toBe(false);
  expect(await store.getRun(suite.id, candidate.run.id)).toEqual(runBefore);
  expect(await bundleUsage()).toEqual([]);

  const response = await app.fetch(bundleRequest);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('application/zip');
  expect(response.headers.get('content-disposition')).toBe(`attachment; filename="runsplit-${suite.slug}-2041-01-02.zip"`);
  expect(head.headers.get('content-type')).toBe(response.headers.get('content-type'));
  expect(head.headers.get('content-disposition')).toBe(response.headers.get('content-disposition'));
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
  expect(Object.keys(files).sort()).toEqual(['DIFF-REPORT.md', 'check-trace.mjs', 'golden.trace.jsonl', 'policy.json']);
  expect(strFromU8(files['golden.trace.jsonl'])).toContain(marker);
  const after = await page(candidate.path);
  expect(after.querySelector('.next-actions li:nth-child(3) .next-action-heading')?.textContent).toBe('3. Done');
  expect((await store.findSuiteBySlug(suite.slug))?.bundleDownloaded).toBe(true);
  expect(await bundleUsage()).toEqual([{ event: 'bundle' }]);
});

test('uses the error pages when the bundle fails or the database is unavailable', async () => {
  const { candidate } = await pair('pair-path');
  const request = webRequest(`${candidate.path}/bundle.zip`);
  const failedBundle = createApp(webContext(store, () => new Date(NaN)));
  const failedRead = createApp(webContext({ ...store, getSteps: async () => { throw new DatabaseUnavailable(); } }, () => at));
  const error = await failedBundle.fetch(request);
  expect(error.status).toBe(500);
  expect(parseHTML(await error.text()).document.querySelector('main p')?.textContent).toBe(say('web-error-message'));
  const db = await failedRead.fetch(request);
  expect(db.status).toBe(503);
  expect(parseHTML(await db.text()).document.querySelector('main p')?.textContent).toBe(say('db-down'));
  expect((await store.findSuiteBySlug(suite.slug))?.bundleDownloaded).toBe(false);
});

test('escapes the tool name and marks tool, arguments and reason parameters as trace text', async () => {
  const golden = await save(JSON.stringify({ tool: 'Read', args: {} }), 'Reference');
  expect(await promote(store, suite.slug, golden.run.id)).toBe(true);
  const candidate = await save(JSON.stringify({ tool: '<script>', args: { query: '<search>' } }), 'Candidate');
  const response = await app.fetch(webRequest(candidate.path));
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain('<code data-trace>&lt;script&gt;</code>');
  const document = parseHTML(html).document;
  expect(document.querySelector('main script')).toBeNull();
  expect(document.querySelector('#step-c-1 .step-tool [data-trace]')?.textContent).toBe('<script>');
  expect([...document.querySelectorAll('#step-c-1 .run-arguments [data-trace]')].map((node) => node.textContent))
    .toEqual(['query', '<search>']);
  expect([...document.querySelectorAll('.run-step-link [data-trace]')].map((node) => node.textContent))
    .toEqual(['1', '<script>', 'Read']);
});
