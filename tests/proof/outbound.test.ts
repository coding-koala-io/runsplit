import { expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import { DatabaseUnavailable, type Store } from '../../src/modules/store/index.ts';
import { createApp } from '../../src/server.ts';
import { origin, webContext } from '../helpers/test-web.ts';
import { demoApp, demoPaths, page, proofDate, request, withIsolatedStore } from './helpers.ts';

const contactEmail = 'hello@codingkoala.io';
const mailto = `mailto:${contactEmail}`;
const urlAttributes = ['href', 'src', 'action', 'formaction', 'srcset', 'poster', 'data'];
const styleUrl = /\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi;
const blockedRel = /(?:^|\s)(?:preconnect|dns-prefetch|prerender)(?=\s|$)/i;
const blockedSource = /https?:\/\/|@import\b|\burl\(\s*['"]?\s*\/\//i;

function sameSite(value: string): boolean {
  return value.startsWith('#') || value.startsWith('?') ||
    (value.startsWith('/') && !value.startsWith('//') && URL.parse(value, origin)?.origin === origin);
}

function attributeUrls(attribute: string, value: string): string[] {
  if (attribute !== 'srcset') return [value];
  // A URL can contain commas. A trailing comma or a comma after the descriptors ends a candidate.
  return [...value.matchAll(/([^\s,]\S*)(?:(?<=,)|[^,]*,?)/g)].map(([, url]) => url.replace(/,+$/, ''));
}

function checkPage(path: string, { document }: Awaited<ReturnType<typeof page>>) {
  for (const element of document.querySelectorAll('*')) {
    const tag = element.localName.toLowerCase();
    // Linkedom can retain the original casing of HTML attribute names.
    for (const { name, value } of element.attributes) {
      const attribute = name.toLowerCase();
      const label = `${path} <${tag}> ${name}`;
      if (attribute === 'style') {
        for (const [, doubleQuoted, singleQuoted, unquoted] of value.matchAll(styleUrl)) {
          const target = (doubleQuoted ?? singleQuoted ?? unquoted).trim();
          expect(sameSite(target), `${label} url()`).toBe(true);
        }
        continue;
      }
      if (tag === 'link' && attribute === 'rel') {
        expect(value, label).not.toMatch(blockedRel);
        continue;
      }
      if (!urlAttributes.includes(attribute)) continue;
      const urls = attributeUrls(attribute, value);
      expect(urls.length, label).toBeGreaterThan(0);
      for (const url of urls) {
        const target = url.trim();
        const contactLink = attribute === 'href' && tag === 'a' &&
          (target === mailto || (path === '/' && target.startsWith(`${mailto}?subject=`) &&
            !/[&#]/.test(target.slice(`${mailto}?subject=`.length))));
        expect(sameSite(target) || contactLink, label).toBe(true);
      }
    }
  }

  for (const element of document.querySelectorAll('[data-trace]')) element.remove();
  expect(document.toString().match(blockedSource)?.[0], `${path} HTML source`).toBeUndefined();
}

test.each([
  ['SRC', 'img', '<img SRC="//cdn.example.invalid/image.png">'],
  ['sTyLe', 'div', '<div sTyLe="background-image: url(//cdn.example.invalid/image.png)"></div>'],
  ['REL', 'link', '<link REL="preconnect" href="/">'],
])('P9.3 rejects a disallowed %s attribute regardless of case', (attribute, tag, html) => {
  const path = '/outbound-fixture';
  expect(() => checkPage(path, parseHTML(html))).toThrow(`${path} <${tag}> ${attribute}`);
});

test('P9.3 page sources allow same-site URLs and configured contact links only', () => withIsolatedStore(async (store) => {
  const app = demoApp(store, contactEmail);
  await app.ready();
  const { suitePath, runPath } = await demoPaths(store);

  for (const [path, status, body] of [
    ['/', 200], [suitePath, 200], [runPath, 200], ['/privacy', 200], ['/terms', 200],
    [`${suitePath}/delete`, 200], ['/outbound-proof-missing', 404],
    [`${suitePath}/rules`, 422, new URLSearchParams({ budget: 'on', maxSteps: 'abc' })],
  ] as const) {
    const response = await request(app, path, status, body);
    checkPage(path, parseHTML(await response.text()));
  }
}));

test('P9.3 checks GET / at 503 and the static assets at 200', async () => {
  const migrate: Store['migrate'] = async () => { throw new DatabaseUnavailable(); };
  const app = createApp(webContext({ migrate } as Store, () => proofDate));
  checkPage('/', await page(app, '/', 503));

  for (const path of ['/static/app.css', '/static/tokens.css', '/static/app.js']) {
    const source = await (await request(app, path, 200)).text();
    expect(source, path).not.toMatch(blockedSource);
    if (!path.endsWith('.css')) continue;
    for (const [, doubleQuoted, singleQuoted, unquoted] of source.matchAll(styleUrl)) {
      const target = (doubleQuoted ?? singleQuoted ?? unquoted).trim();
      const url = URL.parse(target, origin);
      expect(target.startsWith('/static/') && url?.origin === origin && url.pathname.startsWith('/static/'),
        `${path} url(${target})`).toBe(true);
    }
  }
});
