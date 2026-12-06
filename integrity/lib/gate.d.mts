import type { Result } from "./result.mjs";

export type GatePhase = "prepare" | "regenerate" | "check" | "quick" | "full";

export type GateArguments = Readonly<{
  root: string;
  phases: readonly GatePhase[];
  runtimeOverrides: Readonly<Record<string, string>>;
  evidenceDirectory?: string;
  failFast: boolean;
  concurrency?: number;
}>;

export type GateCommand = Readonly<{
  phase: GatePhase;
  file: string;
  ok: boolean;
  seconds: number;
  reason?: string;
}>;

export type GateDiscovery = Readonly<Record<GatePhase, readonly string[]>>;

export type GateResult = Result<Readonly<{ commands: readonly GateCommand[] }>>;

export const EXTENSION_PATTERN: RegExp;
export const LAYOUT_ENTRY_PATTERN: RegExp;
export const MAX_CHECK_CONCURRENCY: number;
export function parseArguments(argv: readonly string[]): Result<GateArguments>;
export function discover(
  root: string,
  runtimes: Readonly<Record<string, string>>,
  phases: readonly GatePhase[],
): Result<GateDiscovery>;
export function runGate(options?: Partial<GateArguments>): GateResult;
export function runGateAsync(options?: Partial<GateArguments>): Promise<GateResult>;
