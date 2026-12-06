// Installs the locked packages as plain copies, so every work copy owns its package files.
import { existsSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  emit, failure, issue, readInput, runCaptured, success, uniqueEvidencePath, writeEvidence,
  type CommandInput, type Result,
} from "../lib/result.mjs";

const acceptedBunVersions = ["1.4.2"];

function prepare(input: CommandInput): Result<unknown> {
  if (input.phase !== "prepare")
    return failure(issue("invalid_phase", "Prepare producer only accepts prepare.", "phase",
      "Use prepare for this command."));
  if (!acceptedBunVersions.includes(Bun.version))
    return failure(issue("bun_version_invalid", `Prepare requires Bun ${acceptedBunVersions.join(" or ")}.`, "bun",
      `Configure .ts as Bun ${acceptedBunVersions.join(" or ")}.`));
  const cache = process.env.BUN_INSTALL_CACHE_DIR;
  if (!cache || !isAbsolute(cache))
    return failure(issue("bun_cache_missing", "BUN_INSTALL_CACHE_DIR must be an absolute path.",
      "BUN_INSTALL_CACHE_DIR", "Set BUN_INSTALL_CACHE_DIR to the approved Bun cache directory."));
  if (!existsSync(join(input.workspace, "bun.lock")))
    return failure(issue("lockfile_missing", "Required lockfile bun.lock is missing.", "bun.lock",
      "Restore the committed lockfile."));
  const install = runCaptured([
    process.execPath, "--no-env-file", "install", "--frozen-lockfile", "--ignore-scripts", "--backend=copyfile",
  ], { cwd: input.workspace });
  const log = writeEvidence(uniqueEvidencePath(input.evidenceDirectory, "prepare", "bun-install.log"),
    `${install.stdout}${install.stderr}`);
  if (install.error || install.status !== 0)
    return failure(issue("install_failed", "Dependency installation failed.", "dependencies",
      "Inspect the preparation log evidence and repair dependencies."), [log]);
  if (statSync(join(input.workspace, "node_modules", "typescript", "package.json")).nlink > 1)
    return failure(issue("install_hardlinked",
      "Installed package files are hard links shared with other work copies.", "dependencies",
      "Install packages as copies (--backend=copyfile)."), [log]);
  return success({}, [log]);
}

const input = readInput();
let result: Result<unknown>;
try {
  result = input.ok ? prepare(input.data) : input;
} catch (error) {
  result = failure(issue("prepare_setup_error", error instanceof Error ? error.message : String(error),
    "dependencies", "Check the preparation inputs and installed package files."));
}
emit(result);
