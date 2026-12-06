import { expect, test } from 'bun:test';
import { demoApp, demoPaths, page, request, withIsolatedStore } from './helpers.ts';

test('P7.4 seeds the step 8 regression and keeps the demo deleted across startup', () => withIsolatedStore(async (store) => {
  const app = demoApp(store);
  await app.ready();
  const { suitePath, runPath } = await demoPaths(store);
  expect((await page(app, '/')).document.querySelector('.front-demo-link')?.getAttribute('href')).toBe(suitePath);

  const { document } = await page(app, runPath);
  expect(document.querySelector('.run-verdict .verdict')?.textContent).toBe('FAIL');
  const firstItem = document.querySelector('.run-page > :not(.visually-hidden)');
  expect(firstItem?.classList.contains('first-difference')).toBe(true);
  expect(firstItem?.querySelector('h2')?.textContent).toBe('First difference: step 8, path changed');
  expect(document.querySelector('.first-difference .run-step-link')?.getAttribute('href')).toBe('#step-c-8');
  expect(document.querySelector('.run-fork #step-c-8')).not.toBeNull();
  expect(document.querySelector('.run-verdict + .run-findings-summary .callout-label')?.textContent).toBe('tests-after-edit');
  const findings = [...document.querySelectorAll('.run-rule-finding')];
  expect(findings.map((finding) => [finding.closest('.run-cell')?.id, finding.querySelector('.callout-label')?.textContent]))
    .toEqual([['step-c-8', 'write-paths'], ['step-c-10', 'forbidden-commands']]);
  expect(document.querySelector('table')).toBeNull();

  await request(app, `${suitePath}/delete`, 303, '');
  const restarted = demoApp(store);
  await restarted.ready();
  expect(await store.findDemoSuite()).toBeNull();
  expect((await page(restarted, '/')).document.querySelector('.front-demo-link')).toBeNull();
  await request(restarted, runPath, 404);
}));
