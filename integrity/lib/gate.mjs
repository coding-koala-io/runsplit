// integrity-os gate runner, contract version 2
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { emit, failure, issue, runCaptured, success } from "./result.mjs";

export const EXTENSION_PATTERN = /^\.[a-z0-9]+$/;
export const LAYOUT_ENTRY_PATTERN = /^[0-9]{2}-[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const MAX_CHECK_CONCURRENCY = 16;

const MAX_CAPTURE_BYTES = 256 * 1024 * 1024;
const PRISMA_CODEGEN_LOCK = "__prisma_codegen__";
const phasesInOrder = ["prepare", "regenerate", "check", "quick", "full"];
const usageCodes = new Set([
  "gate_usage",
  "gate_settings_invalid",
  "gate_layout_invalid",
  "gate_runtime_unavailable",
  "gate_evidence_unsafe",
]);
const resultKeys = new Set(["ok", "data", "evidence", "error"]);
const dataKeys = new Set(["counts", "coverage", "failures", "truncated"]);
const failureKeys = new Set(["id", "title", "file", "line", "reason", "durationMs", "rerun"]);
const checksConfigKeys = new Set(["timeoutMs", "concurrency", "serial", "locks"]);

export function parseArguments(argv) {
  const options = {
    root: resolve(process.cwd()),
    phases: [],
    runtimeOverrides: {},
    failFast: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--fail-fast") {
      options.failFast = true;
      continue;
    }
    if (!["--root", "--phase", "--runtime", "--evidence", "--concurrency"].includes(value))
      return usage(`Unknown argument ${value}.`);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) return usage(`${value} requires a value.`);
    index += 1;
    if (value === "--root") options.root = resolve(next);
    else if (value === "--evidence") options.evidenceDirectory = resolve(next);
    else if (value === "--concurrency") {
      const parsed = parseConcurrencyString(next);
      if (parsed === undefined)
        return usage(`--concurrency must be an integer from 1 to ${MAX_CHECK_CONCURRENCY}.`);
      options.concurrency = parsed;
    } else if (value === "--phase") {
      if (!phasesInOrder.includes(next)) return usage(`Unsupported phase ${next}.`);
      options.phases.push(next);
    } else {
      const match = /^(\.[a-z0-9]+)=(.+)$/.exec(next);
      if (!match || !isAbsolute(match[2])) return usage("--runtime must be .ext=<absolute path>.");
      options.runtimeOverrides[match[1]] = match[2];
    }
  }
  const selected = new Set(options.phases.length ? options.phases : ["check"]);
  return success({ ...options, phases: phasesInOrder.filter((phase) => selected.has(phase)) });
}

export function discover(root, runtimes, phases) {
  const integrity = join(root, "integrity");
  const discovered = { prepare: [], regenerate: [], check: [], quick: [], full: [] };
  try {
    if (!lstatSync(integrity).isDirectory() || lstatSync(integrity).isSymbolicLink())
      return layoutFailure("integrity");
  } catch {
    return layoutFailure("integrity");
  }
  for (const [phase, directory] of [
    ["prepare", "prepare"],
    ["regenerate", "regenerate"],
    ["check", "checks"],
  ]) {
    const path = join(integrity, directory);
    if (!existsSync(path)) continue;
    try {
      if (!lstatSync(path).isDirectory() || lstatSync(path).isSymbolicLink())
        return layoutFailure(`integrity/${directory}`);
      for (const name of readDirectory(path)) {
        const file = join(path, name);
        if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink() || !validEntry(name))
          return layoutFailure(`integrity/${directory}/${name}`);
        const relativeFile = `${directory}/${name}`;
        const extension = extensionFor(relativeFile);
        if (!extension || !runtimes[extension]) return runtimeFailure(relativeFile);
        discovered[phase].push(relativeFile);
      }
    } catch {
      return layoutFailure(`integrity/${directory}`);
    }
  }
  if (phases.includes("quick") || phases.includes("full")) {
    let names;
    try {
      names = readDirectory(integrity).filter((name) => /^tests\.[a-z0-9]+$/.test(name));
    } catch {
      return layoutFailure("integrity");
    }
    if (names.length !== 1)
      return layoutFailure(names.length ? `integrity/${names[1]}` : "integrity/tests.<ext>");
    const file = join(integrity, names[0]);
    try {
      if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink())
        return layoutFailure(`integrity/${names[0]}`);
    } catch {
      return layoutFailure(`integrity/${names[0]}`);
    }
    const extension = extensionFor(names[0]);
    if (!extension || !runtimes[extension]) return runtimeFailure(`integrity/${names[0]}`);
    if (phases.includes("quick")) discovered.quick.push(names[0]);
    if (phases.includes("full")) discovered.full.push(names[0]);
  }
  return success(discovered);
}

export function runGate(options = {}) {
  const prepared = prepareGateRun(options);
  if (!prepared.ok) return prepared;
  const { root, settings, phases, discovered, evidence, concurrency } = prepared.data;
  const failFast = Boolean(options.failFast);
  const commands = [];
  const failures = new Map();
  phaseLoop: for (const phase of phases) {
    if (phase === "check" && concurrency > 1 && discovered.check.length > 1) {
      const batch = runParallelChecksSync(
        buildParallelBatchSpec(root, evidence, settings, discovered.check, concurrency, failFast),
      );
      if (!batch.ok) return parallelBatchFailure(batch.error, commands);
      for (const entry of batch.entries) {
        const command = recordCommand(
          "check",
          entry.file,
          entry.seconds,
          entry.result,
          commands,
          failures,
        );
        if (!command.ok && failFast) break phaseLoop;
      }
      continue;
    }
    const stopped = runSequentialPhase(
      phase,
      root,
      evidence,
      settings,
      discovered[phase],
      failFast,
      commands,
      failures,
    );
    if (stopped) break phaseLoop;
  }
  return finalizeGateResult(commands);
}

export async function runGateAsync(options = {}) {
  const prepared = prepareGateRun(options);
  if (!prepared.ok) return prepared;
  const { root, settings, phases, discovered, evidence, concurrency } = prepared.data;
  const failFast = Boolean(options.failFast);
  const commands = [];
  const failures = new Map();
  phaseLoop: for (const phase of phases) {
    if (phase === "check" && concurrency > 1 && discovered.check.length > 1) {
      let batch;
      try {
        batch = await executeParallelChecks({
          ...buildParallelBatchSpec(root, evidence, settings, discovered.check, concurrency, failFast),
          onOrderedResult: (entry) => {
            recordCommand("check", entry.file, entry.seconds, entry.result, commands, failures);
          },
        });
      } catch (error) {
        return parallelBatchFailure(
          error instanceof Error ? error.message : String(error),
          commands,
        );
      }
      if (batch.some((entry) => !entry.result.ok) && failFast) break phaseLoop;
      continue;
    }
    const stopped = runSequentialPhase(
      phase,
      root,
      evidence,
      settings,
      discovered[phase],
      failFast,
      commands,
      failures,
    );
    if (stopped) break phaseLoop;
  }
  return finalizeGateResult(commands);
}

function buildParallelBatchSpec(root, evidence, settings, checkFiles, concurrency, failFast) {
  return {
    root,
    evidenceDirectory: evidence,
    runtimes: settings.runtimes,
    timeoutMs: timeoutFor(settings.timeouts, "check"),
    concurrency,
    failFast,
    plan: buildCheckPlan(root, checkFiles, settings),
  };
}

function parallelBatchFailure(reason, commands) {
  return failure(
    issue(
      "gate_failed",
      `Parallel check runner failed: ${reason}`,
      "integrity/checks",
      "Re-run the gate or pass --concurrency 1 to isolate the check failure.",
    ),
    [],
    { commands },
  );
}

function prepareGateRun(options) {
  const root = canonicalDirectory(options.root ?? process.cwd());
  if (!root) return layoutFailure(String(options.root ?? process.cwd()));
  const settings = configuredSettings(root, options.runtimeOverrides ?? {});
  if (!settings.ok) return settings;
  const phases = normalisePhases(options.phases ?? ["check"]);
  if (!phases) return usage("Unsupported phase.");
  const concurrency = resolveConcurrency(options.concurrency, settings.data.checks?.concurrency);
  if (!concurrency.ok) return concurrency;
  const discovered = discover(root, settings.data.runtimes, phases);
  if (!discovered.ok) return discovered;
  if (discovered.data.regenerate.length && !settings.data.regenerate)
    return settingsFailure("Regenerate files require regenerate settings.");
  const evidence = evidenceDirectory(root, options.evidenceDirectory);
  if (!evidence.ok) return evidence;
  return success({
    root,
    settings: settings.data,
    phases,
    discovered: discovered.data,
    evidence: evidence.data,
    concurrency: concurrency.data,
  });
}

function runSequentialPhase(phase, root, evidence, settings, files, failFast, commands, failures) {
  const regenerateBefore = phase === "regenerate" && files.length
    ? regenerateOutputState(root)
    : undefined;
  const phaseCommands = [];
  for (const file of files) {
    const started = performance.now();
    const input = commandInputJson(root, phase, evidence, settings.runtimes);
    const timeoutMs = timeoutFor(settings.timeouts, phase);
    const captured = runCaptured(
      [settings.runtimes[extensionFor(file)], `integrity/${file}`],
      { cwd: root, input, ...(timeoutMs ? { timeout: timeoutMs } : {}) },
    );
    const seconds = elapsedSeconds(started);
    const result = commandResult(captured, phase, timeoutMs, evidence);
    const command = {
      phase,
      file: `integrity/${file}`,
      ok: result.ok,
      seconds,
      ...(!result.ok ? { reason: result.failure } : {}),
    };
    phaseCommands.push(command);
    if (!result.ok) failures.set(command, result);
    if (phase !== "regenerate") {
      commands.push(command);
      writeCommandReport(command, failures);
    }
    if (!result.ok && failFast) break;
  }
  if (phase === "regenerate" && regenerateBefore) {
    const outputCheck = regenerateBefore.ok && regenerateBefore.paths
      ? regenerateOutputs(root, settings.regenerate.outputs, regenerateBefore)
      : regenerateBefore;
    const command = phaseCommands.find((entry) => entry.ok);
    if (!outputCheck.ok && command) {
      command.ok = false;
      command.reason = outputCheck.failure;
      failures.set(command, outputCheck);
    }
  }
  if (phase === "regenerate") {
    for (const command of phaseCommands) {
      commands.push(command);
      writeCommandReport(command, failures);
    }
  }
  return phaseCommands.some((command) => !command.ok) && failFast;
}

function recordCommand(phase, file, seconds, result, commands, failures) {
  const command = {
    phase,
    file: `integrity/${file}`,
    ok: result.ok,
    seconds,
    ...(!result.ok ? { reason: result.failure } : {}),
  };
  if (!result.ok) failures.set(command, result);
  commands.push(command);
  writeCommandReport(command, failures);
  return command;
}

function writeCommandReport(command, failures) {
  process.stderr.write(
    `${command.ok ? "ok" : "FAILED"} ${command.phase} ${command.file} ${command.seconds}s\n`,
  );
  if (!command.ok) reportFailure(failures.get(command) ?? { failure: command.reason });
}

function finalizeGateResult(commands) {
  if (commands.some((command) => !command.ok))
    return failure(
      issue(
        "gate_failed",
        "One or more integrity commands failed.",
        "integrity",
        "Fix the failed command.",
      ),
      [],
      { commands },
    );
  return success({ commands });
}

function commandInputJson(root, phase, evidence, runtimes) {
  return JSON.stringify({
    workspace: root,
    phase,
    evidenceDirectory: evidence,
    runtimes,
    failureCap: 20,
  });
}

function elapsedSeconds(started) {
  return Math.round((performance.now() - started) * 1000) / 1000000;
}

function resolveConcurrency(optionValue, configuredValue) {
  if (optionValue !== undefined) {
    return validConcurrency(optionValue)
      ? success(optionValue)
      : usage(`concurrency must be an integer from 1 to ${MAX_CHECK_CONCURRENCY}.`);
  }
  const envRaw = process.env.INTEGRITY_GATE_CONCURRENCY;
  if (envRaw !== undefined && envRaw.trim() !== "") {
    const parsed = parseConcurrencyString(envRaw.trim());
    return parsed !== undefined
      ? success(parsed)
      : failure(issue(
        "gate_usage",
        `INTEGRITY_GATE_CONCURRENCY must be an integer from 1 to ${MAX_CHECK_CONCURRENCY}.`,
        "INTEGRITY_GATE_CONCURRENCY",
        "Set INTEGRITY_GATE_CONCURRENCY to an integer from 1 to 16 or unset it.",
      ));
  }
  return success(configuredValue ?? 1);
}

function parseConcurrencyString(value) {
  if (!/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return validConcurrency(parsed) ? parsed : undefined;
}

function validConcurrency(value) {
  return Number.isInteger(value) && value >= 1 && value <= MAX_CHECK_CONCURRENCY;
}

function buildCheckPlan(root, files, settings) {
  const serialSelectors = settings.checks?.serial ?? [];
  const lockGroups = settings.checks?.locks ?? {};
  const prismaFiles = detectPrismaCodegenChecks(root, files);
  return files.map((file, index) => {
    const name = basename(file);
    const serial = /^0[0-9]-/.test(name) ||
      serialSelectors.some((selector) => matchesCheckSelector(file, name, selector));
    const locks = [];
    for (const [group, selectors] of Object.entries(lockGroups)) {
      if (selectors.some((selector) => matchesCheckSelector(file, name, selector)))
        locks.push(group);
    }
    if (!serial && prismaFiles.has(file)) locks.push(PRISMA_CODEGEN_LOCK);
    return {
      index,
      file,
      executable: settings.runtimes[extensionFor(file)],
      serial,
      locks,
    };
  });
}

function matchesCheckSelector(file, name, selector) {
  if (selector.includes("*")) {
    return globMatch(selector, name) || globMatch(selector, file) ||
      globMatch(selector, `integrity/${file}`);
  }
  if (selector.endsWith("-")) {
    return name.startsWith(selector) || file.startsWith(selector) ||
      `integrity/${file}`.startsWith(selector);
  }
  return selector === name || selector === file || selector === `integrity/${file}`;
}

function globMatch(pattern, text) {
  let p = 0;
  let t = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (t < text.length) {
    if (p < pattern.length && pattern[p] === text[t]) {
      p += 1;
      t += 1;
    } else if (p < pattern.length && pattern[p] === "*") {
      starIdx = p;
      matchIdx = t;
      p += 1;
    } else if (starIdx !== -1) {
      p = starIdx + 1;
      matchIdx += 1;
      t = matchIdx;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") p += 1;
  return p === pattern.length;
}

function detectPrismaCodegenChecks(root, checkFiles) {
  const integrityRoot = join(root, "integrity");
  const cache = new Map();
  const matched = new Set();
  const inspectsPrismaGenerate = (filePath, visiting) => {
    let canonical;
    try {
      canonical = realpathSync.native(filePath);
    } catch {
      return { found: false, hitCycle: false };
    }
    if (cache.has(canonical)) return { found: cache.get(canonical), hitCycle: false };
    if (!contained(integrityRoot, canonical)) return { found: false, hitCycle: false };
    if (visiting.has(canonical)) return { found: false, hitCycle: true };
    visiting.add(canonical);
    let source = "";
    try {
      source = readFileSync(canonical, "utf8");
    } catch {
      visiting.delete(canonical);
      cache.set(canonical, false);
      return { found: false, hitCycle: false };
    }
    const stripped = stripComments(source);
    if (/\bprisma\b[\s\S]{0,200}\bgenerate\b/i.test(stripped)) {
      visiting.delete(canonical);
      cache.set(canonical, true);
      return { found: true, hitCycle: false };
    }
    let childHitCycle = false;
    const importPattern = /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["'](\.\.?\/[^"']+)["']/g;
    for (const match of stripped.matchAll(importPattern)) {
      const target = resolveLocalImport(dirname(canonical), match[1]);
      if (!target) continue;
      const outcome = inspectsPrismaGenerate(target, visiting);
      if (outcome.found) {
        visiting.delete(canonical);
        cache.set(canonical, true);
        return { found: true, hitCycle: false };
      }
      if (outcome.hitCycle) childHitCycle = true;
    }
    visiting.delete(canonical);
    if (!childHitCycle) cache.set(canonical, false);
    return { found: false, hitCycle: childHitCycle };
  };
  const candidates = checkFiles.filter((file) =>
    inspectsPrismaGenerate(join(integrityRoot, file), new Set()).found);
  if (candidates.length >= 2) {
    for (const file of candidates) matched.add(file);
  }
  return matched;
}

function stripComments(source) {
  let out = "";
  let index = 0;
  let quote = "";
  while (index < source.length) {
    const ch = source[index];
    const next = source[index + 1];
    if (quote) {
      out += ch;
      if (ch === "\\" && index + 1 < source.length) {
        out += next;
        index += 2;
        continue;
      }
      if (ch === quote) quote = "";
      index += 1;
      continue;
    }
    if (ch === "'" || ch === "\"" || ch === "`") {
      quote = ch;
      out += ch;
      index += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      index += 2;
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      out += " ";
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
        if (source[index] === "\n") out += "\n";
        index += 1;
      }
      index += 2;
      continue;
    }
    out += ch;
    index += 1;
  }
  return out;
}

function resolveLocalImport(baseDir, specifier) {
  const base = resolve(baseDir, specifier);
  for (const candidate of [base, `${base}.mjs`, `${base}.ts`, `${base}.js`]) {
    if (isFile(candidate)) return candidate;
  }
  return undefined;
}

function runParallelChecksSync(spec) {
  const selfPath = fileURLToPath(import.meta.url);
  const isBunRuntime = /^bun(?:\.exe)?$/i.test(basename(process.execPath));
  const argv = isBunRuntime
    ? [process.execPath, "--no-env-file", selfPath, "--internal-parallel-batch"]
    : [process.execPath, selfPath, "--internal-parallel-batch"];
  const batchTimeout = spec.timeoutMs
    ? spec.plan.length * spec.timeoutMs + 30_000
    : undefined;
  const captured = runCaptured(argv, {
    cwd: spec.root,
    input: JSON.stringify(spec),
    ...(batchTimeout ? { timeout: batchTimeout } : {}),
  });
  if (captured.error) {
    return { ok: false, error: captured.error };
  }
  let parsed;
  try {
    parsed = JSON.parse(captured.stdout);
  } catch {
    const detail = captured.signal
      ? `terminated by ${captured.signal}`
      : `exited with code ${captured.status ?? "unknown"}`;
    return { ok: false, error: `Batch subprocess ${detail} without valid JSON output.` };
  }
  if (!parsed || parsed.ok !== true || !Array.isArray(parsed.entries)) {
    return {
      ok: false,
      error: typeof parsed?.error === "string" ? parsed.error : "Batch subprocess failed.",
    };
  }
  if (captured.signal || captured.status !== 0) {
    return {
      ok: false,
      error: captured.signal
        ? `Batch subprocess ended with signal ${captured.signal}.`
        : `Batch subprocess exited with code ${captured.status}.`,
    };
  }
  return { ok: true, entries: parsed.entries };
}

function validateParallelBatchSpec(spec) {
  if (
    !plainObject(spec) ||
    typeof spec.root !== "string" ||
    typeof spec.evidenceDirectory !== "string" ||
    !plainObject(spec.runtimes) ||
    (spec.timeoutMs !== undefined && (!Number.isInteger(spec.timeoutMs) || spec.timeoutMs <= 0)) ||
    !validConcurrency(spec.concurrency) ||
    typeof spec.failFast !== "boolean" ||
    !Array.isArray(spec.plan)
  ) {
    throw new Error("Invalid parallel check batch specification.");
  }
  for (let i = 0; i < spec.plan.length; i += 1) {
    const item = spec.plan[i];
    if (
      !plainObject(item) ||
      item.index !== i ||
      typeof item.file !== "string" ||
      typeof item.executable !== "string" ||
      typeof item.serial !== "boolean" ||
      !Array.isArray(item.locks) ||
      item.locks.some((lock) => typeof lock !== "string")
    ) {
      throw new Error("Invalid parallel check batch plan item.");
    }
  }
}

async function runBatchFromStdin() {
  try {
    const raw = readFileSync(0, "utf8");
    const spec = JSON.parse(raw);
    validateParallelBatchSpec(spec);
    const entries = await executeParallelChecks(spec);
    process.stdout.write(`${JSON.stringify({ ok: true, entries })}\n`);
  } catch (error) {
    process.exitCode = 1;
    process.stdout.write(
      `${JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })}\n`,
    );
  }
}

async function executeParallelChecks({
  root,
  evidenceDirectory,
  runtimes,
  timeoutMs,
  concurrency,
  failFast,
  plan,
  onOrderedResult,
}) {
  validateParallelBatchSpec({
    root,
    evidenceDirectory,
    runtimes,
    timeoutMs,
    concurrency,
    failFast: Boolean(failFast),
    plan,
  });
  if (plan.length === 0) return [];
  const settled = new Array(plan.length);
  const started = new Set();
  const inFlight = new Map();
  const heldLocks = new Set();
  let activeCount = 0;
  let earliestFailure = plan.length;
  let nextToReport = 0;

  const flushOrdered = () => {
    if (!onOrderedResult) return;
    while (nextToReport < earliestFailure && settled[nextToReport] !== undefined) {
      onOrderedResult(settled[nextToReport]);
      nextToReport += 1;
    }
    if (earliestFailure < plan.length && nextToReport === earliestFailure &&
        settled[earliestFailure] !== undefined) {
      onOrderedResult(settled[earliestFailure]);
      nextToReport += 1;
    }
  };

  await new Promise((resolveBatch, rejectBatch) => {
    let failedBatch = false;
    const abortBatch = (error) => {
      if (failedBatch) return;
      failedBatch = true;
      for (const runningHandle of inFlight.values()) runningHandle.cancel();
      rejectBatch(error);
    };

    const maybeFinish = () => {
      const limit = failFast && earliestFailure < plan.length
        ? earliestFailure + 1
        : plan.length;
      for (let index = 0; index < limit; index += 1) {
        if (settled[index] === undefined && started.has(index)) return false;
        if (settled[index] === undefined && !started.has(index) && !failFast) return false;
        if (settled[index] === undefined && !started.has(index) && failFast &&
            index < earliestFailure) return false;
      }
      if (activeCount > 0) return false;
      flushOrdered();
      resolveBatch();
      return true;
    };

    const schedule = () => {
      if (failedBatch || maybeFinish()) return;
      let barrierIndex = plan.length;
      for (let index = 0; index < plan.length; index += 1) {
        if (plan[index].serial && settled[index] === undefined) {
          barrierIndex = index;
          break;
        }
      }
      if (barrierIndex < plan.length && started.has(barrierIndex)) return;
      const limit = failFast ? Math.min(plan.length, earliestFailure) : plan.length;
      if (barrierIndex < limit) {
        let allPriorSettled = true;
        for (let index = 0; index < barrierIndex; index += 1) {
          if (settled[index] === undefined) {
            allPriorSettled = false;
            break;
          }
        }
        if (allPriorSettled && activeCount === 0 && !started.has(barrierIndex)) {
          launchItem(plan[barrierIndex]);
          return;
        }
      }
      const windowEnd = Math.min(limit, barrierIndex);
      for (let index = 0; index < windowEnd && activeCount < concurrency; index += 1) {
        if (started.has(index)) continue;
        const item = plan[index];
        if (item.locks.some((lock) => heldLocks.has(lock))) continue;
        launchItem(item);
      }
      maybeFinish();
    };

    const launchItem = (item) => {
      started.add(item.index);
      activeCount += 1;
      for (const lock of item.locks) heldLocks.add(lock);
      const began = performance.now();
      const itemEvidenceDir = join(evidenceDirectory, `check-${item.index}-${randomUUID()}`);
      mkdirSync(itemEvidenceDir);
      const itemInput = commandInputJson(root, "check", itemEvidenceDir, runtimes);
      const handle = runCapturedAsync(
        [item.executable, `integrity/${item.file}`],
        { cwd: root, input: itemInput, ...(timeoutMs ? { timeout: timeoutMs } : {}) },
      );
      inFlight.set(item.index, handle);
      void handle.promise.then((captured) => {
        try {
          inFlight.delete(item.index);
          activeCount -= 1;
          for (const lock of item.locks) heldLocks.delete(lock);
          if (failedBatch) return;
          const seconds = elapsedSeconds(began);
          const result = commandResult(captured, "check", timeoutMs, itemEvidenceDir);
          settled[item.index] = { file: item.file, seconds, result };
          if (!result.ok && failFast && item.index < earliestFailure) {
            earliestFailure = item.index;
            for (const [runningIndex, runningHandle] of inFlight.entries()) {
              if (runningIndex > earliestFailure) runningHandle.cancel();
            }
          }
          flushOrdered();
          schedule();
        } catch (error) {
          abortBatch(error);
        }
      }, abortBatch);
    };

    try {
      schedule();
    } catch (error) {
      abortBatch(error);
    }
  });

  const finalLimit = failFast && earliestFailure < plan.length
    ? earliestFailure + 1
    : plan.length;
  return settled.slice(0, finalLimit).filter((entry) => entry !== undefined);
}

function runCapturedAsync(argv, options = {}) {
  let child;
  let timedOut = false;
  let killStarted = false;
  let spawnError = null;
  let bufferError = null;
  let settled = false;
  let timer;
  let closeFallbackTimer;

  const killChildTree = () => {
    if (!child || killStarted) return;
    killStarted = true;
    if (process.platform === "win32") {
      const pid = child.pid;
      if (!pid || child.exitCode !== null) {
        try { child.kill(); } catch {}
        return;
      }
      let fallbackUsed = false;
      const fallbackKill = () => {
        if (fallbackUsed) return;
        fallbackUsed = true;
        try {
          if (child.exitCode === null) child.kill();
        } catch {}
      };
      try {
        const systemRoot = Object.entries(process.env)
          .find(([key]) => key.toLowerCase() === "systemroot")?.[1] ?? "C:\\Windows";
        const taskkill = join(systemRoot, "System32", "taskkill.exe");
        const killer = spawn(taskkill, ["/F", "/T", "/PID", String(pid)], {
          stdio: "ignore",
          windowsHide: true,
        });
        killer.on("error", fallbackKill);
        killer.on("close", (code) => {
          if (code !== 0) fallbackKill();
        });
        killer.unref();
      } catch {
        fallbackKill();
      }
      return;
    }
    if (child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
        return;
      } catch {}
    }
    try {
      child.kill("SIGKILL");
    } catch {}
  };

  const promise = new Promise((resolveCapture) => {
    try {
      if (typeof argv?.[0] !== "string") throw new TypeError("argv[0] must be a string.");
      child = spawn(argv[0], argv.slice(1), {
        cwd: options.cwd,
        env: options.env,
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
        detached: process.platform !== "win32",
      });
    } catch (error) {
      resolveCapture({
        status: null,
        signal: null,
        stdout: "",
        stderr: "",
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const maxStderrBytes = 4 * 1024 * 1024;
    let stdoutEnded = false;
    let stderrEnded = false;
    let exitRecorded = false;
    let exitCode = null;
    let exitSignal = null;

    const finish = (status, signal) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (closeFallbackTimer) clearTimeout(closeFallbackTimer);
      resolveCapture({
        status,
        signal: signal ?? null,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        error: timedOut ? "spawn ETIMEDOUT" : (spawnError ?? bufferError),
      });
    };

    const maybeFinishAfterStreams = () => {
      if (exitRecorded && stdoutEnded && stderrEnded) {
        finish(exitCode, exitSignal);
      }
    };

    const onStdoutChunk = (chunk) => {
      if (bufferError) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stdoutBytes += buf.byteLength;
      if (stdoutBytes > MAX_CAPTURE_BYTES) {
        bufferError = "spawnSync ENOBUFS";
        killChildTree();
        return;
      }
      stdoutChunks.push(buf);
    };

    const onStderrChunk = (chunk) => {
      if (bufferError) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (stderrBytes >= maxStderrBytes) return;
      const slice = stderrBytes + buf.byteLength > maxStderrBytes
        ? buf.subarray(0, maxStderrBytes - stderrBytes)
        : buf;
      stderrBytes += slice.byteLength;
      stderrChunks.push(slice);
    };

    child.stdout.on("data", onStdoutChunk);
    child.stderr.on("data", onStderrChunk);
    child.stdout.on("end", () => {
      stdoutEnded = true;
      maybeFinishAfterStreams();
    });
    child.stderr.on("end", () => {
      stderrEnded = true;
      maybeFinishAfterStreams();
    });
    child.stdin.on("error", () => {});
    if (options.input !== undefined) child.stdin.end(options.input, "utf8");
    else child.stdin.end();

    if (options.timeout) {
      timer = setTimeout(() => {
        timedOut = true;
        killChildTree();
      }, options.timeout);
    }

    child.on("error", (error) => {
      spawnError = error.message;
      finish(null, null);
    });
    child.on("exit", (code, signal) => {
      exitRecorded = true;
      exitCode = code;
      exitSignal = signal;
      if (stdoutEnded && stderrEnded) {
        finish(code, signal);
        return;
      }
      const graceMs = killStarted ? 500 : 1_000;
      closeFallbackTimer = setTimeout(() => {
        try {
          const remOut = child.stdout.read();
          if (remOut) onChunk(stdoutChunks, remOut);
        } catch {}
        try {
          const remErr = child.stderr.read();
          if (remErr) onChunk(stderrChunks, remErr);
        } catch {}
        try { child.stdout.destroy(); } catch {}
        try { child.stderr.destroy(); } catch {}
        finish(code, signal);
      }, graceMs);
    });
    child.on("close", (code, signal) => finish(code, signal));
  });

  return { promise, cancel: killChildTree };
}

function configuredSettings(root, overrides) {
  let value;
  try {
    value = JSON.parse(readFileSync(join(root, "integrity", "commands.json"), "utf8"));
  } catch {
    return settingsFailure("integrity/commands.json is missing or is not JSON.");
  }
  const runtimes = value?.version === 1 ? value?.runtimes : undefined;
  if (!plainObject(runtimes) || Object.keys(runtimes).length === 0)
    return settingsFailure("Settings must be a version-1 document with runtimes.");
  const effective = {};
  for (const [extension, program] of Object.entries(runtimes)) {
    if (!EXTENSION_PATTERN.test(extension) || typeof program !== "string" ||
      !/^[a-z][a-z0-9-]*$/.test(program))
      return settingsFailure("Each runtime must map an extension to a program name.");
  }
  for (const [extension, program] of Object.entries(runtimes)) {
    const override = overrides[extension];
    const path = override !== undefined ? override :
      basename(process.execPath).replace(/\.exe$/i, "").toLowerCase() === program
        ? process.execPath : findProgram(program);
    if (!path || !isAbsolute(path) || !isFile(path))
      return runtimeFailure(extension, program);
    effective[extension] = path;
  }
  for (const [extension, path] of Object.entries(overrides)) {
    if (Object.hasOwn(effective, extension)) continue;
    if (!isAbsolute(path) || !isFile(path)) return runtimeFailure(extension);
    effective[extension] = path;
  }
  const checks = value.checks;
  if (checks !== undefined && !validChecksSettings(checks))
    return settingsFailure("Checks settings are invalid.");
  const regenerate = value.regenerate;
  if (regenerate !== undefined &&
    (!plainObject(regenerate) || !whole(regenerate.timeoutMs) || regenerate.timeoutMs === 0 ||
      !Array.isArray(regenerate.outputs) || regenerate.outputs.length === 0 ||
      regenerate.outputs.length > 32 || !regenerate.outputs.every(validOutput)))
    return settingsFailure("Regenerate settings are invalid.");
  return success({ runtimes: effective, timeouts: value, checks, regenerate });
}

function validChecksSettings(checks) {
  if (!plainObject(checks) || !only(checks, checksConfigKeys)) return false;
  if (checks.timeoutMs !== undefined && !whole(checks.timeoutMs)) return false;
  if (checks.concurrency !== undefined && !validConcurrency(checks.concurrency)) return false;
  if (checks.serial !== undefined &&
      (!Array.isArray(checks.serial) || checks.serial.length > 64 ||
        !checks.serial.every(validCheckSelector)))
    return false;
  if (checks.locks !== undefined) {
    if (!plainObject(checks.locks) || Object.keys(checks.locks).length > 32) return false;
    for (const [name, selectors] of Object.entries(checks.locks)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || !Array.isArray(selectors) ||
          selectors.length === 0 || selectors.length > 64 || !selectors.every(validCheckSelector))
        return false;
    }
  }
  return true;
}

function validCheckSelector(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 128 &&
    /^[\x20-\x7e]+$/.test(value) && !value.includes("\\") && !value.split("/").includes("..");
}

function findProgram(program) {
  const path = Object.entries(process.env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  const extensions = process.platform === "win32"
    ? (Object.entries(process.env).find(([key]) => key.toLowerCase() === "pathext")?.[1] ??
      ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
    : [""];
  const directories = path.split(delimiter);
  for (const directory of process.platform === "win32" ? directories.filter(Boolean) : directories) {
    for (const extension of extensions) {
      const candidate = resolve(directory || ".", `${program}${extension}`);
      if (!isFile(candidate)) continue;
      if (process.platform !== "win32") {
        try {
          accessSync(candidate, constants.X_OK);
        } catch {
          continue;
        }
      }
      return candidate;
    }
  }
  return undefined;
}

function evidenceDirectory(root, requested) {
  const target = requested === undefined
    ? resolve(tmpdir(), "integrity-gate-")
    : resolve(requested);
  try {
    const ancestor = existingAncestor(target);
    if (!ancestor || !outside(root, ancestor)) throw new Error();
    const path = requested === undefined
      ? mkdtempSync(target)
      : (mkdirSync(target, { recursive: true }), target);
    const canonical = realpathSync.native(path);
    if (!lstatSync(canonical).isDirectory() || !outside(root, canonical)) throw new Error();
    return success(canonical);
  } catch {
    return failure(issue(
      "gate_evidence_unsafe",
      "Evidence directory must be outside the repository root.",
      "evidenceDirectory",
      "Use --evidence with a directory outside the repository.",
    ));
  }
}

function commandResult(captured, phase, timeoutMs, evidenceDirectory) {
  if (captured.error && !isTimedOut(captured, timeoutMs))
    return { ok: false, failure: `Could not run command: ${captured.error}` };
  let result;
  try {
    result = JSON.parse(captured.stdout);
  } catch {
    if (isTimedOut(captured, timeoutMs))
      return {
        ok: false,
        failure: "gate_command_timeout: Command exceeded its configured time limit.",
      };
    return { ok: false, failure: "Command standard output was not one valid JSON Result." };
  }
  if (!validResult(result))
    return { ok: false, failure: "Command standard output was not one valid JSON Result." };
  const evidence = validateEvidence(evidenceDirectory, result.evidence);
  if (!evidence.ok) return evidence;
  if (!result.ok) return structuredFailure(result);
  if (isTimedOut(captured, timeoutMs))
    return {
      ok: false,
      failure: "gate_command_timeout: Command exceeded its configured time limit.",
    };
  if (captured.signal)
    return { ok: false, failure: `Command ended with signal ${captured.signal}.` };
  if (captured.status !== 0)
    return { ok: false, failure: `Command exited with code ${captured.status}.` };
  const counts = result.data.counts;
  if ((phase === "quick" || phase === "full") && !counts)
    return { ok: false, failure: `${phase} result is missing counts.` };
  if (counts && (counts.pass === 0 || counts.fail !== 0 || counts.error !== 0))
    return { ok: false, failure: "Command Result has failing counts." };
  return { ok: true };
}

function validResult(value) {
  if (!plainObject(value) || typeof value.ok !== "boolean" || !only(value, resultKeys) ||
    !Array.isArray(value.evidence) || !value.evidence.every(validEvidence)) return false;
  if (value.ok)
    return !Object.hasOwn(value, "error") && Object.hasOwn(value, "data") && validData(value.data);
  return Object.hasOwn(value, "error") && validIssue(value.error, 0) &&
    (!Object.hasOwn(value, "data") || validData(value.data));
}

function validEvidence(value) {
  return plainObject(value) && only(value, new Set(["path", "sha256", "bytes"])) &&
    typeof value.path === "string" && /^[a-f0-9]{64}$/.test(value.sha256) && whole(value.bytes);
}

function validateEvidence(root, declared) {
  let canonicalRoot;
  try {
    canonicalRoot = realpathSync.native(root);
  } catch {
    return { ok: false, failure: "evidence directory unavailable." };
  }
  for (const item of declared) {
    const target = isAbsolute(item.path)
      ? resolve(item.path)
      : resolve(canonicalRoot, item.path);
    let bytes;
    try {
      if (!contained(canonicalRoot, target) || lstatSync(target).isSymbolicLink())
        throw new Error();
      const canonical = realpathSync.native(target);
      if (!contained(canonicalRoot, canonical)) throw new Error();
      bytes = readFileSync(canonical);
    } catch {
      return { ok: false, failure: `evidence missing: ${item.path}` };
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== item.sha256 || bytes.byteLength !== item.bytes)
      return { ok: false, failure: `evidence mismatch: ${item.path}` };
  }
  return { ok: true };
}

function validIssue(value, depth) {
  return plainObject(value) &&
    only(value, new Set(["code", "message", "field", "nextAction", "cause"])) &&
    typeof value.code === "string" && value.code.length > 0 && typeof value.message === "string" &&
    value.message.length > 0 && (typeof value.field === "string" || value.field === null) &&
    typeof value.nextAction === "string" && value.nextAction.length > 0 &&
    (value.cause === null || (depth < 3 && validIssue(value.cause, depth + 1)));
}

function validData(value) {
  if (!plainObject(value) || !only(value, dataKeys)) return false;
  if (Object.hasOwn(value, "counts") && !validCounts(value.counts)) return false;
  if (Object.hasOwn(value, "coverage") &&
    (!plainObject(value.coverage) || !only(value.coverage, new Set(["complete"])) ||
      typeof value.coverage.complete !== "boolean")) return false;
  if (Object.hasOwn(value, "failures") &&
    (!Array.isArray(value.failures) || value.failures.length > 20 ||
      !value.failures.every(validFailure)))
    return false;
  return !Object.hasOwn(value, "truncated") || (plainObject(value.truncated) &&
    only(value.truncated, new Set(["shown", "total"])) && whole(value.truncated.shown) &&
    whole(value.truncated.total));
}

function validCounts(value) {
  return plainObject(value) && only(value, new Set(["pass", "fail", "error", "skip"])) &&
    ["pass", "fail", "error", "skip"].every((key) => whole(value[key]));
}

function validFailure(value) {
  if (!plainObject(value) || !only(value, failureKeys) || typeof value.id !== "string" ||
    value.id.length === 0 || typeof value.title !== "string" || value.title.length === 0 ||
    typeof value.reason !== "string" || value.reason.length === 0) return false;
  return (!Object.hasOwn(value, "file") ||
    typeof value.file === "string" && value.file.length > 0) &&
    (!Object.hasOwn(value, "line") || whole(value.line)) &&
    (!Object.hasOwn(value, "durationMs") ||
      Number.isFinite(value.durationMs) && value.durationMs >= 0) &&
    (!Object.hasOwn(value, "rerun") || typeof value.rerun === "string" && value.rerun.length > 0);
}

function structuredFailure(result) {
  return {
    ok: false,
    failure: `${result.error.code}: ${result.error.message}`,
    details: result.data?.failures ?? [],
  };
}

function isTimedOut(captured, timeoutMs) {
  return Boolean(timeoutMs && /\bETIMEDOUT\b/.test(captured.error ?? ""));
}

function timeoutFor(layout, phase) {
  const value = phase === "prepare" ? layout?.prepare?.timeoutMs :
    phase === "regenerate" ? layout?.regenerate?.timeoutMs :
    phase === "check" ? layout?.checks?.timeoutMs :
    phase === "quick" ? layout?.tests?.quickTimeoutMs : layout?.tests?.fullTimeoutMs;
  return whole(value) && value > 0 ? value : undefined;
}

// The engine commits maker work before this phase, leaving its before-state empty. Outside it,
// Callers commonly arrive with unrelated dirty paths, so only regeneration changes count.
function regenerateOutputState(root) {
  const worktree = runCaptured(["git", "-C", root, "rev-parse", "--is-inside-work-tree"], {
    cwd: root,
  });
  if (worktree.error || worktree.status !== 0 || worktree.stdout.trim() !== "true") {
    process.stderr.write(
      "regenerate output verification skipped: root is not a Git work copy or " +
        "git is unavailable.\n",
    );
    return { ok: true, skipped: true };
  }
  if (existsSync(join(root, ".gitmodules"))) {
    return {
      ok: false,
      failure: "regenerate-submodules-unsupported: The runner cannot verify regenerate outputs " +
        "in a work copy containing submodules. Remove the submodules before running the gate.",
      paths: new Map(),
    };
  }
  const status = runCaptured([
    "git", "-C", root, "status", "--porcelain=v1", "-z", "--no-renames",
    "--untracked-files=all",
    "--ignore-submodules=none",
  ], { cwd: root });
  if (status.error || status.status !== 0)
    return { ok: false, failure: "Could not list regenerate output paths.", paths: new Map() };
  const paths = new Map();
  for (const record of status.stdout.split("\0")) {
    if (record.length < 4 || record[2] !== " ") continue;
    const path = record.slice(3);
    const fingerprint = outputFingerprint(root, path, record.slice(0, 2));
    if (fingerprint.failure) return { ok: false, failure: fingerprint.failure, paths };
    paths.set(path, fingerprint);
  }
  return { ok: true, paths };
}

function regenerateOutputs(root, outputs, before) {
  const after = regenerateOutputState(root);
  if (!after.ok) return after;
  const paths = new Set([...before.paths.keys(), ...after.paths.keys()]);
  const offending = [...paths]
    .filter((path) => {
      const previous = before.paths.get(path);
      const state = after.paths.get(path);
      return !sameFingerprint(previous, state);
    })
    .filter((path) => !outputs.some((pattern) =>
      pattern.endsWith("/**") ? path.startsWith(pattern.slice(0, -2)) : path === pattern,
    ))
    .sort(codePointOrder)[0];
  return offending === undefined
    ? { ok: true }
    : { ok: false, failure: `regenerate-wrote-undeclared: ${offending}` };
}

function outputFingerprint(root, path, status) {
  const file = join(root, path);
  let entry;
  try {
    entry = lstatSync(file);
  } catch (error) {
    if (error?.code === "ENOENT") return { status, type: "missing", mode: null, payload: null };
    return fingerprintFailure(path, error);
  }
  try {
    const type = entry.isFile() ? "file" : entry.isSymbolicLink() ? "symlink" :
      entry.isDirectory() ? "directory" : "other";
    const payload = type === "file"
      ? createHash("sha256").update(readFileSync(file)).digest("hex")
      : type === "symlink" ? readlinkSync(file) : null;
    return { status, type, mode: entry.mode, payload };
  } catch (error) {
    return fingerprintFailure(path, error);
  }
}

function fingerprintFailure(path, error) {
  const code = error && typeof error === "object" && typeof error.code === "string"
    ? error.code
    : "UNKNOWN";
  return { failure: `regenerate-output-fingerprint-failed: ${path} (${code})` };
}

function sameFingerprint(before, after) {
  return before !== undefined && after !== undefined && before.status === after.status &&
    before.type === after.type && before.mode === after.mode && before.payload === after.payload;
}

function codePointOrder(left, right) {
  const leftPoints = Array.from(left);
  const rightPoints = Array.from(right);
  for (let index = 0; index < Math.min(leftPoints.length, rightPoints.length); index += 1) {
    const difference = leftPoints[index].codePointAt(0) - rightPoints[index].codePointAt(0);
    if (difference) return difference;
  }
  return leftPoints.length - rightPoints.length;
}

function validOutput(value) {
  return typeof value === "string" && value.length > 0 && !value.startsWith("/") &&
    !/^[A-Za-z]:/.test(value) && !value.includes("\\") && !value.split("/").includes("..") &&
    (value.endsWith("/**") || !value.includes("*"));
}

function reportFailure(failureText) {
  process.stderr.write(`  ${failureText.failure}\n`);
  for (const detail of failureText.details ?? []) {
    const rerun = typeof detail.rerun === "string" ? `\n  rerun: ${detail.rerun}` : "";
    process.stderr.write(`  ${detail.title}: ${detail.reason}${rerun}\n`);
  }
}

function readDirectory(path) {
  return readdirSync(path).sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
}

function validEntry(name) {
  return LAYOUT_ENTRY_PATTERN.test(name) && /^[\x20-\x7e]+$/.test(name);
}

function extensionFor(file) {
  const extension = file.slice(file.lastIndexOf("."));
  return EXTENSION_PATTERN.test(extension) ? extension : undefined;
}

function normalisePhases(phases) {
  if (!Array.isArray(phases) || phases.some((phase) => !phasesInOrder.includes(phase)))
    return undefined;
  const selected = new Set(phases.length ? phases : ["check"]);
  return phasesInOrder.filter((phase) => selected.has(phase));
}

function canonicalDirectory(path) {
  try {
    const resolved = resolve(path);
    if (lstatSync(resolved).isSymbolicLink()) return undefined;
    const canonical = realpathSync.native(resolved);
    return lstatSync(canonical).isDirectory() ? canonical : undefined;
  } catch {
    return undefined;
  }
}

function existingAncestor(path) {
  let current = path;
  while (!existsSync(current)) {
    const parent = resolve(current, "..");
    if (parent === current) return undefined;
    current = parent;
  }
  return realpathSync.native(current);
}

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function outside(parent, child) {
  const value = relative(parent, child);
  return value === ".." || value.startsWith(`..${sep}`) || isAbsolute(value);
}

function contained(root, target) {
  const value = relative(root, target);
  return !value.startsWith("..") && !isAbsolute(value);
}

function whole(value) {
  return Number.isInteger(value) && value >= 0;
}

function only(value, keys) {
  return Object.keys(value).every((key) => keys.has(key));
}

function plainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function usage(message) {
  return failure(
    issue("gate_usage", message, "argv", "Use gate.mjs --help for supported arguments."),
  );
}

function settingsFailure(message) {
  return failure(
    issue("gate_settings_invalid", message, "integrity/commands.json", "Correct the settings file."),
  );
}

function layoutFailure(path) {
  return failure(issue(
    "gate_layout_invalid",
    `Invalid integrity layout at ${path}.`,
    path,
    "Correct the named layout path.",
  ));
}

function runtimeFailure(path, program) {
  const extension = extensionFor(path) ?? path;
  return failure(issue(
    "gate_runtime_unavailable",
    `Runtime for ${extension}${program ? ` (${program})` : ""} is unavailable at ${path}; ` +
      `use --runtime ${extension}=<absolute path>.`,
    path,
    "Provide an available runtime with --runtime.",
  ));
}

async function main() {
  const parsed = parseArguments(process.argv.slice(2));
  const result = parsed.ok ? await runGateAsync(parsed.data) : parsed;
  emit(result);
  if (!result.ok && usageCodes.has(result.error.code)) process.exitCode = 2;
}

const entry = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (import.meta.main || entry) {
  if (process.argv[2] === "--internal-parallel-batch") {
    void runBatchFromStdin();
  } else {
    void main();
  }
}
