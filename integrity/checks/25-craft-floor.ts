// Craft floor (Variant D). Fails on:
// 1. any emoji or dingbat character (Unicode Extended_Pictographic, or the Dingbats block U+2700 to U+27BF)
//    in a text file under src/ (rule UI-1);
// 2. a colour written as a value (# hex, rgb(), rgba(), hsl(), hsla()) in a style, page or code file under src/
//    outside the one token stylesheet, TOKEN_FILE (rule TOKENS-1);
// 3. a missing DESIGN.md or integrity/product/actor-contexts.md.
// With no src/ folder yet, parts 1 and 2 pass with zero findings.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  boundFailures, emit, failure, issue, readInput, success, type CommandInput, type FailureDetail, type Result,
} from "../lib/result.mjs";

// The one file allowed to hold colour values (the tokens from DESIGN.md section 5).
export const TOKEN_FILE = "src/web/tokens.css";
// Files where CSS variables cannot work. Add a path here only with a reason beside it.
const COLOUR_EXCEPTIONS: readonly string[] = [];
// Text files scanned for emoji and dingbats. Font licence texts (src/web/fonts/OFL-*.txt) are third-party
// legal text, not product copy, and are left out by extension.
const TEXT = /\.(css|html|svg|ts|tsx|js|mjs|cjs|json|md)$/;
// Files scanned for colour values.
const STYLED = /\.(css|html|svg|ts|tsx|js|mjs|cjs)$/;
const PICTOGRAPHIC = /[\p{Extended_Pictographic}\u{2700}-\u{27BF}]/gu;
const COLOUR = /(?<![\w&#])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])|\b(?:rgba?|hsla?)\(/g;
const REQUIRED_FILES = ["DESIGN.md", "integrity/product/actor-contexts.md"];

const codePoint = (character: string): string =>
  `U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;

export function findPictographs(file: string, text: string): FailureDetail[] {
  return text.split("\n").flatMap((line, index) =>
    [...line.matchAll(PICTOGRAPHIC)].map((match) => ({
      id: `craft-floor:emoji:${file}:${index + 1}:${codePoint(match[0])}`,
      title: "Emoji or dingbat character in a source file.",
      file,
      line: index + 1,
      reason: `${file}:${index + 1} contains ${codePoint(match[0])}; use words instead (rule UI-1).`,
    })));
}

export function findColours(file: string, text: string): FailureDetail[] {
  return text.split("\n").flatMap((line, index) =>
    [...line.matchAll(COLOUR)].map((match) => ({
      id: `craft-floor:colour:${file}:${index + 1}:${match[0]}`,
      title: "Colour written as a value outside the token stylesheet.",
      file,
      line: index + 1,
      reason: `${file}:${index + 1} writes ${match[0]}; use a variable from ${TOKEN_FILE} (rule TOKENS-1).`,
    })));
}

function check(input: CommandInput): Result<unknown> {
  if (input.phase !== "check")
    return failure(issue("invalid_phase", "Craft-floor check only accepts check.", "phase",
      "Use check for this command."));
  const failures: FailureDetail[] = REQUIRED_FILES
    .filter((file) => !existsSync(join(input.workspace, file)))
    .map((file) => ({
      id: `craft-floor:missing:${file}`,
      title: "Required design record is missing.",
      file,
      reason: `${file} must stay in the repository (Variant D craft floor).`,
    }));
  if (existsSync(join(input.workspace, "src"))) {
    const files = [...new Bun.Glob("src/**/*").scanSync({ cwd: input.workspace })]
      .map((file) => file.replaceAll("\\", "/")).filter((file) => TEXT.test(file)).sort();
    for (const file of files) {
      const text = readFileSync(join(input.workspace, file), "utf8");
      failures.push(...findPictographs(file, text));
      if (STYLED.test(file) && file !== TOKEN_FILE && !COLOUR_EXCEPTIONS.includes(file))
        failures.push(...findColours(file, text));
    }
  }
  return failures.length
    ? failure(issue("craft-floor-failed", `${failures.length} craft-floor finding(s).`,
      failures[0].file ?? null, "Fix each named finding: words instead of emoji, token variables instead of colours."),
      [], boundFailures(failures, input.failureCap))
    : success({});
}

if (import.meta.main) {
  const input = readInput();
  let result: Result<unknown>;
  try {
    result = input.ok ? check(input.data) : input;
  } catch (error) {
    result = failure(issue("craft-floor-setup-error", error instanceof Error ? error.message : String(error),
      "src", "Check that the source files are readable."));
  }
  emit(result);
}
