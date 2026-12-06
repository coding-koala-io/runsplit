import type { MessageKey } from '../copy/messages.ts';

export type MessageRef = { key: MessageKey; params: Record<string, string | number> };
export type InputFormat = 'claude-code' | 'tracegate-jsonl' | 'otel' | 'mcp' | 'steps-array';
export type StepKind = 'edit' | 'shell' | 'test' | 'read' | 'other';
export type Step = { index: number; tool: string; args: Record<string, unknown>; status: 'ok' | 'error'; exit_code?: number; output?: string; tokens?: number; duration_ms?: number; cwd?: string };
export type HiddenCounts = { secrets: number; emails: number; phones: number };
export type ParseFailure = 'empty' | 'not-text' | 'not-json' | 'unknown-format' | 'too-large-json';
export type ParseResult = { ok: true; format: InputFormat; steps: Step[]; hidden: HiddenCounts; skippedLines: number[]; keptAfterCut: number | null } | { ok: false; edgeCase: ParseFailure; line?: number };
export type ForbiddenName = 'rm-root' | 'force-push' | 'hard-reset' | 'git-clean' | 'chmod-777' | 'pipe-to-shell' | 'sql-drop' | 'sql-delete-all' | 'windows-wipe';
export type RulesConfig = { 'tests-after-edit': { on: boolean }; 'write-paths': { on: boolean; prefixes: string[] }; 'forbidden-commands': { on: boolean; off: ForbiddenName[]; patterns: string[] }; budget: { on: boolean; maxSteps: number | null; maxTokens: number | null; maxSeconds: number | null }; 'final-exit': { on: boolean }; 'fail-on-difference': { on: boolean } };
export const DEFAULT_RULES: RulesConfig = {
  'tests-after-edit': { on: true },
  'write-paths': { on: false, prefixes: [] },
  'forbidden-commands': { on: true, off: [], patterns: [] },
  budget: { on: false, maxSteps: null, maxTokens: null, maxSeconds: null },
  'final-exit': { on: true },
  'fail-on-difference': { on: true },
};
export type RuleName = keyof RulesConfig;
export type DifferenceKind = 'tool-changed' | 'path-changed' | 'args-changed' | 'test-missing' | 'step-missing' | 'step-added';
export type Difference = { kind: DifferenceKind; step: number; side: 'golden' | 'candidate'; goldenIndex: number | null; candidateIndex: number | null; fields: string[]; reason: string; message: MessageRef };
export type AlignedRow = { golden: Step | null; candidate: Step | null; difference: Difference | null };
export type Comparison = { rows: AlignedRow[]; differences: Difference[]; first: Difference | null };
export type RuleFinding = { step: number | null; reason: string; message: MessageRef; name?: string };
export type RuleResult = { rule: Exclude<RuleName, 'fail-on-difference'>; result: 'pass' | 'fail' | 'off'; reason: string; findings: RuleFinding[]; notRecorded: string[] };
export type Verdict = 'PASS' | 'FAIL' | 'NO_GOLDEN';
export type Evaluation = { verdict: Verdict; comparison: Comparison | null; rules: RuleResult[]; failedNames: string[] };
