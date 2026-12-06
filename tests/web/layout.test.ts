import { expect, test } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { createApp, type AppContext } from '../../src/server.ts';
import { DatabaseUnavailable, type Store } from '../../src/modules/store/index.ts';
import { errorSummary, fieldMessage, redirect } from '../../src/modules/web/forms.ts';
import { escapeHtml, trademarkNames, traceText } from '../../src/modules/web/html.ts';
import { renderPage } from '../../src/modules/web/layout.ts';

const origin = 'http://127.0.0.1:5250';
const request = (path: string, method = 'GET') => new Request(origin + path, { method });
const footer = 'RunSplit is a product of Coding Koalas Pty Ltd.';
const dbDown = "RunSplit can't reach its database. Try again in a minute.";

function context(migrate: Store['migrate'] = async () => {}): AppContext {
  return {
    store: { migrate } as Store,
    config: {
      port: 5250, databaseUrl: '', contactEmail: 'contact@example.test', hostingCountries: '', legalUpdated: '2026-12-06',
    },
    log: { event() {} },
    now: () => new Date(0),
  };
}

function securityHeaders(response: Response) {
  expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'self'");
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
}

test('renders one shared header and footer and page-specific legal metadata', async () => {
  const app = createApp(context());
  for (const [path, title, description, contacts] of [
    ['/privacy', 'Privacy', 'What RunSplit keeps on your machine, and what happens if you email us.', 2],
    ['/terms', 'Terms of use', 'The licence and terms for using RunSplit and its CI script.', 1],
  ] as const) {
    const response = await app.fetch(request(path));
    securityHeaders(response);
    expect(response.status).toBe(200);
    const { document } = parseHTML(await response.text());
    expect(document.documentElement.lang).toBe('en-AU');
    expect(document.querySelectorAll('header')).toHaveLength(1);
    expect(document.querySelectorAll('footer')).toHaveLength(1);
    expect(document.querySelector('header a')?.getAttribute('href')).toBe('/');
    expect(document.querySelector('header a')?.textContent).toBe('RunSplit');
    expect(document.querySelectorAll('footer p')).toHaveLength(1);
    expect(document.querySelector('footer p')?.textContent).toBe(footer);
    expect(document.querySelectorAll('footer a')).toHaveLength(2);
    expect(document.querySelector(`footer a[href="${path}"]`)?.textContent).toBe(title);
    expect(document.querySelector('a[href="#main-content"]')).not.toBeNull();
    expect(document.querySelector('main')?.id).toBe('main-content');
    expect(document.title).toBe(title);
    expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(description);
    const links = document.querySelectorAll('main a');
    expect(links).toHaveLength(contacts);
    for (const link of links) {
      expect(link.getAttribute('href')).toBe('mailto:contact@example.test');
      expect(link.textContent).toBe('contact@example.test');
    }
  }
});

test('lists whole trademark names once in the fixed order', () => {
  expect(trademarkNames('Nothing here, and a Rookery.')).toEqual([]);
  expect(trademarkNames('Rook · Anthropic, Cursor, Codex, OpenAI, Cursor, Claude Code and Retrace.'))
    .toEqual(['Claude Code', 'Cursor', 'Codex', 'OpenAI', 'Anthropic', 'Retrace', 'Rook']);
});

test.each([
  ['', ''],
  ['<p>OpenAI</p>', 'OpenAI'],
  ['<p>OpenAI and <em>Claude</em> Code</p>', 'Claude Code and OpenAI'],
  ['<p>Rook and OpenAI with <strong>Claude&nbsp;Code</strong></p>', 'Claude Code, OpenAI and Rook'],
  ["<p>Claude Code</p><a href='/terms'>Terms</a>", 'Claude Code'],
])('joins trademarks in product text and excludes traces (%s)', async (product, expected) => {
  const main = `${product}<section data-trace><p>Anthropic</p>${traceText('Codex', 'code')}</section>`;
  const response = renderPage(context(), { title: 'Example', description: 'A page.', main });
  const { document } = parseHTML(await response.text());
  const paragraphs = Array.from(document.querySelectorAll('footer p'),
    (p: { textContent: string | null }) => p.textContent);
  expect(paragraphs).toEqual(expected
    ? [footer, `${expected} and other names are trademarks of their owners. RunSplit is not affiliated with or endorsed by them.`]
    : [footer]);
});

test('preloads each stylesheet font once and serves local assets with cache and security headers', async () => {
  const app = createApp(context());
  const response = await app.fetch(request('/privacy'));
  const { document } = parseHTML(await response.text());
  const preloads = Array.from(document.querySelectorAll('link[rel="preload"][as="font"]'),
    (link: { getAttribute(name: string): string | null }) => link.getAttribute('href')!);

  const cssResponse = await app.fetch(request('/static/app.css'));
  expect(cssResponse.status).toBe(200);
  expect(cssResponse.headers.get('Content-Type')).toBe('text/css; charset=utf-8');
  const css = await cssResponse.text();
  const fontUrls = [...css.matchAll(/url\("([^"]+\.woff2)"\)/g)].map((match) => match[1]);
  expect(preloads).toHaveLength(7);
  expect(new Set(preloads).size).toBe(preloads.length);
  expect(preloads.sort()).toEqual(fontUrls.sort());

  for (const path of [...preloads, '/static/app.css', '/static/tokens.css', '/static/app.js']) {
    const asset = await app.fetch(request(path, 'HEAD'));
    securityHeaders(asset);
    expect(asset.status).toBe(200);
    expect(asset.headers.has('Cache-Control')).toBe(true);
    expect(Number(asset.headers.get('Content-Length'))).toBeGreaterThan(0);
    expect(await asset.text()).toBe('');
  }
});

test('HEAD returns GET status and headers, with no response body', async () => {
  const app = createApp(context());
  const head = await app.fetch(request('/terms', 'HEAD'));
  const get = await app.fetch(request('/terms'));
  expect(head.status).toBe(200);
  expect(Array.from(head.headers)).toEqual(Array.from(get.headers));
  expect(await head.text()).toBe('');
});

test('an unknown page and requests outside the static allowlist get 404', async () => {
  const app = createApp(context());
  for (const path of [
    '/missing', '/static', '/static/%2e%2e/server.ts', '/static/fonts/..%2fapp.css',
    '/static/fonts/..%5capp.css', '/static/fonts/OFL-IBMPlexSans.txt', '/static/fonts/missing.woff2',
  ]) {
    const response = await app.fetch(request(path));
    expect(response.status).toBe(404);
    securityHeaders(response);
    expect(await response.text()).toContain('Page not found');
  }
});

test('database failures return 503 for pages and API, and keep static assets available', async () => {
  const ctx = context(async () => { throw new DatabaseUnavailable('Private database detail'); });
  const kinds: string[] = [];
  ctx.log.event = (kind) => { kinds.push(kind); };
  const app = createApp(ctx);
  const html = await app.fetch(request('/privacy'));
  const api = await app.fetch(request('/api/suites', 'POST'));
  expect(html.status).toBe(503);
  expect(api.status).toBe(503);
  securityHeaders(html);
  securityHeaders(api);
  const body = await html.text();
  expect(parseHTML(body).document.querySelector('main p')?.textContent).toBe(dbDown);
  expect(body).not.toContain('Private database detail');
  expect(await api.json()).toEqual({ error: 'db-down' });
  expect((await app.fetch(request('/static/tokens.css'))).status).toBe(200);
  expect(kinds).toEqual(['db-down', 'db-down']);
});

test('readiness retries and shares one migration and startup sequence across callers', async () => {
  const calls: string[] = [];
  let migrations = 0;
  const ctx = context(async () => {
    calls.push('migrate');
    if (++migrations === 1) throw new DatabaseUnavailable();
  });
  const app = createApp(ctx, [
    async (appContext) => {
      expect(appContext).toBe(ctx);
      calls.push('step 1');
    },
    async () => { calls.push('step 2'); },
  ]);

  expect((await app.fetch(request('/privacy'))).status).toBe(503);
  const [privacy, terms] = await Promise.all([
    app.fetch(request('/privacy')),
    app.fetch(request('/terms')),
    app.ready(),
  ]);
  expect(privacy.status).toBe(200);
  expect(terms.status).toBe(200);
  await app.ready();
  expect(calls).toEqual(['migrate', 'migrate', 'step 1', 'step 2']);
});

test('escapes HTML and trace text, and renders accessible form feedback', () => {
  const input = '<script>"&';
  const escaped = '&lt;script&gt;&quot;&amp;';
  expect(escapeHtml(input)).toBe(escaped);
  expect(traceText(input)).toBe(`<span data-trace>${escaped}</span>`);
  expect(traceText(input, 'pre')).toBe(`<pre data-trace>${escaped}</pre>`);

  expect(errorSummary({})).toBe('');
  expect(fieldMessage('label', {})).toBe('');
  const errors = { label: input };
  const { document } = parseHTML(errorSummary(errors) + fieldMessage('label', errors));
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('Check the fields marked below and try again.');
  expect(document.querySelector('#label-error')?.textContent).toBe('Error: ' + input);
  expect(document.querySelector('script')).toBeNull();
  expect(redirect('/terms').status).toBe(303);
  expect(redirect('/terms').headers.get('Location')).toBe('/terms');
});

function themeStorage(saved: Map<string, string>) {
  return {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => { saved.set(key, value); },
    removeItem: (key: string) => { saved.delete(key); },
  };
}

test('theme choice cycles through system, light and dark and persists across pages', async () => {
  const app = createApp(context());
  const js = await (await app.fetch(request('/static/app.js'))).text();
  const saved = new Map<string, string>();
  const localStorage = themeStorage(saved);
  const first = parseHTML(await (await app.fetch(request('/privacy'))).text());
  const toggle = first.document.querySelector('[data-theme-switch]')!;
  expect(toggle.hasAttribute('hidden')).toBe(true);
  runInNewContext(js, { document: first.document, localStorage });
  first.document.dispatchEvent(new first.window.Event('DOMContentLoaded'));
  expect(toggle.hasAttribute('hidden')).toBe(false);
  expect(first.document.documentElement.dataset.theme).toBe('system');
  toggle.dispatchEvent(new first.window.Event('click'));
  expect(first.document.documentElement.dataset.theme).toBe('light');
  toggle.dispatchEvent(new first.window.Event('click'));
  expect(toggle.textContent).toBe('Theme: Dark');
  expect(saved.get('runsplit-theme')).toBe('dark');

  const next = parseHTML(await (await app.fetch(request('/terms'))).text());
  runInNewContext(js, { document: next.document, localStorage });
  next.document.dispatchEvent(new next.window.Event('DOMContentLoaded'));
  const nextToggle = next.document.querySelector('[data-theme-switch]')!;
  expect(next.document.documentElement.dataset.theme).toBe('dark');
  expect(nextToggle.textContent).toBe('Theme: Dark');
  nextToggle.dispatchEvent(new next.window.Event('click'));
  expect(next.document.documentElement.dataset.theme).toBe('system');
  expect(saved.get('runsplit-theme')).toBe('system');
});

test('moves a saved theme to the RunSplit key and keeps it across pages', async () => {
  const app = createApp(context());
  const js = await (await app.fetch(request('/static/app.js'))).text();
  const saved = new Map([['tracegate-theme', 'dark']]);
  const localStorage = themeStorage(saved);

  const first = parseHTML(await (await app.fetch(request('/privacy'))).text());
  runInNewContext(js, { document: first.document, localStorage });
  expect(first.document.documentElement.dataset.theme).toBe('dark');
  expect(saved.get('runsplit-theme')).toBe('dark');
  expect(saved.has('tracegate-theme')).toBe(false);

  const next = parseHTML(await (await app.fetch(request('/terms'))).text());
  runInNewContext(js, { document: next.document, localStorage });
  expect(next.document.documentElement.dataset.theme).toBe('dark');
});
