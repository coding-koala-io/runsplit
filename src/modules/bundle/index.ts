import { fileURLToPath } from 'node:url';
import { strToU8, zipSync } from 'fflate';
import { evaluate } from '../core/evaluate.ts';
import { diffReport, goldenJsonl } from '../core/report.ts';
import { formatSydney } from '../core/time.ts';
import type { HiddenCounts, RulesConfig, Step } from '../core/types.ts';

const SCRIPT_HEADER = `// check-trace.mjs, made by RunSplit (Coding Koalas Pty Ltd).
// MIT License. Copyright (c) 2026 Coding Koalas Pty Ltd.
// Provided as is, without warranty of any kind. See the full licence at the end of this file.`;

const MIT_LICENCE = `MIT License

Copyright (c) 2026 Coding Koalas Pty Ltd

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

let script: Promise<string> | undefined;

async function buildScript(): Promise<string> {
  try {
    const result = await Bun.build({
      entrypoints: [fileURLToPath(new URL('./check-trace-main.ts', import.meta.url))],
      target: 'node',
      format: 'esm',
      throw: false,
    });
    if (result.success && result.outputs[0]) {
      const code = await result.outputs[0].text();
      return `${SCRIPT_HEADER}\n${code.trimEnd()}\n\n/*\n${MIT_LICENCE}\n*/\n`;
    }
  } catch (cause) {
    throw new Error('bundle-build-failed', { cause });
  }
  throw new Error('bundle-build-failed');
}

export function checkTraceScript(): Promise<string> {
  return script ??= buildScript().catch((error) => {
    script = undefined;
    throw error;
  });
}

export async function makeBundle(input: {
  slug: string;
  date: Date;
  suiteName: string;
  rules: RulesConfig;
  golden: { label: string; createdAt: Date; steps: Step[] };
  candidate: { label: string; createdAt: Date; steps: Step[]; hidden: HiddenCounts };
}): Promise<{ filename: string; bytes: Uint8Array }> {
  const { slug, date, suiteName, rules, golden, candidate } = input;
  const evaluation = evaluate(candidate.steps, golden.steps, rules);
  return {
    filename: `runsplit-${slug}-${formatSydney(date).slice(0, 10)}.zip`,
    bytes: zipSync({
      'golden.trace.jsonl': strToU8(goldenJsonl(golden.steps)),
      'policy.json': strToU8(JSON.stringify(rules, null, 2)),
      'DIFF-REPORT.md': strToU8(diffReport({ suiteName, golden, candidate, evaluation })),
      'check-trace.mjs': strToU8(await checkTraceScript()),
    }),
  };
}
