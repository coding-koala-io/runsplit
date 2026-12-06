// integrity-os result helper, contract version 2
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { resolve, isAbsolute, relative, sep } from "node:path";
import { spawnSync } from "node:child_process";

export const CONTRACT_VERSION = 2;

export function issue(
  code,
  message,
  field = null,
  nextAction = "Correct the command input.",
  cause = null,
) {
  return { code, message, field, nextAction, cause: boundCause(cause) };
}

export function success(data, evidence = []) {
  return { ok: true, data, evidence };
}

export function failure(error, evidence = [], data) {
  return data === undefined
    ? { ok: false, error, evidence }
    : { ok: false, error, evidence, data };
}

export function parseInput(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return failure(
      issue(
        "invalid_input",
        "Command input must be an object.",
        "stdin",
        "Provide the repository command input JSON.",
      ),
    );
  const input = value;
  const allowed = new Set([
    "workspace",
    "phase",
    "evidenceDirectory",
    "candidateSha",
    "baseSha",
    "runtimes",
    "failureCap",
  ]);
  if (Object.keys(input).some((key) => !allowed.has(key)))
    return failure(
      issue(
        "invalid_input",
        "Command input contains unsupported properties.",
        "stdin",
        "Provide only supported repository command input properties.",
      ),
    );
  if (typeof input.workspace !== "string" || !isAbsolute(input.workspace))
    return failure(
      issue(
        "invalid_workspace",
        "workspace must be an absolute path.",
        "workspace",
        "Provide an absolute existing workspace path.",
      ),
    );
  let workspace;
  try {
    workspace = realpathSync.native(resolve(input.workspace));
    if (!statSync(workspace).isDirectory()) throw new Error();
  } catch {
    return failure(
      issue(
        "invalid_workspace",
        "workspace must be an existing directory.",
        "workspace",
        "Provide an existing workspace path.",
      ),
    );
  }
  if (!isPhase(input.phase))
    return failure(
      issue(
        "invalid_phase",
        "phase must be prepare, regenerate, check, quick, or full.",
        "phase",
        "Provide a supported phase.",
      ),
    );
  if (
    typeof input.evidenceDirectory !== "string" ||
    !isAbsolute(input.evidenceDirectory)
  )
    return failure(
      issue(
        "invalid_evidence_directory",
        "evidenceDirectory must be an absolute path.",
        "evidenceDirectory",
        "Provide an existing absolute directory outside workspace.",
      ),
    );
  let evidenceDirectory;
  try {
    evidenceDirectory = realpathSync.native(resolve(input.evidenceDirectory));
    if (!statSync(evidenceDirectory).isDirectory() || !outside(workspace, evidenceDirectory))
      throw new Error();
  } catch {
    return failure(
      issue(
        "invalid_evidence_directory",
        "evidenceDirectory must be an existing directory outside workspace.",
        "evidenceDirectory",
        "Provide a safe existing evidence directory outside workspace.",
      ),
    );
  }
  for (const name of ["candidateSha", "baseSha"])
    if (
      input[name] !== undefined &&
      (typeof input[name] !== "string" || !/^[0-9a-f]{40}$/.test(input[name]))
    )
      return failure(
        issue(
          "invalid_input",
          `${name} must be a 40-character lowercase hexadecimal string when supplied.`,
          name,
          "Correct the command input JSON.",
        ),
      );
  if (
    input.runtimes !== undefined &&
    (!plainObject(input.runtimes) ||
      Object.entries(input.runtimes).some(
        ([name, path]) =>
          !name.startsWith(".") || typeof path !== "string" || path.length === 0 || !isAbsolute(path),
      ))
  )
    return failure(
      issue(
        "invalid_input",
        "runtimes must be an object of runtime names and absolute executable paths.",
        "runtimes",
        "Correct the command input JSON.",
      ),
    );
  if (
    input.failureCap !== undefined &&
    (!Number.isInteger(input.failureCap) || input.failureCap < 1 || input.failureCap > 20)
  )
    return failure(
      issue(
        "invalid_input",
        "failureCap must be an integer from 1 to 20 when supplied.",
        "failureCap",
        "Correct the command input JSON.",
      ),
    );
  return success({
    workspace,
    phase: input.phase,
    evidenceDirectory,
    ...(input.candidateSha === undefined ? {} : { candidateSha: input.candidateSha }),
    ...(input.baseSha === undefined ? {} : { baseSha: input.baseSha }),
    ...(input.runtimes === undefined ? {} : { runtimes: input.runtimes }),
    ...(input.failureCap === undefined ? {} : { failureCap: input.failureCap }),
  });
}

export function readInput() {
  let text;
  try {
    text = readFileSync(0, "utf8");
  } catch {
    return failure(
      issue(
        "invalid_input",
        "Standard input could not be read.",
        "stdin",
        "Provide readable command input on standard input.",
      ),
    );
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return failure(
      issue(
        "invalid_input",
        "Command input must be one JSON object.",
        "stdin",
        "Provide the repository command input JSON.",
      ),
    );
  }
  return parseInput(value);
}

export function uniqueEvidencePath(directory, phase, name) {
  return resolve(directory, `${phase}-${randomUUID()}-${name}`);
}

export function evidence(path) {
  const bytes = readFileSync(path);
  return {
    path,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.byteLength,
  };
}

export function writeEvidence(path, value) {
  writeFileSync(path, value);
  return evidence(path);
}

export function boundFailures(failures, cap = 20) {
  const shown = clampCap(cap);
  return failures.length <= shown
    ? { failures }
    : { failures: failures.slice(0, shown), truncated: { shown, total: failures.length } };
}

export function runCaptured(argv, options = {}) {
  try {
    if (typeof argv?.[0] !== "string")
      throw new TypeError("argv[0] must be a string.");
    const completed = spawnSync(argv[0], argv.slice(1), {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      cwd: options.cwd,
      env: options.env,
      input: options.input,
      timeout: options.timeout,
      shell: false,
    });
    return {
      status: completed.status,
      signal: completed.signal,
      stdout: completed.stdout ?? "",
      stderr: completed.stderr ?? "",
      error: completed.error?.message ?? null,
    };
  } catch (error) {
    return {
      status: null,
      signal: null,
      stdout: "",
      stderr: "",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function emit(result) {
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (!result.ok) process.exitCode = 1;
}

function boundCause(cause) {
  if (!cause) return null;
  const copy = ({ code, message, field, nextAction, cause: next }, depth) => ({
    code,
    message,
    field,
    nextAction,
    cause: depth === 3 ? null : next ? copy(next, depth + 1) : null,
  });
  return copy(cause, 1);
}

function isPhase(value) {
  return value === "prepare" || value === "regenerate" || value === "check" ||
    value === "quick" || value === "full";
}

function outside(parent, child) {
  const value = relative(parent, child);
  return value === ".." || value.startsWith(`..${sep}`) || isAbsolute(value);
}

function plainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function clampCap(cap) {
  if (Number.isNaN(cap)) return 20;
  return Math.min(20, Math.max(1, Math.trunc(cap)));
}
