import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { runGateCli } from '../../src/gate.ts';
import { checkTraceScript } from '../../src/modules/bundle/index.ts';
import { diffReport, resultLines } from '../../src/modules/core/report.ts';
import { loadRunView } from '../../src/modules/runs/index.ts';
import { DatabaseUnavailable } from '../../src/modules/store/index.ts';
import { trademarkNames } from '../../src/modules/web/html.ts';
import { createApp } from '../../src/server.ts';
import { webContext } from '../helpers/test-web.ts';
import { fixtureText } from '../helpers/trace-fixtures.ts';
import { demoApp, demoPaths, page, proofDate, request, withIsolatedStore } from './helpers.ts';

// Exact legal and price exceptions from P8 and P10.1. Keep these independent of the message list.
const allowlist = [
  "Upload only traces you're allowed to share. Remove client code, personal details and real keys first if you can. RunSplit keeps what you upload until you delete it.", // T3
  'RunSplit hides keys, passwords, emails and phone numbers it recognises. It can miss some. Check a trace before you upload it.', // T8
  '// check-trace.mjs, made by RunSplit (Coding Koalas Pty Ltd).', // T15
  '// MIT License. Copyright (c) 2026 Coding Koalas Pty Ltd.',
  '// Provided as is, without warranty of any kind. See the full licence at the end of this file.',
  "Exit 0 means this run matched the golden run's steps and passed this suite's side-effect rules. It doesn't mean the agent's work is correct or safe. RunSplit checks recorded traces after a run; it doesn't stop an agent while it runs.", // T17
  "RunSplit compares recorded agent traces with fixed rules. It doesn't run your agent, can't see what the trace doesn't record, and can miss problems. A PASS covers this suite's golden run and rules only.", // T20
  'Free: runs on your machine, no account.',
  'Pro Cloud CI Sync: A$49 a month, including GST. Waitlist only: no payment is taken now.',
  "Pro Cloud CI Sync (planned): keeps your team's golden runs and rules in one shared place, so CI in every repository checks against the same baseline, with run history across repositories.",
];

const neverUse = /(?<![\p{L}\p{N}_])(?:secure|safe|safety|guaranteed|guarantees|certified|verified|approved|trusted|prevents|stops|blocks|protects|catches every regression|complete|100%|all|assurance|only|best|better than)(?![\p{L}\p{N}_])/iu;
const marketClaim = /\b(?:the first tool|first to|world['’]s first|the first product|first of its kind)\b/i;
const complianceStandard = /\b(?:SOC[ -]?[12]|ISO(?:\/IEC)?[ -]?\d+|PCI[ -]?DSS|HIPAA|GDPR|WCAG|FedRAMP)\b/i;
const pictograph = /[\p{Extended_Pictographic}\u2600-\u26FF\u2700-\u27BF]/u;
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

function scanCopy(surface: string, source: string) {
  expect(source.match(/tracegate/i)?.[0], surface).toBeUndefined();
  const copy = allowlist.reduce((text, exact) => text.replaceAll(exact, ' '), squash(source));
  for (const forbidden of [neverUse, marketClaim, complianceStandard, pictograph]) {
    expect(copy.match(forbidden)?.[0], surface).toBeUndefined();
  }
  const withoutHidden = copy.replace(/\[(?:secret|email|phone) hidden\]/gi, '');
  expect(withoutHidden.match(/[\[\]]/)?.[0], surface).toBeUndefined();
}

function scanPage(surface: string, { document }: Awaited<ReturnType<typeof page>>) {
  for (const element of document.querySelectorAll('[data-trace], script, style, template')) {
    element.replaceWith(document.createTextNode(' '));
  }
  const trademarkLine = ' and other names are trademarks of their owners. RunSplit is not affiliated with or endorsed by them.';
  const footerLines = [...document.querySelectorAll('footer p')].filter((item) => item.textContent.includes('are trademarks'));
  const legalCopy = footerLines.map((item) => squash(item.textContent));
  for (const item of footerLines) item.remove();
  for (const block of document.body.querySelectorAll('details, div, fieldset, footer, form, h1, h2, h3, header, li, main, nav, p, section, summary')) {
    block.before(document.createTextNode(' '));
    block.after(document.createTextNode(' '));
  }
  const attributes = [...document.querySelectorAll('[alt], [aria-label], [placeholder], [title]')]
    .flatMap((element) => ['alt', 'aria-label', 'placeholder', 'title'].map((name) => element.getAttribute(name) ?? ''));
  const copy = [document.title, document.querySelector('meta[name="description"]')?.getAttribute('content'),
    document.body.textContent, ...attributes].join(' ');
  const names = trademarkNames(copy);
  const joined = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  expect(legalCopy, surface).toEqual(joined ? [joined + trademarkLine] : []);
  scanCopy(surface, [copy, ...legalCopy].join(' '));
}

function runScript(files: Record<string, Uint8Array>, fixture: string) {
  const directory = mkdtempSync(join(tmpdir(), 'tracegate-copy-'));
  const inputs = ['check-trace.mjs', 'golden.trace.jsonl', 'policy.json'];
  const candidate = 'candidate.jsonl';
  try {
    for (const file of inputs) writeFileSync(join(directory, file), files[file]);
    writeFileSync(join(directory, candidate), fixtureText(fixture));
    const output = spawnSync(process.execPath, ['--no-env-file', ...inputs, candidate], {
      cwd: directory, encoding: 'utf8', timeout: 5_000,
    });
    if (output.error) throw output.error;
    expect(output.status).toBe(1);
    expect(output.stderr).toBe('');
    return output.stdout.trimEnd();
  } finally {
    for (const file of [...inputs, candidate]) rmSync(join(directory, file), { force: true });
    rmdirSync(directory);
  }
}

test('P8 and P10 scan product-written page, report, script and CLI text', () => withIsolatedStore(async (store) => {
  const app = demoApp(store);
  await app.ready();
  const demo = await demoPaths(store);
  const slug = 'copy-proof';
  const suitePath = `/suites/${slug}`;
  await request(app, '/api/suites', 201, JSON.stringify({ name: slug }));
  const response = await request(app, `/api${suitePath}/runs`, 201, fixtureText('pair-path.golden.jsonl'));
  const saved = await response.json() as { url: string; verdict: string };
  expect(saved.verdict).toBe('NO_GOLDEN');
  const noGolden = new URL(saved.url).pathname;

  for (const [path, status] of [
    ['/', 200], [demo.suitePath, 200], [demo.runPath, 200], [noGolden, 200],
    ['/privacy', 200], ['/terms', 200], [`${demo.suitePath}/delete`, 200], ['/copy-proof-missing', 404],
  ] as const) scanPage(path, await page(app, path, status));

  const dbDown = createApp(webContext({ ...store, findDemoSuite: async () => { throw new DatabaseUnavailable(); } }, () => proofDate));
  scanPage('database unavailable', await page(dbDown, '/', 503));

  await request(app, `${noGolden}/promote`, 303, '');
  const candidateFile = 'pair-path.candidate.jsonl';
  const lines: string[] = [];
  expect(await runGateCli([slug, candidateFile, '--label', 'Candidate'], {
    store, log: webContext(store, () => proofDate).log,
    out: (line) => lines.push(line), readFile: async (file) => fixtureText(file),
  })).toBe(1);
  scanCopy('gate CLI', lines.join('\n'));

  const suite = await store.findSuiteBySlug(slug);
  if (!suite) throw new Error('Expected the copy-proof suite.');
  const candidate = (await store.listRuns(suite.id)).find(({ label }) => label === 'Candidate');
  if (!candidate) throw new Error('Expected the run saved by the gate CLI.');
  const view = await loadRunView(store, slug, candidate.id);
  if (!view?.golden) throw new Error('Expected a comparison with the promoted reference.');
  expect(lines).toEqual(resultLines(view.evaluation));

  const bundle = await request(app, `${suitePath}/runs/${candidate.id}/bundle.zip`, 200);
  const files = unzipSync(new Uint8Array(await bundle.arrayBuffer()));
  const report = strFromU8(files['DIFF-REPORT.md']);
  expect(report).toBe(diffReport({ suiteName: suite.name, golden: view.golden.run, candidate, evaluation: view.evaluation }));
  scanCopy('DIFF-REPORT.md', report);
  expect(strFromU8(files['check-trace.mjs'])).toBe(await checkTraceScript());
  const scriptOutput = runScript(files, candidateFile);
  expect(scriptOutput.split(/\r?\n/).slice(0, -1)).toEqual(lines);
  scanCopy('check-trace.mjs output', scriptOutput);
}));
