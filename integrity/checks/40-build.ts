// The app runs from TypeScript source under Bun, so its build is a full type check
// against the locked packages.
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  emit, failure, issue, readInput, runCaptured, success, uniqueEvidencePath, writeEvidence,
  type CommandInput, type Result,
} from "../lib/result.mjs";

function check(input: CommandInput): Result<unknown> {
  if (input.phase !== "check")
    return failure(issue("invalid_phase", "Build check only accepts check.", "phase", "Use check for this command."));
  const tsc = join(input.workspace, "node_modules", "typescript", "bin", "tsc");
  if (!existsSync(tsc))
    return failure(issue("typecheck_unavailable", "Installed TypeScript entrypoint is unavailable.", "typescript",
      "Run repository preparation first."));
  const logs: string[] = [];
  for (const config of ["tsconfig.json", "tsconfig.web.json"]) {
    const configPath = join(input.workspace, config);
    if (!existsSync(configPath)) continue;
    const child = runCaptured([process.execPath, "--no-env-file", tsc, "--noEmit", "-p", config],
      { cwd: input.workspace });
    logs.push(`=== ${config} ===\n${child.stdout}${child.stderr}`);
    if (child.error || child.status !== 0) {
      const log = writeEvidence(uniqueEvidencePath(input.evidenceDirectory, "check", "typecheck.log"), logs.join("\n"));
      return failure(issue("build_failed", `The type check failed (${config}).`, config,
        "Inspect the type-check log evidence and fix the named errors."), [log]);
    }
  }
  const log = writeEvidence(uniqueEvidencePath(input.evidenceDirectory, "check", "typecheck.log"), logs.join("\n"));
  return success({}, [log]);
}

const input = readInput();
let result: Result<unknown>;
try {
  result = input.ok ? check(input.data) : input;
} catch (error) {
  result = failure(issue("build_setup_error", error instanceof Error ? error.message : String(error), "tsconfig.json",
    "Check that tsconfig.json and the installed packages are readable."));
}
emit(result);
