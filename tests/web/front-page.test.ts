import { afterAll, beforeAll, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { readConfig } from '../../src/modules/config/index.ts';
import { demoStrip, seedDemo } from '../../src/modules/demo/index.ts';
import { DatabaseUnavailable, type Store } from '../../src/modules/store/index.ts';
import { storedWaitlistEntry } from '../../src/modules/store/test-support.ts';
import { createApp } from '../../src/server.ts';
import { freshStore } from '../helpers/test-db.ts';
import { webContext, webRequest } from '../helpers/test-web.ts';

const at = new Date('2041-04-02T03:04:05.678Z');
const headline = 'See the exact step where your agent changed.';
const subLine = "Save one run you're happy with. RunSplit compares each new run with it, points to the first step that differs and checks your rules. No account, no model calls.";
const summary = 'Check the fields marked below and try again.';

type PageDocument = ReturnType<typeof parseHTML>['document'];
type PageElement = PageDocument['documentElement'];
type PageNode = PageElement['childNodes'][number];
let store: Store;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  const settings = parseEnv(readFileSync(new URL('../../.env.example', import.meta.url), 'utf8'));
  const config = readConfig(settings);
  store = await freshStore({ reusePreparedSchema: true });
  app = createApp({ ...webContext(store, () => at), config });
  await app.ready();
});

afterAll(() => store?.close());

async function page(response: Response, status = 200): Promise<PageDocument> {
  expect(response.status).toBe(status);
  return parseHTML(await response.text()).document;
}

function visibleProse(node: PageNode): string {
  if (node.nodeType === 3) return node.textContent ?? '';
  if (node.nodeType !== 1) return '';
  const element = node as PageElement;
  if (element.matches('[data-trace], button, .front-demo-link')) return '';
  // Inline text can be split into separate nodes at an escaped apostrophe.
  const text = Array.from(node.childNodes, visibleProse).join('');
  return element.matches('div, p, h1, li') ? ` ${text} ` : text;
}

const wordCount = (text: string) => text.trim().split(/\s+/u).length;

function expectEnabledSubmits(document: PageDocument): void {
  expect(document.querySelectorAll('button[type="submit"]')).toHaveLength(1);
  expect(document.querySelectorAll('button[type="submit"][disabled]')).toHaveLength(0);
}

test('renders P7.1 in order, within both word budgets, with one primary button', async () => {
  const document = await page(await app.fetch(webRequest('/')));
  const main = document.querySelector('main')!;
  const action = main.querySelector('.front-main-action')!;
  const sections = Array.from(main.children, (element: PageElement) => element);
  expect(sections).toEqual([
    main.querySelector('h1'), main.querySelector('.front-sub-line'), main.querySelector('.front-demo'),
    action, main.querySelector('.front-pricing'), main.querySelector('.front-story'),
  ]);
  expect(main.nextElementSibling?.tagName).toBe('FOOTER');
  expect(document.title).toBe('RunSplit - Agent regression checks');
  expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(subLine);
  expect(sections[0].textContent).toBe(headline);
  expect(wordCount(sections[0].textContent ?? '')).toBeLessThanOrEqual(12);
  expect(sections[1].textContent).toBe(subLine);

  const beforeAction: string[] = [];
  for (const node of main.childNodes) {
    if (node === action) break;
    beforeAction.push(visibleProse(node));
  }
  expect(wordCount(beforeAction.join(' '))).toBeLessThanOrEqual(45);
  const demo = demoStrip();
  expect(Array.from(sections[2].children, (cell: PageElement) => cell.querySelector('p')?.textContent)).toEqual([
    'Golden', 'This run Path changed', 'FAIL: 3 rules',
  ]);
  expect(Array.from(sections[2].querySelectorAll('[data-trace]'), (node: PageElement) => node.textContent)).toEqual([
    '8', demo.goldenStep, '8', demo.regressedStep, ...demo.failedRules,
  ]);
  expect(action.querySelector('form[method="post"][action="/suites"] label[for="name"]')?.textContent).toBe('Suite name');
  expect(action.querySelector('form input#name')?.getAttribute('name')).toBe('name');
  expect(document.querySelectorAll('main .btn-primary')).toHaveLength(1);
  expect(action.querySelector('button.btn-primary')?.textContent).toBe('Create a suite');
  expectEnabledSubmits(document);
  expect(sections[5].textContent).toBe('Know what changed before your agent ships it.');
});

test('renders the exact price, Pro and footer lines and replaces the waitlist form with one mailto link', async () => {
  const document = await page(await app.fetch(webRequest('/')));
  const pricing = document.querySelector('.front-pricing')!;
  const links = pricing.querySelectorAll('a[href^="mailto:"]');
  expect(links).toHaveLength(1);
  const [link] = links;
  const linkText = 'Join the Pro Cloud CI Sync waitlist: email hello@codingkoala.io';
  expect(link.getAttribute('href')).toBe('mailto:hello@codingkoala.io?subject=RunSplit%20Pro%20waitlist');
  expect(link.textContent).toBe(linkText);
  expect(link.parentElement?.matches('p.front-waitlist')).toBe(true);
  expect(pricing.children[3]).toBe(link.parentElement);
  expect(Array.from(pricing.children, (line: PageElement) => line.textContent)).toEqual([
    'Free: runs on your machine, no account.',
    'Pro Cloud CI Sync: A$49 a month, including GST. Waitlist only: no payment is taken now.',
    "Pro Cloud CI Sync (planned): keeps your team's golden runs and rules in one shared place, so CI in every repository checks against the same baseline, with run history across repositories.",
    linkText,
  ]);
  expect(document.querySelector('input[type="email"], #email, input[name="news"], #waitlist-notice, form[action="/waitlist"]'))
    .toBeNull();
  expect(document.body.textContent).not.toContain('Your email and the waitlist.');

  const footer = document.querySelector('footer')!;
  expect(footer.querySelector('p')?.textContent).toBe('RunSplit is a product of Coding Koalas Pty Ltd.');
  expect(Array.from(footer.querySelectorAll('a'), (link: PageElement) => link.getAttribute('href'))).toEqual(['/privacy', '/terms']);
});

test('uses the configured CONTACT_EMAIL in both the waitlist href and text', async () => {
  const config = readConfig({ CONTACT_EMAIL: 'pro+waitlist@example.test' });
  const configuredApp = createApp({ ...webContext(store, () => at), config });
  const document = await page(await configuredApp.fetch(webRequest('/')));
  const link = document.querySelector('.front-pricing .front-waitlist a');
  expect(link?.getAttribute('href')).toBe('mailto:pro%2Bwaitlist@example.test?subject=RunSplit%20Pro%20waitlist');
  expect(link?.textContent).toBe('Join the Pro Cloud CI Sync waitlist: email pro+waitlist@example.test');
});

test('POST /waitlist returns the normal 404 page and stores no row', async () => {
  const email = `front-${crypto.randomUUID()}@example.test`;
  const body = new URLSearchParams({ email, news: 'on' });
  try {
    const document = await page(await app.fetch(webRequest('/waitlist', body)), 404);
    expect(document.querySelector('h1')?.textContent).toBe('Page not found');
    expect(await storedWaitlistEntry(store, email)).toBeNull();
  } finally {
    await store.removeWaitlist(email);
  }
});

test('suite creation retains invalid names and redirects to the new suite', async () => {
  const name = `front-suite-${crypto.randomUUID()}`;
  const invalid = '"<&>'.repeat(21);
  const request = (value: string) => webRequest('/suites', new URLSearchParams({ name: value }));
  const document = await page(await app.fetch(request(invalid)), 422);
  expect(document.querySelector('main > :first-child[role="alert"]')?.textContent).toBe(summary);
  expect(document.querySelector('#name-error')?.textContent).toBe('Error: Give the suite a name of 1 to 80 characters.');
  expect(document.querySelector('#name')?.getAttribute('value')).toBe(invalid);
  expectEnabledSubmits(document);

  try {
    const created = await app.fetch(request(name));
    expect(created.status).toBe(303);
    expect(created.headers.get('Location')).toBe(`/suites/${name}`);
    expect(await store.findSuiteBySlug(name)).toMatchObject({ name, slug: name, description: '' });
  } finally {
    const suite = await store.findSuiteBySlug(name);
    if (suite) await store.deleteSuite(suite.id);
  }
});

test('suite creation removes NULs from names and rejects a NUL-only name', async () => {
  const id = crypto.randomUUID();
  const slug = `front-suite-${id}`;
  const request = (name: string) => webRequest('/suites', new URLSearchParams({ name }));
  const invalid = await page(await app.fetch(request('\0')), 422);
  expect(invalid.querySelector('#name-error')?.textContent).toBe('Error: Give the suite a name of 1 to 80 characters.');

  try {
    const created = await app.fetch(request(`front-su\0ite-${id}`));
    expect(created.status).toBe(303);
    expect(created.headers.get('location')).toBe(`/suites/${slug}`);
    const suite = await page(await app.fetch(webRequest(`/suites/${slug}`)));
    expect(suite.querySelector('main h1')?.textContent).toBe(slug);
  } finally {
    const suite = await store.findSuiteBySlug(slug);
    if (suite) await store.deleteSuite(suite.id);
  }
});

test('suite creation shows the database error page when the database is unavailable', async () => {
  const unavailable = async () => { throw new DatabaseUnavailable(); };
  const failedApp = createApp(webContext({ ...store, slugsStartingWith: unavailable }, () => at));
  const suitePage = await page(await failedApp.fetch(webRequest('/suites', new URLSearchParams({ name: 'My suite' }))), 503);
  expect(suitePage.querySelector('h1')?.textContent).toBe('Database unavailable');
  expect(suitePage.querySelector('main p')?.textContent).toBe("RunSplit can't reach its database. Try again in a minute.");
});

test('links to the stored demo and omits the link after it is deleted', async () => {
  const schema = `front_demo_test_${crypto.randomUUID().replaceAll('-', '')}`;
  await store.queryText(`CREATE SCHEMA ${schema}`);
  let demoStore: Store | undefined;
  try {
    demoStore = await freshStore({ reusePreparedSchema: true, schema });
    const demoApp = createApp(webContext(demoStore, () => at), [seedDemo]);
    const before = await page(await demoApp.fetch(webRequest('/')));
    const demo = await demoStore.findDemoSuite();
    if (!demo) throw new Error('Expected the seeded demo.');
    const link = before.querySelector('.front-main-action .front-demo-link');
    expect(link?.textContent).toBe('Open the demo suite');
    expect(link?.getAttribute('href')).toBe(`/suites/${demo.slug}`);

    await demoStore.deleteSuite(demo.id);
    const after = await page(await demoApp.fetch(webRequest('/')));
    expect(after.querySelector('.front-main-action .front-demo-link')).toBeNull();
    expect(after.querySelector('.front-demo')).not.toBeNull();
  } finally {
    try {
      await demoStore?.close();
    } finally {
      await store.queryText(`DROP SCHEMA ${schema} CASCADE`);
    }
  }
});
