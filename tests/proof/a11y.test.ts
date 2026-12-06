import { expect, test } from 'bun:test';
import axe, { type AxeResults } from 'axe-core';
import { parseHTML } from 'linkedom';
import { origin } from '../helpers/test-web.ts';
import { demoApp, demoPaths, page, request, withIsolatedStore } from './helpers.ts';

type Page = ReturnType<typeof parseHTML>;
const options = {
  iframes: false,
  preload: false,
  // Layout and stylesheet measurements need a browser.
  rules: {
    'color-contrast': { enabled: false },
    'color-contrast-enhanced': { enabled: false },
    'css-orientation-lock': { enabled: false },
    'link-in-text-block': { enabled: false },
    'p-as-heading': { enabled: false },
    'scrollable-region-focusable': { enabled: false },
    'target-size': { enabled: false },
  },
  // Keep the main and heading checks enabled without the modal viewport hit test.
  checks: {
    'page-has-main': { options: { passForModal: false } },
    'page-has-heading-one': { options: { passForModal: false } },
  },
};

async function audit({ document, window }: Page, theme: 'light' | 'dark', surface: string): Promise<AxeResults> {
  document.documentElement.setAttribute('data-theme', theme);
  const createElement = document.createElement.bind(document);
  // HTML DOMs lowercase tag names. Axe uses createElement('A') to distinguish HTML from XHTML.
  document.createElement = (name: string) => createElement(name.toLowerCase());
  // Axe's region check resolves fragment links by ID and then by name.
  Object.assign(document, {
    getElementsByName: (name: string) => [...document.querySelectorAll('[name]')]
      .filter((element) => element.getAttribute('name') === name),
  });

  // Provide the browser fields needed by axe without changing Bun's globals or simulating layout.
  const realm = new Proxy({
    document, Node: window.Node, NodeList: document.querySelectorAll('html').constructor,
    location: new URL(origin), screen: {}, matchMedia: () => ({ matches: false }),
    getComputedStyle: (element: { style?: { getPropertyValue(name: string): string } }) => ({
      getPropertyValue: (name: string) => element.style?.getPropertyValue(name) ?? '',
    }),
  }, {
    get: (target, key) => Reflect.has(target, key) ? Reflect.get(target, key) : Reflect.get(window, key),
  });
  const engine: typeof axe = new Function('window', `${axe.source};return window.axe;`)(realm);
  const results = await engine.run(options);
  const executionErrors = results.incomplete.flatMap(({ id, error }) => error ? [{ id, message: error.message }] : []);
  expect(executionErrors, `${surface} (${theme}) axe rule execution errors`).toEqual([]);
  return results;
}

const nativeControl = 'a[href], button, input, select, textarea, summary';
const controlRoles = /(?:^|\s)(?:button|checkbox|combobox|link|listbox|menuitem(?:checkbox|radio)?|option|radio|scrollbar|searchbox|slider|spinbutton|switch|tab|textbox|treeitem)(?:\s|$)/;

function keyboardStructure({ document }: Page) {
  const native = new Set(document.querySelectorAll(nativeControl));
  for (const element of document.querySelectorAll('[tabindex]')) {
    const order = Number(element.getAttribute('tabindex'));
    expect(order, element.outerHTML).toBeLessThanOrEqual(0);
    if (order === 0) expect(native.has(element), element.outerHTML).toBe(true);
  }
  const custom = document.querySelectorAll('[onclick], [onkeydown], [onkeyup], ' +
    '[contenteditable]:not([contenteditable="false"]), area[href], audio[controls], video[controls], iframe');
  const interactiveRoles = [...document.querySelectorAll('[role]')]
    .filter((element) => controlRoles.test(element.getAttribute('role') ?? ''));
  for (const element of new Set([...native, ...custom, ...interactiveRoles])) {
    expect(native.has(element), element.outerHTML).toBe(true);
    expect(Number(element.getAttribute('tabindex')), element.outerHTML).toBeGreaterThanOrEqual(0);
  }
  const labels = [...document.querySelectorAll('label')];
  for (const input of document.querySelectorAll('input')) {
    const label = input.closest('label') ?? labels.find((element) => input.id && element.getAttribute('for') === input.id);
    expect(label?.textContent.trim(), input.outerHTML).toBeTruthy();
  }
  const skip = document.querySelector('a.skip-link')?.getAttribute('href');
  expect(skip?.startsWith('#')).toBe(true);
  expect(document.getElementById(skip!.slice(1))).toBe(document.querySelector('main'));
}

test('axe in linkedom detects an unnamed native button and an unlabeled input', async () => {
  const fixture = parseHTML('<!doctype html><html lang="en"><head><title>Audit fixture</title></head>' +
    '<body><main><h1>Audit fixture</h1><button></button><input></main></body></html>');
  const result = await audit(fixture, 'light', 'label fixture');
  expect(result.violations.map(({ id }) => id)).toEqual(expect.arrayContaining(['button-name', 'label']));
});

// Real-browser axe and Tab/Enter interaction need a browser driver. RunSplit currently has
// axe-core and linkedom, while SkillGuard used playwright-core with Chrome.
test('P10.2 front, suite and run pages pass both themes and use native keyboard controls', () => withIsolatedStore(async (store) => {
  const app = demoApp(store);
  await app.ready();
  const { suitePath, runPath } = await demoPaths(store);
  const css = await (await request(app, '/static/app.css', 200)).text();
  expect(css).toMatch(/:focus-visible\s*\{[^}]*\S[^}]*\}/);

  const alteredFront = await page(app, '/');
  alteredFront.document.body.insertAdjacentHTML('beforeend', '<p id="outside-landmarks">Content outside landmarks</p>');
  const alteredResults = await audit(alteredFront, 'light', 'front page with content outside landmarks');
  expect(alteredResults.violations.find(({ id }) => id === 'region')?.nodes.map(({ target }) => target))
    .toContainEqual(['#outside-landmarks']);

  for (const path of ['/', suitePath, runPath]) {
    keyboardStructure(await page(app, path));
    for (const theme of ['light', 'dark'] as const) {
      const results = await audit(await page(app, path), theme, path);
      const findings = results.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) }));
      expect(findings, `${path} (${theme})`).toEqual([]);
    }
  }
}));
