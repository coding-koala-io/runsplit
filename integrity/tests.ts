// Runs the repository's Bun tests (tests/**/*.test.ts) and reports counts and named failures
// from Bun's JUnit report, read with linkedom's XML parser.
// Heavier test files are listed in FULL_ONLY_TEST_FILES (rule QUICK-1).
// Database test files are listed in DATABASE_TEST_FILES (rule TEST-DB-1). They read only
// TRACEGATE_TEST_DATABASE_URL, and this file refuses that address unless its database name ends in _test.
// When the address is not set, quick tests count each database test file as skipped and full tests fail.
import { readFileSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { DOMParser } from "linkedom";
import {
  boundFailures, emit, evidence, failure, issue, readInput, runCaptured, success, uniqueEvidencePath, writeEvidence,
  type CommandInput, type FailureDetail, type Result,
} from "./lib/result.mjs";

const acceptedBunVersions = ["1.4.2"];
export const TEST_DATABASE_VARIABLE = "TRACEGATE_TEST_DATABASE_URL";

// Test files that exceed the QUICK-1 cost limit; they run only in the full tests.
export const FULL_ONLY_TEST_FILES: readonly string[] = [
  "tests/bundle/bundle-large-golden.test.ts",
  "tests/core/parse-large.test.ts",
  "tests/proof/storage.test.ts",
];
// Test files that need the test database.
export const DATABASE_TEST_FILES: readonly string[] = [
  "tests/demo/demo.test.ts",
  "tests/proof/a11y.test.ts",
  "tests/proof/copy-scan.test.ts",
  "tests/proof/demo-page.test.ts",
  "tests/proof/outbound.test.ts",
  "tests/proof/storage.test.ts",
  "tests/runs/gate-cli.test.ts",
  "tests/runs/service.test.ts",
  "tests/stats/stats-db.test.ts",
  "tests/store/store.test.ts",
  "tests/waitlist/waitlist.test.ts",
  "tests/web/api.test.ts",
  "tests/web/front-page.test.ts",
  "tests/web/run-page.test.ts",
  "tests/web/suite-page.test.ts",
  "tests/web/three-ways.test.ts",
];

type Counts = { pass: number; fail: number; error: number; skip: number };
type TestData = {
  counts: Counts;
  failures?: readonly FailureDetail[];
  truncated?: Readonly<{ shown: number; total: number }>;
};
type XmlElement = {
  tagName: string;
  children: ArrayLike<XmlElement>;
  textContent: string | null;
  getAttribute(name: string): string | null;
};

const escapePattern = (title: string): string => title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const decode = (value: string | null): string => (value ?? "").replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
  (_, entity: string) => entity === "amp" ? "&" : entity === "lt" ? "<" : entity === "gt" ? ">"
    : entity === "quot" ? "\"" : entity === "apos" ? "'"
    : String.fromCodePoint(entity[1] === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10)));
const attribute = (element: XmlElement, name: string): string => decode(element.getAttribute(name));
const childElements = (element: XmlElement, tag: string): XmlElement[] =>
  Array.from(element.children).filter((child) => child.tagName === tag);

// Returns the database name in a PostgreSQL address, or null when the address cannot be read.
export function databaseName(address: string): string | null {
  try {
    const name = decodeURIComponent(new URL(address).pathname.replace(/^\//, ""));
    return name && !name.includes("/") ? name : null;
  } catch {
    return null;
  }
}

function repositoryFile(source: string, workspace: string): string {
  if (!source.trim()) return "";
  const path = (isAbsolute(source) ? relative(workspace, source) : source).replaceAll("\\", "/").replace(/^\.\//, "");
  return path && path !== ".." && !path.startsWith("../") ? path : "";
}

function failureReason(item: XmlElement): string {
  for (const detail of [...childElements(item, "failure"), ...childElements(item, "error")]) {
    const reason = (detail.textContent ?? "").trim() || attribute(detail, "message").trim();
    if (reason) return reason.slice(0, 2000).trim();
  }
  return "Test failed without failure detail.";
}

export function parseJunit(xml: string, workspace: string): { counts: Counts; failures: FailureDetail[] } {
  const document = new DOMParser().parseFromString(xml, "text/xml") as unknown as { documentElement: XmlElement | null };
  if (!document.documentElement) throw new Error("JUnit report has no root element.");
  const counts: Counts = { pass: 0, fail: 0, error: 0, skip: 0 };
  const failures: FailureDetail[] = [];
  let caseIndex = 0;
  const visit = (node: XmlElement, suiteFile = "", scopes: string[] = [], inFileSuite = false): void => {
    for (const item of childElements(node, "testcase")) {
      caseIndex += 1;
      const file = repositoryFile(attribute(item, "file") || suiteFile, workspace);
      const name = attribute(item, "name");
      const title = [...scopes, name.trim() ? name : `[unnamed test #${caseIndex}]`].join(" ");
      if (childElements(item, "failure").length) counts.fail += 1;
      else if (childElements(item, "error").length) counts.error += 1;
      else if (childElements(item, "skipped").length) { counts.skip += 1; continue; }
      else { counts.pass += 1; continue; }
      const lineText = item.getAttribute("line");
      const line = Number(lineText);
      failures.push({
        id: `${file || "junit"}::${title}${file ? "" : `#${caseIndex}`}`,
        title,
        ...(file ? { file } : {}),
        ...(lineText !== null && Number.isInteger(line) && line >= 0 ? { line } : {}),
        reason: failureReason(item),
        ...(file && name.trim()
          ? { rerun: JSON.stringify(["bun", "test", `./${file}`, "--test-name-pattern", `^${escapePattern(title)}$`]) }
          : {}),
      });
    }
    for (const suite of childElements(node, "testsuite")) {
      const name = attribute(suite, "name");
      const declared = attribute(suite, "file");
      const fileSuite = !inFileSuite && Boolean(declared || /\.test\.[cm]?[jt]sx?$/.test(name));
      const file = fileSuite ? repositoryFile(declared || name, workspace) : suiteFile;
      visit(suite, file, !fileSuite && name.trim() ? [...scopes, name] : scopes, inFileSuite || fileSuite);
    }
    for (const suites of childElements(node, "testsuites")) visit(suites, suiteFile, scopes, inFileSuite);
  };
  const root = document.documentElement;
  if (root.tagName === "testsuites") visit(root);
  else visit({ tagName: "", children: [root], textContent: null, getAttribute: () => null });
  return { counts, failures };
}

function runTests(input: CommandInput): Result<TestData> {
  if (input.phase !== "quick" && input.phase !== "full")
    return failure(issue("invalid_phase", "Test producer only accepts quick or full.", "phase",
      "Use quick or full for this command."));
  const address = process.env[TEST_DATABASE_VARIABLE]?.trim() ?? "";
  if (address) {
    const name = databaseName(address);
    if (!name || !name.endsWith("_test"))
      return failure(issue("test-database-refused",
        `${TEST_DATABASE_VARIABLE} must name a database whose name ends in _test; tests never touch other data.`,
        TEST_DATABASE_VARIABLE, `Point ${TEST_DATABASE_VARIABLE} at the tracegate_test database.`), [],
        { counts: { pass: 0, fail: 0, error: 1, skip: 0 } });
  }
  const all = [...new Bun.Glob("tests/**/*.test.ts").scanSync({ cwd: input.workspace })]
    .map((file) => file.replaceAll("\\", "/")).sort()
    .filter((file) => input.phase === "full" || !FULL_ONLY_TEST_FILES.includes(file));
  const skippedDatabaseFiles = address ? [] : all.filter((file) => DATABASE_TEST_FILES.includes(file));
  if (skippedDatabaseFiles.length && input.phase === "full")
    return failure(issue("test-database-missing",
      `Full tests need ${TEST_DATABASE_VARIABLE} for ${skippedDatabaseFiles.length} database test file(s).`,
      TEST_DATABASE_VARIABLE, `Set ${TEST_DATABASE_VARIABLE} to the tracegate_test database address.`), [],
      { counts: { pass: 0, fail: 0, error: 1, skip: 0 } });
  const files = all.filter((file) => !skippedDatabaseFiles.includes(file));
  if (!files.length)
    return failure(issue("tests_missing", "No test files were found under tests/.", "tests",
      "Add at least one tests/**/*.test.ts file."), [], { counts: { pass: 0, fail: 0, error: 1, skip: 0 } });
  const report = uniqueEvidencePath(input.evidenceDirectory, input.phase, "junit.xml");
  // Tests read only the test database address; the app's own address never reaches them.
  const { DATABASE_URL: _appDatabase, ...env } = process.env;
  const suite = runCaptured([
    process.execPath, "--no-env-file", "test", "--timeout", "30000", "--reporter=junit",
    `--reporter-outfile=${report}`, ...files.map((file) => `./${file}`),
  ], { cwd: input.workspace, env });
  const log = writeEvidence(uniqueEvidencePath(input.evidenceDirectory, input.phase, "test.log"),
    `${suite.stdout}${suite.stderr}`);
  let parsed: { counts: Counts; failures: FailureDetail[] };
  let reportEvidence;
  try {
    reportEvidence = evidence(report);
    parsed = parseJunit(readFileSync(report, "utf8"), input.workspace);
  } catch {
    return failure(issue("test_report_missing",
      `Bun did not produce a readable JUnit report (exit ${suite.status ?? "none"}, signal ${suite.signal ?? "none"}).`,
      "evidence", "Inspect the test log evidence."), [log]);
  }
  const { failures } = parsed;
  const counts = { ...parsed.counts, skip: parsed.counts.skip + skippedDatabaseFiles.length };
  const output: TestData = failures.length ? { counts, ...boundFailures(failures, input.failureCap ?? 20) } : { counts };
  if (suite.status !== 0 || counts.pass === 0 || counts.fail > 0 || counts.error > 0)
    return failure(issue("repository-tests-failed",
      "Tests must exit successfully with at least one passing case and no failures or errors.", "counts",
      "Fix the named failing tests."), [reportEvidence, log], output);
  return success(output, [reportEvidence, log]);
}

if (import.meta.main) {
  let result: Result<unknown>;
  if (!acceptedBunVersions.includes(Bun.version))
    result = failure(issue("bun_version_invalid", `Tests require Bun ${acceptedBunVersions.join(" or ")}.`, "bun",
      `Launch tests with Bun ${acceptedBunVersions.join(" or ")}.`));
  else {
    const input = readInput();
    try {
      result = input.ok ? runTests(input.data) : input;
    } catch (error) {
      result = failure(issue("tests-setup-error", error instanceof Error ? error.message : String(error), "tests",
        "Check that the test files are readable."), [], { counts: { pass: 0, fail: 0, error: 1, skip: 0 } });
    }
  }
  emit(result);
}
