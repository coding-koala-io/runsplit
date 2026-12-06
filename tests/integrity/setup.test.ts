// Smoke test for the repository foundation; needs no database.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  packageManager?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

test("package.json pins Bun 1.4.2 and exact package versions", () => {
  expect(packageJson.packageManager).toBe("bun@1.4.2");
  const versions = { ...packageJson.dependencies, ...packageJson.devDependencies };
  expect(Object.keys(versions).length).toBeGreaterThan(0);
  for (const [name, version] of Object.entries(versions))
    expect(`${name}@${version}`).toMatch(/@\d+\.\d+\.\d+$/);
});

test("fflate is the only runtime package", () => {
  expect(Object.keys(packageJson.dependencies ?? {})).toEqual(["fflate"]);
});

test("DESIGN.md, the product records and the actor contexts exist", () => {
  for (const file of ["DESIGN.md", "integrity/product/PRODUCT.md", "integrity/product/requirements.md",
    "integrity/product/actor-contexts.md"])
    expect(existsSync(join(root, file))).toBe(true);
});
