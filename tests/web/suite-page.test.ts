import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import { say } from '../../src/modules/copy/messages.ts';
import { formatSydney } from '../../src/modules/core/time.ts';
import { createSuite, promote } from '../../src/modules/runs/index.ts';
import { DatabaseUnavailable, type Store } from '../../src/modules/store/index.ts';
import { createApp } from '../../src/server.ts';
import { freshStore, searchEveryColumn } from '../helpers/test-db.ts';
import { webContext, webRequest } from '../helpers/test-web.ts';
import { fixtureText } from '../helpers/trace-fixtures.ts';
import { demoApp, demoPaths, page as proofPage, withIsolatedStore } from '../proof/helpers.ts';

const at = new Date('2041-01-02T03:04:00Z');
const trace = fixtureText('pair-path.golden.jsonl');
type PageDocument = ReturnType<typeof parseHTML>['document'];
type PageElement = PageDocument['documentElement'];
let store: Store;
let app: ReturnType<typeof createApp>;
let slug: string;
let suiteId: number;
let path: string;

beforeAll(async () => {
  store = await freshStore({ reusePreparedSchema: true });
  app = createApp(webContext(store, () => at));
  await app.ready();
});

beforeEach(async () => {
  slug = `web-suite-${crypto.randomUUID()}`;
  path = `/suites/${slug}`;
  const created = await createSuite(store, { name: `${slug} <&>` });
  if (!created.ok) throw new Error(created.message);
  suiteId = created.suite.id;
});

afterEach(async () => {
  if (!suiteId) return;
  await store.deleteSuite(suiteId);
  await store.queryText('DELETE FROM usage WHERE suite_number = $1 OR (suite_number IS NULL AND at = $2)', [suiteId, at]);
});
afterAll(() => store?.close());

async function page(url = path) {
  const response = await app.fetch(webRequest(url));
  expect(response.status).toBe(200);
  return parseHTML(await response.text()).document;
}

function runRequest(text: string, label: string, file?: File): Request {
  const form = new FormData();
  form.set('trace_text', text);
  form.set('label', label);
  if (file) form.set('trace_file', file);
  return webRequest(`${path}/runs`, form);
}

function readRunLocation(response: Response): string {
  expect(response.status).toBe(303);
  const location = response.headers.get('location');
  expect(location).toMatch(new RegExp(`^${path}/runs/\\d+$`));
  return location!;
}

function textareaText(document: PageDocument, selector: string): string {
  // Linkedom treats textarea contents as raw text. Apply the browser's newline and entity handling.
  const text = document.querySelector(selector)!.textContent.replace(/^\n/, '');
  return parseHTML(`<p>${text}</p>`).document.querySelector('p')!.textContent;
}

test('renders the operator sections in order, with no pitch and one primary button', async () => {
  const document = await page();
  expect(document.title).toBe(`${slug} <&> - RunSplit`);
  const sections = Array.from(document.querySelector('.suite-page')!.children, (element: PageElement) =>
    element.getAttribute('aria-label') ?? element.querySelector('h1, h2, a')?.textContent);
  expect(sections).toEqual(['Next actions', `${slug} <&>`, 'Run history', 'Rules', 'Description', 'Delete suite']);
  const upload = document.querySelector('form[action$="/runs"]')!;
  expect(upload.previousElementSibling?.textContent).toBe(say('upload-warning'));
  expect(upload.previousElementSibling?.previousElementSibling?.textContent).toBe(say('no-golden'));
  expect(document.querySelectorAll('main .btn-primary')).toHaveLength(1);
  expect(document.querySelector('main .btn-primary')?.textContent).toBe('Add run');
  expect(document.querySelectorAll('button[type="submit"][disabled]')).toHaveLength(0);
  expect(document.querySelectorAll('table')).toHaveLength(0);
  for (const pitch of [
    'See the exact step where your agent changed.',
    "Save one run you're happy with. RunSplit compares each new run with it, points to the first step that differs and checks your rules. No account, no model calls.",
    'Know what changed before your agent ships it.', 'Free:', 'Pro Cloud CI Sync', 'Join the Pro Cloud CI Sync waitlist',
  ]) expect(document.body.textContent).not.toContain(pitch);
  expect((await app.fetch(webRequest(`${path}-missing`))).status).toBe(404);
});

test('shows the exact next actions and marks progress through download', async () => {
  async function progress() {
    const document = await page();
    return Array.from(document.querySelectorAll('.next-actions li'), (li: PageElement) => ({
      text: li.textContent?.trim().replace(/\s+/g, ' '), done: li.classList.contains('done'), next: li.classList.contains('next'),
    }));
  }
  expect(await progress()).toEqual([
    { text: '1. Add a run (about 1 minute)', done: false, next: true },
    { text: '2. Promote your reference run (a few seconds)', done: false, next: false },
    { text: '3. Download the CI bundle (a few seconds)', done: false, next: false },
  ]);
  const runPath = readRunLocation(await app.fetch(runRequest(trace, 'Reference')));
  expect((await progress()).map(({ done, next }) => [done, next])).toEqual([[true, false], [false, true], [false, false]]);
  expect(await promote(store, slug, Number(runPath.split('/').at(-1)))).toBe(true);
  expect(await progress()).toEqual([
    { text: '1. Done Add a run (about 1 minute)', done: true, next: false },
    { text: '2. Done Promote your reference run (a few seconds)', done: true, next: false },
    { text: '3. Download the CI bundle (a few seconds)', done: false, next: true },
  ]);
  expect((await page()).querySelector('.suite-golden a')?.textContent).toBe('Reference');
  await store.markBundleDownloaded(suiteId);
  const complete = await progress();
  expect(complete.map(({ done, next }) => [done, next])).toEqual([[true, false], [true, false], [true, false]]);
  expect(complete[2].text).toBe('3. Done Download the CI bundle (a few seconds)');
});

test('shows the golden field once on the demo suite and keeps its run label', () => withIsolatedStore(async (demoStore) => {
  const seeded = demoApp(demoStore);
  await seeded.ready();
  const { suitePath } = await demoPaths(demoStore);
  const { document } = await proofPage(seeded, suitePath);
  expect(document.body.textContent.match(/Golden run:/g)).toHaveLength(1);
  expect(document.querySelector('.suite-golden')?.textContent).toBe('Golden run: Golden run');
}));

test('links to the date for an unlabelled golden run and keeps the history fallback', async () => {
  const runPath = readRunLocation(await app.fetch(runRequest(trace, '')));
  const runId = Number(runPath.split('/').at(-1));
  expect(await promote(store, slug, runId)).toBe(true);
  const document = await page();
  const golden = document.querySelector('.suite-golden');
  expect(golden?.textContent).toBe(`Golden run: ${formatSydney(at)}`);
  const link = golden?.querySelector('a');
  expect(link?.getAttribute('href')).toBe(runPath);
  expect(link?.querySelector('time')?.getAttribute('datetime')).toBe(at.toISOString());
  expect(link?.querySelector('time')?.textContent).toBe(formatSydney(at));
  expect(document.querySelector('.run-history .history-label')?.textContent).toBe(`Run ${runId}`);
});

test('prefers a non-empty file, uses paste for an empty file and lists history newest first', async () => {
  const first = readRunLocation(await app.fetch(runRequest(trace, '<Reference>', new File([], 'empty.jsonl'))));
  await promote(store, slug, Number(first.split('/').at(-1)));
  const file = new File([fixtureText('pair-path.candidate.jsonl')], 'trace.txt');
  const second = readRunLocation(await app.fetch(runRequest('bad paste', 'Candidate', file)));
  const document = await page();
  const rows = Array.from(document.querySelectorAll('ul.run-history li a'), (row: PageElement) => ({
    href: row.getAttribute('href'), text: row.textContent?.trim().replace(/\s+/g, ' '),
  }));
  expect(rows).toEqual([
    { href: second, text: 'Candidate 2041-01-02 14:04 7 steps FAIL path-changed' },
    { href: first, text: '<Reference> 2041-01-02 14:04 7 steps NO_GOLDEN' },
  ]);
  expect(document.querySelector('main [data-trace] reference')).toBeNull();
});

test('shows an empty-upload error at the top and by the paste field, keeping both entries', async () => {
  const response = await app.fetch(runRequest(' \n ', '  Trial <&>  '));
  expect(response.status).toBe(422);
  const { document } = parseHTML(await response.text());
  expect(document.querySelector('main')?.firstElementChild?.getAttribute('role')).toBe('alert');
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(say('form-error-summary'));
  expect(document.querySelector('#trace_text-error')?.textContent).toBe(`Error: ${say('empty')}`);
  expect(document.querySelector('#trace_text')?.getAttribute('aria-describedby')).toBe('trace_text-error');
  expect(document.querySelector('#trace_text')?.getAttribute('aria-invalid')).toBe('true');
  expect(textareaText(document, '#trace_text')).toBe(' \n ');
  expect(document.querySelector('#label')?.getAttribute('value')).toBe('  Trial <&>  ');
  expect(document.querySelector('#label')?.hasAttribute('aria-invalid')).toBe(false);
  expect(document.querySelector('#label-error')).toBeNull();
  expect(document.querySelectorAll('button[type="submit"][disabled]')).toHaveLength(0);
});

test('shows a rejected upload once by the file picker and keeps the pasted text', async () => {
  const file = new File([fixtureText('unknown.json')], 'unknown.json');
  const response = await app.fetch(runRequest(trace, 'Trial', file));
  expect(response.status).toBe(422);
  const { document } = parseHTML(await response.text());
  const picker = document.querySelector('#trace_file');
  const message = `Error: ${say('unknown-format')}`;
  expect([...document.querySelectorAll('[role="alert"]')].map((node) => node.textContent)).toEqual([say('form-error-summary')]);
  expect([...document.querySelectorAll('.field-error')].map((node) => node.id)).toEqual(['trace_file-error']);
  expect(picker?.getAttribute('aria-invalid')).toBe('true');
  expect(picker?.getAttribute('aria-describedby')).toBe('trace_file-error');
  expect(picker?.nextElementSibling?.id).toBe('trace_file-error');
  expect(picker?.nextElementSibling?.textContent).toBe(message);
  expect(document.querySelector('#trace_text')?.hasAttribute('aria-invalid')).toBe(false);
  expect(textareaText(document, '#trace_text')).toBe(trace.replace(/\r\n?/g, '\n'));
  expect(document.querySelector('#label')?.getAttribute('value')).toBe('Trial');
});

test('shows a bad paste once by the trace box and keeps both entries', async () => {
  const text = 'bad JSON';
  const response = await app.fetch(runRequest(text, 'Trial'));
  expect(response.status).toBe(422);
  const { document } = parseHTML(await response.text());
  expect([...document.querySelectorAll('[role="alert"]')].map((node) => node.textContent)).toEqual([say('form-error-summary')]);
  expect([...document.querySelectorAll('.field-error')].map((node) => node.id)).toEqual(['trace_text-error']);
  expect(document.querySelector('#trace_text-error')?.textContent).toBe(`Error: ${say('not-json', { n: 1 })} ${say('unknown-format')}`);
  expect(document.querySelector('#trace_text')?.getAttribute('aria-describedby')).toBe('trace_text-error');
  expect(document.querySelector('#trace_text')?.getAttribute('aria-invalid')).toBe('true');
  expect(textareaText(document, '#trace_text')).toBe(text);
  expect(document.querySelector('#label')?.getAttribute('value')).toBe('Trial');
});

test.each([['pasted trace', false], ['uploaded trace', true]] as const)('marks only the label invalid with a valid %s', async (_source, fromFile) => {
  const label = 'x'.repeat(81);
  const file = fromFile ? new File([trace], 'trace.jsonl') : undefined;
  const response = await app.fetch(runRequest(trace, label, file));
  expect(response.status).toBe(422);
  const { document } = parseHTML(await response.text());
  const input = document.querySelector('#label');
  const message = `Error: ${say('label-too-long')}`;
  expect([...document.querySelectorAll('[role="alert"]')].map((node) => node.textContent)).toEqual([say('form-error-summary')]);
  expect([...document.querySelectorAll('.field-error')].map((node) => node.id)).toEqual(['label-error']);
  expect(input?.getAttribute('aria-invalid')).toBe('true');
  expect(input?.getAttribute('aria-describedby')).toBe('label-error');
  expect(input?.nextElementSibling?.id).toBe('label-error');
  expect(input?.nextElementSibling?.textContent).toBe(message);
  expect(document.querySelector('#trace_text')?.hasAttribute('aria-invalid')).toBe(false);
  expect(document.querySelector('#trace_file')?.hasAttribute('aria-invalid')).toBe(false);
  expect(textareaText(document, '#trace_text')).toBe(trace.replace(/\r\n?/g, '\n'));
  expect(input?.getAttribute('value')).toBe(label);
});

test('returns a retryable form on a server error and the 503 page on a database failure', async () => {
  const failing = (error: Error) => createApp(webContext({
    ...store, insertRunWithSteps: async () => { throw error; },
  }, () => at));
  const serverError = await failing(new Error('Private detail')).fetch(runRequest(trace, 'Trial'));
  expect(serverError.status).toBe(500);
  const { document } = parseHTML(await serverError.text());
  expect([...document.querySelectorAll('[role="alert"]')].map((node) => node.textContent)).toEqual([say('form-error-summary')]);
  expect([...document.querySelectorAll('.field-error')].map((node) => node.id)).toEqual(['trace_text-error']);
  expect(document.querySelector('#trace_text-error')?.textContent).toBe(`Error: ${say('server-error')}`);
  expect(document.querySelector('#trace_text')?.hasAttribute('aria-invalid')).toBe(false);
  expect(textareaText(document, '#trace_text')).toBe(trace.replace(/\r\n?/g, '\n'));
  expect(document.querySelector('#label')?.getAttribute('value')).toBe('Trial');
  const dbError = await failing(new DatabaseUnavailable()).fetch(runRequest(trace, 'Trial'));
  expect(dbError.status).toBe(503);
  expect(parseHTML(await dbError.text()).document.querySelector('main p')?.textContent).toBe(say('db-down'));
});

test('saving rules changes the history verdict and form on the next load', async () => {
  const file = fixtureText('pair-path.golden.jsonl').trimEnd().split('\n').slice(0, -1).join('\n');
  readRunLocation(await app.fetch(runRequest(file, 'Edited')));
  expect((await page()).querySelector('.run-history .verdict')?.textContent).toBe('FAIL');
  const response = await app.fetch(webRequest(`${path}/rules`, new URLSearchParams({
    'write-paths': 'on', prefixes: 'src/\r\ntests/', 'forbidden-commands': 'on', 'check-sql-drop': 'on',
    patterns: 'custom command', budget: 'on', maxSteps: '9', maxTokens: '100', maxSeconds: '30',
    'final-exit': 'on', 'fail-on-difference': 'on',
  })));
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe(path);
  const document = await page();
  expect(document.querySelector('.run-history .verdict')?.textContent).toBe('NO_GOLDEN');
  expect(document.querySelectorAll('.rule-switch input[type="checkbox"]')).toHaveLength(6);
  expect(document.querySelectorAll('.built-in-checks input[type="checkbox"]')).toHaveLength(9);
  expect(document.querySelector('[name="tests-after-edit"]')?.hasAttribute('checked')).toBe(false);
  expect(document.querySelector('[name="write-paths"]')?.hasAttribute('checked')).toBe(true);
  expect(document.querySelector('[name="check-sql-drop"]')?.hasAttribute('checked')).toBe(true);
  expect(document.querySelector('[name="check-rm-root"]')?.hasAttribute('checked')).toBe(false);
  expect(document.querySelector('#prefixes')?.textContent).toBe('src/\ntests/');
  expect(document.querySelector('#patterns')?.textContent).toBe('custom command');
  expect(document.querySelector('#maxSteps')?.getAttribute('value')).toBe('9');
  expect(document.querySelector('#maxTokens')?.getAttribute('value')).toBe('100');
  expect(document.querySelector('#maxSeconds')?.getAttribute('value')).toBe('30');
});

test('invalid rules show field messages and keep typed inputs and switch state', async () => {
  const response = await app.fetch(webRequest(`${path}/rules`, new URLSearchParams({
    'write-paths': 'on', prefixes: '  \n ', patterns: '  custom <&>  ', budget: 'on', maxSteps: 'two', maxSeconds: '0',
  })));
  expect(response.status).toBe(422);
  const { document } = parseHTML(await response.text());
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(say('form-error-summary'));
  expect(document.querySelector('#prefixes-error')?.textContent).toContain(say('rule-prefixes-invalid'));
  expect(document.querySelector('#maxSteps-error')?.textContent).toContain(say('rule-budget-invalid'));
  expect(document.querySelector('#maxSeconds-error')?.textContent).toContain(say('rule-budget-invalid'));
  expect(document.querySelector('#prefixes')?.textContent).toBe('  \n ');
  expect(textareaText(document, '#patterns')).toBe('  custom <&>  ');
  expect(document.querySelector('#maxSteps')?.getAttribute('value')).toBe('two');
  expect(document.querySelector('[name="write-paths"]')?.hasAttribute('checked')).toBe(true);
  expect((await page()).querySelector('[name="write-paths"]')?.hasAttribute('checked')).toBe(false);
});

test('saves a description without NULs and displays it after the redirect', async () => {
  const response = await app.fetch(webRequest(`${path}/description`, new URLSearchParams({ description: 'Suite\0 notes' })));
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe(path);
  expect(textareaText(await page(), '#description')).toBe('Suite notes');
});

test('saves a pasted run with a NUL in its label and displays the cleaned label in history', async () => {
  const runPath = readRunLocation(await app.fetch(runRequest(trace, 'Trial\0 run')));
  await page(runPath);
  const suite = await page();
  expect(suite.querySelector(`.run-history a[href="${runPath}"] .history-label`)?.textContent).toBe('Trial run');
});

test('saves a trimmed description and deletes a suite and its runs and steps after confirmation', async () => {
  const response = await app.fetch(webRequest(`${path}/description`, new URLSearchParams({ description: '  A suite <&>  ' })));
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe(path);
  expect(textareaText(await page(), '#description')).toBe('A suite <&>');

  const marker = `delete-marker-${slug}`;
  const runPath = readRunLocation(await app.fetch(runRequest(JSON.stringify({ tool: 'Read', args: { path: marker } }), 'Delete me')));
  const runId = Number(runPath.split('/').at(-1));
  const confirm = await page(`${path}/delete`);
  expect(confirm.querySelector('main p')?.textContent).toBe("Delete this suite and its 1 runs? This can't be undone.");
  expect(confirm.querySelector('button[type="submit"]')?.textContent).toBe('Delete suite');
  expect(confirm.querySelector('main a')?.getAttribute('href')).toBe(path);
  expect(await searchEveryColumn(store, marker)).toContainEqual({ table: 'steps', column: 'args' });

  const deleted = await app.fetch(webRequest(`${path}/delete`, ''));
  expect(deleted.status).toBe(303);
  expect(deleted.headers.get('location')).toBe('/');
  expect(await store.findSuiteBySlug(slug)).toBeNull();
  expect(await store.getRun(suiteId, runId)).toBeNull();
  expect(await store.getSteps(runId)).toEqual([]);
  expect(await searchEveryColumn(store, marker)).toEqual([]);
});
