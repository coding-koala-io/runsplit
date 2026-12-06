import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
const readme = readFileSync(join(root, "README.md"), "utf8");

test("README Install section covers local setup and package placeholders", () => {
  const lines = readme.split(/\r?\n/);
  const heading = lines.indexOf("## Install");
  expect(heading).toBeGreaterThanOrEqual(0);

  const end = lines.findIndex((line, index) =>
    index > heading && (line.startsWith("## ") || line.startsWith("Licence:")),
  );
  const section = lines.slice(heading + 1, end === -1 ? lines.length : end).join("\n");
  for (const text of [
    "Bun 1.4.2",
    "PostgreSQL",
    "DATABASE_URL",
    "bun install",
    "bun run start",
    "http://127.0.0.1:5250/",
    "demo suite",
    "RunSplit runs from this repository; the npm and PyPI packages named runsplit are name placeholders and do not install the app.",
  ]) {
    expect(section).toContain(text);
  }
});

test("README omits placeholder install commands and database URLs", () => {
  expect(readme).not.toMatch(/npm install runsplit/i);
  expect(readme).not.toMatch(/pip install runsplit/i);
  expect(readme).not.toMatch(/postgres(ql)?:\/\//i);
});

test("Runtime, start command and default port match the README", () => {
  const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const config = readFileSync(join(root, "src/modules/config/index.ts"), "utf8");

  expect(packageJson.scripts.start).toBe("bun src/main.ts");
  expect(packageJson.packageManager).toBe("bun@1.4.2");
  expect(config).toContain("'5250'");
});
