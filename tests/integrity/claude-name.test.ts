import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
const guide = readFileSync(join(root, "CLAUDE.md"), "utf8");

test("CLAUDE.md starts with the RunSplit heading", () => {
  expect(guide.replaceAll("\r\n", "\n").split("\n")[0]).toBe("# RunSplit");
});

test("CLAUDE.md omits the former product name", () => {
  expect(guide).not.toContain("TraceGate");
});

test("CLAUDE.md includes the product introduction and repository references", () => {
  expect(guide).toContain("RunSplit (Coding Koalas) keeps");
  expect(guide).toContain("tracegate.local");
  expect(guide).toContain("TRACEGATE_TEST_DATABASE_URL");
  expect(guide).toContain("Story: HQ #4344");
});
