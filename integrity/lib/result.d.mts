export const CONTRACT_VERSION: 2;

export type Phase = "prepare" | "regenerate" | "check" | "quick" | "full";

export type Issue = Readonly<{
  code: string;
  message: string;
  field: string | null;
  nextAction: string;
  cause: Issue | null;
}>;

export type EvidenceReference = Readonly<{
  path: string;
  sha256: string;
  bytes: number;
}>;

export type Result<T> =
  | Readonly<{ ok: true; data: T; evidence: readonly EvidenceReference[] }>
  | Readonly<{ ok: false; error: Issue; evidence: readonly EvidenceReference[]; data?: T }>;

export type CommandInput = Readonly<{
  workspace: string;
  phase: Phase;
  evidenceDirectory: string;
  candidateSha?: string;
  baseSha?: string;
  runtimes?: Readonly<Record<`.${string}`, string>>;
  failureCap?: number;
}>;

export type FailureDetail = Readonly<{
  id: string;
  title: string;
  file?: string;
  line?: number;
  reason: string;
  durationMs?: number;
  rerun?: string;
}>;

export type CapturedRun = Readonly<{
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error: string | null;
}>;

export function issue(code: string, message: string, field?: string | null, nextAction?: string, cause?: Issue | null): Issue;
export function success<T>(data: T, evidence?: readonly EvidenceReference[]): Result<T>;
export function failure<T>(error: Issue, evidence?: readonly EvidenceReference[], data?: T): Result<T>;
export function parseInput(value: unknown): Result<CommandInput>;
export function readInput(): Result<CommandInput>;
export function uniqueEvidencePath(directory: string, phase: Phase, name: string): string;
export function evidence(path: string): EvidenceReference;
export function writeEvidence(path: string, value: string | Uint8Array): EvidenceReference;
export function boundFailures<T extends FailureDetail>(failures: readonly T[], cap?: number): Readonly<{ failures: readonly T[]; truncated?: Readonly<{ shown: number; total: number }> }>;
export function runCaptured(argv: readonly string[], options?: Readonly<{ cwd?: string; env?: NodeJS.ProcessEnv; input?: string | Uint8Array; timeout?: number }>): CapturedRun;
export function emit<T>(result: Result<T>): void;
