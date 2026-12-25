import { readFileSync } from "node:fs";

/** Text in the two drawn themes must stay readable: 4.5:1 on every ground it is used on. */

const css = readFileSync(new URL("../styles/theme.css", import.meta.url), "utf8");

function variables(theme: string): Record<string, string> {
  const start = css.indexOf(`\n[data-theme="${theme}"] {`);
  if (start < 0) throw new Error(`no block for ${theme}`);
  const block = css.slice(start, css.indexOf("\n}", start));
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6});/gi)].map((m) => [m[1], m[2]]));
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const GROUNDS = ["moonlit", "charcoal-deep", "charcoal-raised", "elevated", "secondary-fill", "ink-panel"];
const TEXT = [
  "text-header",
  "text-body",
  "text-muted",
  "navigation-muted",
  "accent",
  "accent-muted",
  "dangerous",
  "warning",
  "status-ok",
  "status-warn",
  "status-info",
  "chat-selection-bright",
  "flow-network",
  "flow-decrypt",
  "flow-tree",
  "flow-omr",
];
/** Text on a colored ground. The deeper shade under a filled button is the worst case for its label. */
const PAIRS: Record<string, [string, string][]> = {
  cyberpunk: [["--color-on-accent", "#4AC4E2"]],
  paper: [["--color-on-accent", "#0C718C"]],
};

for (const theme of ["cyberpunk", "paper"]) {
  const v = variables(theme);
  const check = (what: string, ink: string, ground: string) => {
    if (!ink || !ground) throw new Error(`${theme}: ${what} has no color`);
    const ratio = contrast(ink, ground);
    if (ratio < 4.5) throw new Error(`${theme}: ${what} is ${ratio.toFixed(2)}:1, below 4.5:1`);
  };
  for (const ground of GROUNDS) {
    for (const text of TEXT) check(`${text} on ${ground}`, v[`--color-${text}`], v[`--color-${ground}`]);
    for (let i = 0; i < 8; i++) check(`nick ${i} on ${ground}`, v[`--chat-nick-${i}`], v[`--color-${ground}`]);
  }
  check("chat-selection-on", v["--color-chat-selection-on"], v["--color-chat-selection"]);
  check("dangerous-banner-fg", v["--color-dangerous-banner-fg"], v["--color-dangerous-banner-bg"]);
  check("own message", v["--color-text-header"], v["--color-accent-subtle-container"]);
  check("own nick", v["--color-accent"], v["--color-accent-subtle-container"]);
  for (const [ink, ground] of PAIRS[theme]) check(`${ink} on a fill`, v[ink], ground);
}

console.log("theme-contrast.test.ts ok");
