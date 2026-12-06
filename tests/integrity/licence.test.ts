import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");

const mitGrant = `Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:`;

test("LICENSE contains the FSL-1.1-MIT terms and MIT grant", () => {
  const path = join(root, "LICENSE");
  expect(existsSync(path)).toBe(true);
  const licence = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  expect(licence.split("\n")[0]).toBe("# Functional Source License, Version 1.1, MIT Future License");
  expect(licence).toContain("FSL-1.1-MIT");
  expect(licence).toContain("Copyright 2026 Coding Koalas Pty Ltd");
  expect(licence).toContain(mitGrant);
  expect(licence).not.toContain("${");
});

test("README identifies RunSplit as source available and states the MIT licences", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  expect(readme.split(/\r?\n/)).toContain(
    "Licence: RunSplit is source available under the Functional Source License, Version 1.1, with MIT as the future licence (FSL-1.1-MIT); see LICENSE. check-trace.mjs is under the MIT licence. fflate's MIT licence text is in THIRD-PARTY-NOTICES.md.",
  );
  expect(readme).not.toMatch(/open source/i);
});

test("third-party notices include the verbatim fflate licence", () => {
  const intro = Buffer.from(
    "# Third-party notices\n\nRunSplit ships with fflate 0.8.3 (MIT License). Its licence text follows.\n\n",
  );
  const fflateLicence = readFileSync(join(root, "node_modules", "fflate", "LICENSE"));
  const notice = readFileSync(join(root, "THIRD-PARTY-NOTICES.md"));
  expect(notice).toEqual(Buffer.concat([intro, fflateLicence]));
});
