import { emptyCounts, redactValue } from './redact.ts';
import type { HiddenCounts, InputFormat, ParseResult, Step } from './types.ts';

export const MAX_JSONL_BYTES = 10 * 1024 * 1024;
export const MAX_JSON_BYTES = 50 * 1024 * 1024;
export const MAX_STEPS = 5000;

const MAX_OUTPUT_CHARACTERS = 2000;
type Row = Record<string, unknown>;
type Draft = Omit<Step, 'index' | 'args' | 'output'> & { args: unknown; output?: unknown };
type Trace = { format: InputFormat; drafts: Iterable<Draft> };

function record(value: unknown): Row | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined;
}

const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const string = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;
const number = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

function readJson(text: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

function* nonBlankLines(text: string): Generator<{ content: string; line: number }> {
  let line = 1;
  for (let start = 0; start < text.length; line++) {
    const newline = text.indexOf('\n', start);
    const end = newline === -1 ? text.length : newline;
    const content = text.slice(start, newline !== -1 && text[end - 1] === '\r' ? end - 1 : end);
    if (content.trim()) yield { content, line };
    start = end + 1;
  }
}

function notText(text: string): boolean {
  if (text.includes('\0')) return true;
  const controls = /[\x01-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;
  let count = 0;
  for (const _match of text.matchAll(controls)) {
    if (++count * 10 > text.length) return true;
  }
  if (count * 20 <= text.length) return false;
  let characters = text.length;
  for (const _pair of text.matchAll(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)) characters--;
  return count * 10 > characters;
}

function redactOutput(value: unknown, hidden: HiddenCounts): string | undefined {
  if (typeof value === 'string') return redactValue(value, hidden) as string;
  const parts: string[] = [];
  for (const item of array(value)) {
    const block = record(item);
    const text = block?.type === 'text' ? string(block.text) : string(item);
    if (text !== undefined) parts.push(text);
  }
  if (!parts.length) return undefined;
  if (parts.length === 1) return redactValue(parts[0], hidden) as string;

  const joined = parts.join('\n');
  const first = joined.trimStart()[0];
  // Some tools split a single JSON document across blocks.
  if ((first === '{' || first === '[') && readJson(joined)) return redactValue(joined, hidden) as string;

  const redactedParts = redactValue(parts, hidden) as string[];
  // Keep recognising text patterns that span blocks, such as private key envelopes.
  return redactValue(redactedParts.join('\n'), hidden) as string;
}

function shortenOutput(value: string): string {
  if (value.length <= MAX_OUTPUT_CHARACTERS) return value;
  let characters = 0;
  let end = 0;
  for (const character of value) {
    end += character.length;
    if (++characters === MAX_OUTPUT_CHARACTERS) break;
  }
  return value.slice(0, end);
}

function claudeMessage(row: Row): Row | undefined {
  if (row.type !== 'assistant' && row.type !== 'user') return undefined;
  const message = record(row.message);
  return Array.isArray(message?.content) ? message : undefined;
}

type ClaudeUsage = { input: number | undefined; output: number | undefined };

function claudeUsage(message: Row | undefined, previous?: ClaudeUsage): ClaudeUsage | undefined {
  const usage = record(message?.usage);
  if (!usage) return previous;
  const input = number(usage.input_tokens) ?? previous?.input;
  const output = number(usage.output_tokens) ?? previous?.output;
  return input === undefined && output === undefined ? undefined : { input, output };
}

function* claudeSteps(rows: Row[]): Generator<Draft> {
  const results = new Map<string, Row>();
  const usageByMessage = new Map<string, ClaudeUsage>();
  for (const row of rows) {
    const message = claudeMessage(row);
    const id = string(message?.id);
    if (id !== undefined) {
      const usage = claudeUsage(message, usageByMessage.get(id));
      if (usage) usageByMessage.set(id, usage);
    }

    for (const item of array(message?.content)) {
      const block = record(item);
      if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        results.set(block.tool_use_id, block);
      }
    }
  }
  for (const row of rows) {
    const message = claudeMessage(row);
    const id = string(message?.id);
    const usage = id === undefined ? claudeUsage(message) : usageByMessage.get(id);
    let tokens = usage && number((usage.input ?? 0) + (usage.output ?? 0));
    for (const item of array(message?.content)) {
      const block = record(item);
      if (block?.type !== 'tool_use' || typeof block.name !== 'string') continue;
      const result = typeof block.id === 'string' ? results.get(block.id) : undefined;
      yield {
        tool: block.name, args: block.input, status: result?.is_error === true ? 'error' : 'ok',
        output: result?.content, exit_code: number(result?.exit_code), tokens, cwd: string(row.cwd),
      };
      if (id !== undefined && tokens !== undefined) usageByMessage.delete(id);
      tokens = undefined;
    }
  }
}

function stepName(row: Row, aliases: boolean): string | undefined {
  return string(row.tool) ?? (aliases ? string(row.name) : undefined);
}

function stepArgsKey(row: Row, aliases: boolean): string | undefined {
  if (Object.hasOwn(row, 'args')) return 'args';
  if (aliases && Object.hasOwn(row, 'arguments')) return 'arguments';
  if (aliases && Object.hasOwn(row, 'input')) return 'input';
  return undefined;
}

function* listedSteps(rows: Row[], aliases: boolean): Generator<Draft> {
  for (const row of rows) {
    const tool = stepName(row, aliases);
    const key = stepArgsKey(row, aliases);
    if (tool === undefined || key === undefined) continue;
    yield {
      tool, args: row[key], status: row.status === 'error' ? 'error' : 'ok',
      output: row.output, exit_code: number(row.exit_code), tokens: number(row.tokens),
      duration_ms: number(row.duration_ms), cwd: string(row.cwd),
    };
  }
}

function jsonlTrace(rows: Row[], keepSteps = true): Trace | undefined {
  if (rows.some(claudeMessage)) return { format: 'claude-code', drafts: keepSteps ? claudeSteps(rows) : [] };
  if (rows.some((row) => stepName(row, false) !== undefined && stepArgsKey(row, false) !== undefined)) {
    return { format: 'tracegate-jsonl', drafts: keepSteps ? listedSteps(rows, false) : [] };
  }
  return undefined;
}

function spanAttributes(value: unknown): Row {
  const fields = record(value);
  if (fields) return fields;
  return Object.fromEntries(array(value).flatMap((item) => {
    const attribute = record(item);
    if (typeof attribute?.key !== 'string') return [];
    return [[attribute.key, record(attribute.value)?.stringValue ?? attribute.value]];
  }));
}

function nanos(value: unknown): bigint | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  return undefined;
}

function* otelSteps(spans: Row[]): Generator<Draft> {
  const calls = spans.flatMap((span) => {
    const attributes = spanAttributes(span.attributes);
    const tool = string(attributes['gen_ai.tool.name']) ?? string(attributes['tool.name']);
    return tool === undefined ? [] : [{ span, attributes, tool, start: nanos(span.startTimeUnixNano) }];
  });
  calls.sort((a, b) => {
    if (a.start === b.start) return 0;
    if (a.start === undefined) return 1;
    if (b.start === undefined) return -1;
    return a.start < b.start ? -1 : 1;
  });
  for (const { span, attributes, tool, start } of calls) {
    const end = nanos(span.endTimeUnixNano);
    const code = record(span.status)?.code;
    const args = Object.hasOwn(attributes, 'gen_ai.tool.call.arguments')
      ? attributes['gen_ai.tool.call.arguments'] : attributes['tool.arguments'];
    const json = typeof args === 'string' ? readJson(args) : undefined;
    yield {
      tool, args: json ? json.value : args, status: code === 2 || code === 'STATUS_CODE_ERROR' ? 'error' : 'ok',
      duration_ms: start === undefined || end === undefined ? undefined : number(Number(end - start) / 1e6),
      output: attributes['gen_ai.tool.call.result'] ?? attributes['tool.output'] ?? span.output,
      exit_code: number(span.exit_code),
    };
  }
}

const rpcId = (value: unknown): string | number | undefined => string(value) ?? number(value);
const rpcPair = (row: Row): boolean => record(row.request) !== undefined && Object.hasOwn(row, 'response');

function* mcpSteps(rows: Row[]): Generator<Draft> {
  const responses = new Map<string | number, Row>();
  for (const row of rows) {
    const id = rpcId(row.id);
    if (id !== undefined && !Object.hasOwn(row, 'method') && (Object.hasOwn(row, 'result') || Object.hasOwn(row, 'error'))) {
      responses.set(id, row);
    }
  }
  for (const row of rows) {
    const pair = rpcPair(row);
    const request = pair ? record(row.request) : row;
    if (request?.method !== 'tools/call') continue;
    const params = record(request.params);
    if (typeof params?.name !== 'string') continue;
    const id = rpcId(request.id);
    const response = pair ? record(row.response) : id === undefined ? undefined : responses.get(id);
    const result = record(response?.result) ?? response;
    const error = response !== undefined && (Object.hasOwn(response, 'error') || response.isError === true
      || (result !== undefined && (Object.hasOwn(result, 'error') || result.isError === true)));
    yield {
      tool: params.name, args: params.arguments, status: error ? 'error' : 'ok',
      output: result?.content, exit_code: number(result?.exit_code),
    };
  }
}

function documentTrace(document: unknown[] | Row): Trace | undefined {
  if (!Array.isArray(document)) {
    const scopes = array(document.resourceSpans).flatMap((item) => {
      const resource = record(item);
      return [...array(resource?.scopeSpans), ...array(resource?.instrumentationLibrarySpans)];
    });
    const spans = scopes.flatMap((scope) => array(record(scope)?.spans)).map(record)
      .filter((span) => span !== undefined);
    return { format: 'otel', drafts: otelSteps(spans) };
  }
  const rows = document.map(record).filter((row) => row !== undefined);
  if (rows.some((row) => typeof row.name === 'string' && Object.hasOwn(row, 'attributes')
    && Object.hasOwn(row, 'startTimeUnixNano'))) return { format: 'otel', drafts: otelSteps(rows) };
  if (rows.some((row) => row.method === 'tools/call' || rpcPair(row))) {
    return { format: 'mcp', drafts: mcpSteps(rows) };
  }
  if (rows.some((row) => stepName(row, true) !== undefined && stepArgsKey(row, true) !== undefined)) {
    return { format: 'steps-array', drafts: listedSteps(rows, true) };
  }
  return undefined;
}

function finish(trace: Trace | undefined, skippedLines: number[] = [], cut = false): ParseResult {
  if (!trace) return { ok: false, edgeCase: 'unknown-format' };
  const hidden = emptyCounts();
  const steps: Step[] = [];
  for (const draft of trace.drafts) {
    if (steps.length === MAX_STEPS) {
      cut = true;
      break;
    }
    const { output, args: input, ...metadata } = draft;
    const args = input === undefined ? {} : record(input) ?? { value: input };
    const fields = Object.entries({ ...metadata, index: steps.length + 1, args }).filter(([, value]) => value !== undefined);
    const step = redactValue(Object.fromEntries(fields), hidden) as Step;
    const safeOutput = redactOutput(output, hidden);
    if (safeOutput !== undefined) step.output = shortenOutput(safeOutput);
    steps.push(step);
  }
  return { ok: true, format: trace.format, steps, hidden, skippedLines, keptAfterCut: cut ? steps.length : null };
}

function finishSingleJsonl(value: unknown, cut: boolean, keepSteps = !cut): ParseResult {
  const row = record(value);
  return finish(row ? jsonlTrace([row], keepSteps) : undefined, [], cut);
}

function wholeJsonlPrefixLength(bytes: Uint8Array): number {
  const newline = bytes.lastIndexOf(10, MAX_JSONL_BYTES - 1);
  // Each decoded code unit corresponds to one in the original prefix, including the BOM if present.
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(0, newline + 1)).length;
}

function parseJsonl(text: string, bytes: Uint8Array, cut: boolean, firstJson?: { value: unknown }): ParseResult {
  const keptText = cut ? text.slice(0, wholeJsonlPrefixLength(bytes)) : text;
  const rows: Row[] = [];
  const skippedLines: number[] = [];
  let readable = false;
  for (const { content, line } of nonBlankLines(keptText)) {
    const parsed = readJson(content);
    if (!parsed) {
      skippedLines.push(line);
      continue;
    }
    readable = true;
    const row = record(parsed.value);
    if (row) rows.push(row);
  }
  if (!readable) {
    let line = skippedLines[0];
    if (cut && line === undefined) {
      // No nonblank lines fit. Use the first line only to identify the format.
      const first = nonBlankLines(text).next().value;
      const parsed = firstJson ?? (first && readJson(first.content));
      if (parsed) return finishSingleJsonl(parsed.value, true);
      line = first?.line;
    }
    return { ok: false, edgeCase: 'not-json', ...(line === undefined ? {} : { line }) };
  }
  return finish(jsonlTrace(rows), skippedLines, cut);
}

function encodeForLimits(text: string): { bytes: Uint8Array; overJsonLimit: boolean } {
  const encoder = new TextEncoder();
  // A UTF-16 code unit encodes to at most three bytes. Above that bound, cap the probe.
  if (text.length * 3 <= MAX_JSON_BYTES) return { bytes: encoder.encode(text), overJsonLimit: false };
  const limit = text.length > MAX_JSON_BYTES ? MAX_JSONL_BYTES : MAX_JSON_BYTES;
  const buffer = new Uint8Array(limit);
  const { read, written } = encoder.encodeInto(text, buffer);
  return { bytes: buffer.subarray(0, written), overJsonLimit: read < text.length };
}

function parseText(text: string, limited: boolean): ParseResult {
  try {
    if (!text.trim()) {
      return limited ? { ok: false, edgeCase: 'empty' } : finish({ format: 'tracegate-jsonl', drafts: [] });
    }
    if (notText(text)) return { ok: false, edgeCase: 'not-text' };
    const { bytes, overJsonLimit } = limited ? encodeForLimits(text) : { bytes: new Uint8Array(0), overJsonLimit: false };
    const cut = overJsonLimit || bytes.length > MAX_JSONL_BYTES;
    if (overJsonLimit) {
      const lines = nonBlankLines(text);
      const first = lines.next().value;
      // A one-line document still has the document limit.
      if (first?.content.trimStart().startsWith('[') && lines.next().done) {
        return { ok: false, edgeCase: 'too-large-json' };
      }
      const parsed = first && readJson(first.content);
      const row = record(parsed?.value);
      if (!parsed || (row && Object.hasOwn(row, 'resourceSpans') && lines.next().done)) {
        return { ok: false, edgeCase: 'too-large-json' };
      }
      return parseJsonl(text, bytes, cut, parsed);
    } else {
      const parsed = readJson(text);
      const value = parsed?.value;
      const row = record(value);
      if (Array.isArray(value)) return finish(documentTrace(value));
      if (row && Object.hasOwn(row, 'resourceSpans')) return finish(documentTrace(row));
      if (parsed) {
        const keepSteps = !cut || text.trimEnd().length <= wholeJsonlPrefixLength(bytes);
        return finishSingleJsonl(value, cut, keepSteps);
      }
    }
    return parseJsonl(text, bytes, cut);
  } catch {
    // Fail closed if a runtime limit prevents a fully redacted result.
    return { ok: false, edgeCase: 'unknown-format' };
  }
}

export function parseTrace(text: string): ParseResult {
  return parseText(text, true);
}

export function parseGoldenTrace(text: string): ParseResult {
  return parseText(text, false);
}
