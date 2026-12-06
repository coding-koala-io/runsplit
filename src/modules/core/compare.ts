import { say } from '../copy/messages.ts';
import { editPath, normaliseArgs, normalisePath, shellCommand, stepKind } from './kinds.ts';
import type { AlignedRow, Comparison, Difference, DifferenceKind, MessageRef, Step } from './types.ts';

function alignedPairs(golden: Step[], candidate: Step[]): [number, number][] {
  if (golden.length === 0 || candidate.length === 0) return [];

  const lengths = Array.from({ length: golden.length + 1 }, () => new Uint32Array(candidate.length + 1));
  for (let g = 1; g <= golden.length; g++) {
    const tool = golden[g - 1].tool;
    const row = lengths[g];
    const previous = lengths[g - 1];
    for (let c = 1; c <= candidate.length; c++) {
      row[c] = tool === candidate[c - 1].tool
        ? previous[c - 1] + 1
        : Math.max(previous[c], row[c - 1]);
    }
  }

  const pairs: [number, number][] = [];
  let g = golden.length;
  let c = candidate.length;
  while (g > 0 && c > 0) {
    if (golden[g - 1].tool === candidate[c - 1].tool) {
      pairs.push([g - 1, c - 1]);
      g--;
      c--;
    } else if (lengths[g][c - 1] >= lengths[g - 1][c]) {
      c--;
    } else {
      g--;
    }
  }
  return pairs.reverse();
}

function difference(
  kind: DifferenceKind,
  golden: Step | null,
  candidate: Step | null,
  params: MessageRef['params'] = {},
  fields: string[] = [],
): Difference {
  const step = (candidate ?? golden)!.index;
  const message = { key: kind, params: { n: step, ...params } };
  return {
    kind,
    step,
    side: candidate ? 'candidate' : 'golden',
    goldenIndex: golden?.index ?? null,
    candidateIndex: candidate?.index ?? null,
    fields,
    reason: say(message.key, message.params),
    message,
  };
}

function equalArg(golden: unknown, candidate: unknown): boolean {
  if (Object.is(golden, candidate)) return true;
  if (golden === null || candidate === null || typeof golden !== 'object' || typeof candidate !== 'object') {
    return false;
  }
  if (Array.isArray(golden) || Array.isArray(candidate)) {
    return Array.isArray(golden) && Array.isArray(candidate) && golden.length === candidate.length &&
      golden.every((value, index) => equalArg(value, candidate[index]));
  }
  const goldenArgs = golden as Record<string, unknown>;
  const candidateArgs = candidate as Record<string, unknown>;
  const keys = Object.keys(goldenArgs);
  return keys.length === Object.keys(candidateArgs).length &&
    keys.every((key) => Object.hasOwn(candidateArgs, key) && equalArg(goldenArgs[key], candidateArgs[key]));
}

function comparePair(golden: Step, candidate: Step): Difference | null {
  const goldenPath = editPath(golden);
  const candidatePath = editPath(candidate);
  if (goldenPath !== undefined && candidatePath !== undefined) {
    const from = normalisePath(goldenPath, golden.cwd);
    const to = normalisePath(candidatePath, candidate.cwd);
    if (from !== to) {
      return difference('path-changed', golden, candidate, { 'golden path': from, 'candidate path': to });
    }
  }

  const goldenKind = stepKind(golden);
  const candidateKind = stepKind(candidate);
  if (goldenKind === 'edit' || candidateKind === 'edit') return null;

  let fields: string[];
  if (goldenKind === 'shell' || goldenKind === 'test' || candidateKind === 'shell' || candidateKind === 'test') {
    fields = shellCommand(golden) === shellCommand(candidate) ? [] : ['command'];
  } else {
    const goldenArgs = normaliseArgs(golden.args, golden.cwd);
    const candidateArgs = normaliseArgs(candidate.args, candidate.cwd);
    const keys = new Set([...Object.keys(goldenArgs), ...Object.keys(candidateArgs)]);
    fields = [...keys].filter((key) =>
      !Object.hasOwn(goldenArgs, key) || !Object.hasOwn(candidateArgs, key) ||
      !equalArg(goldenArgs[key], candidateArgs[key])).sort();
  }

  return fields.length
    ? difference('args-changed', golden, candidate, { 'field list': fields.join(', ') }, fields)
    : null;
}

export function compare(golden: Step[], candidate: Step[]): Comparison {
  const rows: AlignedRow[] = [];
  const differences: Difference[] = [];
  let g = 0;
  let c = 0;

  function appendRow(golden: Step | null, candidate: Step | null, difference: Difference | null): void {
    rows.push({ golden, candidate, difference });
    if (difference) differences.push(difference);
  }

  function appendGap(goldenEnd: number, candidateEnd: number): void {
    while (g < goldenEnd && c < candidateEnd) {
      const from = golden[g++];
      const to = candidate[c++];
      appendRow(from, to, difference('tool-changed', from, to, {
        'golden tool': from.tool, 'candidate tool': to.tool,
      }));
    }

    while (g < goldenEnd) {
      const step = golden[g++];
      const missing = stepKind(step) === 'test'
        ? difference('test-missing', step, null)
        : difference('step-missing', step, null, { tool: step.tool });
      appendRow(step, null, missing);
    }

    while (c < candidateEnd) {
      const step = candidate[c++];
      appendRow(null, step, difference('step-added', null, step, { tool: step.tool }));
    }
  }

  for (const [goldenPosition, candidatePosition] of alignedPairs(golden, candidate)) {
    appendGap(goldenPosition, candidatePosition);
    const from = golden[g++];
    const to = candidate[c++];
    appendRow(from, to, comparePair(from, to));
  }
  appendGap(golden.length, candidate.length);

  return { rows, differences, first: differences[0] ?? null };
}
