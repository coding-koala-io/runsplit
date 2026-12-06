import { expect, test } from 'bun:test';

const tokens = await Bun.file(new URL('../../src/web/tokens.css', import.meta.url)).text();

// Section 5 pairs, including the actual foreground alias used by the primary button.
const textPairs = [
  ['ink', 'paper'], ['ink', 'sheet'],
  ['ink-2', 'paper'], ['ink-2', 'sheet'],
  ['blue', 'paper'], ['blue', 'sheet'], ['primary-text', 'blue'],
  ['red', 'paper'], ['red', 'sheet'],
  ['ink', 'red-tint'], ['red', 'red-tint'],
  ['ink', 'blue-tint'], ['blue', 'blue-tint'],
] as const;
const largeTextPairs = [['ink', 'paper'], ['ink', 'sheet']] as const;
const nonTextPairs = [['rule', 'paper'], ['rule', 'sheet']] as const;

function declarations(selector: string) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const block = tokens.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`))?.[1];
  if (!block) throw new Error(`Missing token block for ${selector}.`);
  return Object.fromEntries([...block.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)]
    .map(([, name, value]) => [name, value.trim()]));
}

function luminance(hex: string) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`Expected a six-digit color token, got ${hex}.`);
  const channels = [1, 3, 5].map((offset) => {
    const srgb = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

for (const [theme, overrides] of [
  ['light', {}],
  ['dark', declarations(':root[data-theme="dark"]')],
  ['system dark', declarations(':root:not([data-theme="light"])')],
] as const) {
  test(`P10.2 meets the design token contrast ratios in ${theme}`, () => {
    const palette = { ...declarations(':root'), ...overrides };
    const color = (name: string) => {
      const value = palette[name];
      const alias = value?.match(/^var\(--([\w-]+)\)$/)?.[1];
      return luminance(alias ? palette[alias] : value);
    };
    for (const [pairs, minimum] of [[textPairs, 4.5], [largeTextPairs, 3], [nonTextPairs, 3]] as const) {
      for (const [foreground, background] of pairs) {
        const fg = color(foreground);
        const bg = color(background);
        const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        expect(ratio, `${foreground} on ${background} (${theme})`).toBeGreaterThanOrEqual(minimum);
      }
    }
  });
}
