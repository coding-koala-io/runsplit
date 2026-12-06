import { expect, test } from 'bun:test';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, rmdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strFromU8, unzipSync } from 'fflate';
import { runGateCli } from '../../src/gate.ts';
import { createLogger } from '../../src/modules/log/index.ts';
import { createApp } from '../../src/server.ts';
import { freshStore, searchEveryColumn } from '../helpers/test-db.ts';
import { webContext } from '../helpers/test-web.ts';
import { fixtureText } from '../helpers/trace-fixtures.ts';
import { page, proofDate, request } from './helpers.ts';

const markerFixtures = [
  ['marker-claude.jsonl', 'fern', '0101'],
  ['marker-mcp.json', 'willow', '0104'],
  ['marker-otel.json', 'alder', '0103'],
  ['marker-steps.json', 'rowan', '0105'],
  ['marker-tracegate.jsonl', 'hazel', '0102'],
] as const;
const fixturesFolder = new URL('../fixtures/', import.meta.url);
const hiddenLabels = ['[secret hidden]', '[email hidden]', '[phone hidden]'];

function disappeared(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

const readDirectory = (path: string) => readdirSync(path, { withFileTypes: true });

function* tempSnapshot(
  root: string, allowUnreadable: (path: string) => boolean, list = readDirectory,
): Generator<[string, bigint]> {
  const directories = [root];
  while (directories.length) {
    const directory = directories.pop()!;
    let entries;
    try {
      entries = list(directory);
    } catch (error) {
      if (directory === root) throw error;
      if (disappeared(error)) continue;
      const code = (error as NodeJS.ErrnoException).code;
      if ((code === 'EACCES' || code === 'EPERM') && allowUnreadable(directory)) continue;
      throw error;
    }
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) directories.push(path);
      if (!entry.isFile()) continue;
      const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (stat?.isFile()) yield [path, stat.mtimeNs];
    }
  }
}

function tempBaseline(root: string, list = readDirectory) {
  const unreadable = new Set<string>();
  const files = new Map(tempSnapshot(root, (path) => {
    unreadable.add(path);
    return true;
  }, list));
  return { files, unreadable };
}

function* changedTempFiles(root: string, before: ReturnType<typeof tempBaseline>, list = readDirectory) {
  // The test runner shares its temp root with other jobs. Only allow permission errors seen before ingestion.
  for (const [path, mtime] of tempSnapshot(root, (directory) => before.unreadable.has(directory), list)) {
    if (before.files.get(path) === mtime) continue;
    try {
      yield { path, bytes: readFileSync(path) };
    } catch (error) {
      // Other processes can remove their temporary files between listing and reading.
      if (!disappeared(error)) throw error;
    }
  }
}

test('finds new and modified nested files beside a protected temp directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'tracegate-snapshot-'));
  const directory = join(root, 'existing');
  const nested = join(directory, 'nested');
  const protectedDirectory = join(root, 'protected');
  const modified = join(nested, 'modified.txt');
  const added = join(nested, 'added.txt');
  const unchanged = join(nested, 'unchanged.txt');
  mkdirSync(directory);
  mkdirSync(nested);
  mkdirSync(protectedDirectory);
  try {
    const denied = Object.assign(new Error('Cannot list protected directory'), { code: 'EPERM' });
    const list = (path: string) => {
      if (path === protectedDirectory) throw denied;
      return readDirectory(path);
    };
    writeFileSync(modified, 'before');
    writeFileSync(unchanged, 'unchanged');
    utimesSync(modified, proofDate, proofDate);
    const before = tempBaseline(root, list);
    expect(before.unreadable).toEqual(new Set([protectedDirectory]));
    expect(() => tempBaseline(protectedDirectory, list)).toThrow(denied);
    writeFileSync(modified, 'modified marker');
    writeFileSync(added, 'added marker');
    const changed = Object.fromEntries([...changedTempFiles(root, before, list)]
      .map(({ path, bytes }) => [path, bytes.toString()]));
    expect(changed).toEqual({ [modified]: 'modified marker', [added]: 'added marker' });
    expect(() => [...changedTempFiles(root, before, (path) => {
      if (path === nested) throw denied;
      return list(path);
    })]).toThrow(denied);
  } finally {
    for (const file of [modified, added, unchanged]) rmSync(file, { force: true });
    for (const folder of [protectedDirectory, nested, directory, root]) rmdirSync(folder);
  }
});

test('P3 and P9.3 keep ingest markers out of storage, logs and temporary files with outbound network blocked and zero outbound attempts recorded', async () => {
  const source = fileURLToPath(new URL('../../src/', import.meta.url));
  const forbidden = /\bnode:(?:net|https?|dns|tls|child_process)\b|\bBun\s*\.\s*(?:spawn|connect\b)|\bfetch\s*\(|\b(?:sendBeacon|XMLHttpRequest|WebSocket|EventSource)\b|\bimport\s*\(\s*['"`]https?:\/\//i;
  for await (const file of new Bun.Glob('**/*').scan({ cwd: source, dot: true })) {
    if (file.endsWith('.woff2')) continue;
    expect(await Bun.file(join(source, file)).text(), file).not.toMatch(forbidden);
  }

  expect(readdirSync(fixturesFolder).filter((file) => file.startsWith('marker-')).sort())
    .toEqual(markerFixtures.map(([file]) => file).sort());
  const markers = markerFixtures.flatMap(([file, plant, phone]) => {
    const values = [`invented-${plant}-key`, `${plant}@example.invalid`, `+1 202 555 ${phone}`];
    for (const value of values) expect(fixtureText(file)).toContain(value);
    return values;
  });

  const store = await freshStore({ reusePreparedSchema: true });
  const lines: string[] = [];
  const ctx = { ...webContext(store, () => proofDate), log: createLogger((line) => lines.push(line)) };
  const name = `storage-proof-${crypto.randomUUID()}`;
  const originalFetch = globalThis.fetch;
  let outbound = 0;
  let slug: string | undefined;
  try {
    const blockFetch = () => {
      outbound += 1;
      throw new Error('Outbound fetch is disabled in the storage proof.');
    };
    globalThis.fetch = Object.assign(blockFetch, { preconnect: blockFetch });
    const tempRoot = tmpdir();
    const before = tempBaseline(tempRoot);
    const app = createApp(ctx);
    const created = await request(app, '/api/suites', 201, JSON.stringify({ name }));
    ({ slug } = await created.json() as { slug: string });
    const suitePath = `/suites/${slug}`;
    let goldenPath = '';
    let candidatePath = '';
    for (const [file] of markerFixtures) {
      const form = new FormData();
      form.set('trace_file', new File([fixtureText(file)], file));
      const web = await request(app, `${suitePath}/runs`, 303, form);
      const webPath = web.headers.get('location');
      if (!webPath) throw new Error('Expected the saved web run location.');
      goldenPath ||= webPath;

      const api = await request(app, `/api${suitePath}/runs`, 201, fixtureText(file));
      const saved = await api.json() as { url: string; hidden: unknown };
      expect(saved.hidden, file).toEqual({ secrets: 1, emails: 1, phones: 1 });
      candidatePath = new URL(saved.url).pathname;
      for (const runPath of [webPath, candidatePath]) {
        const { document } = await page(app, runPath);
        const trace = [...document.querySelectorAll('.run-arguments [data-trace]')].map((node) => node.textContent).join(' ');
        for (const label of hiddenLabels) expect(trace, `${file} ${runPath}`).toContain(label);
      }
    }

    expect(await runGateCli([slug!, 'marker-tracegate.jsonl'], {
      store, log: ctx.log, out: () => {}, readFile: async (file) => fixtureText(file),
    })).toBe(0);

    const clean = await request(app, `/api${suitePath}/runs`, 201, fixtureText('secret-false.jsonl'));
    const saved = await clean.json() as { url: string; hidden: unknown };
    expect(saved.hidden).toEqual({ secrets: 0, emails: 0, phones: 0 });
    const cleanPage = await page(app, new URL(saved.url).pathname);
    for (const label of hiddenLabels) expect(cleanPage.document.body.textContent).not.toContain(label);

    await request(app, `${goldenPath}/promote`, 303, '');
    const bundle = await request(app, `${candidatePath}/bundle.zip`, 200);
    expect(bundle.headers.get('content-type')).toBe('application/zip');
    const files = unzipSync(new Uint8Array(await bundle.arrayBuffer()));
    expect(Object.keys(files)).toContain('golden.trace.jsonl');
    const bundleText = Object.values(files).map((file) => strFromU8(file)).join('\n');

    const temp = [...changedTempFiles(tempRoot, before)];
    for (const value of markers) {
      expect(await searchEveryColumn(store, value), value).toEqual([]);
      expect(lines.some((line) => line.includes(value)), value).toBe(false);
      expect(bundleText.includes(value), value).toBe(false);
      expect(temp.filter(({ bytes }) => bytes.includes(value)).map(({ path }) => path), value).toEqual([]);
    }
  } finally {
    globalThis.fetch = originalFetch;
    try {
      const suite = slug && await store.findSuiteBySlug(slug);
      if (suite) {
        await store.deleteSuite(suite.id);
        await store.queryText('DELETE FROM usage WHERE suite_number = $1', [suite.id]);
      }
    } finally {
      await store.close();
    }
  }
  expect(outbound).toBe(0);
}, 360_000);
