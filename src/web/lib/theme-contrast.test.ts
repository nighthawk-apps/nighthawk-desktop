import { readFileSync } from "node:fs";

/** Text across all six themes must stay readable: 4.5:1 on every ground it is used on. */

const css = readFileSync(new URL("../styles/theme.css", import.meta.url), "utf8");

function parseBlock(marker: string): Record<string, string> {
  const start = css.indexOf(marker);
  if (start < 0) throw new Error(`no block for ${marker}`);
  const block = css.slice(start, css.indexOf("\n}", start));
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6});/gi)].map((m) => [m[1], m[2]]));
}

const ROOT = parseBlock(":root {");

function variables(theme: string): Record<string, string> {
  if (theme === "stealth") return { ...ROOT };
  return { ...ROOT, ...parseBlock(`\n[data-theme="${theme}"] {`) };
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

function blend(fg: string, bg: string, alpha: number): string {
  return (
    "#" +
    [1, 3, 5]
      .map((i) =>
        Math.round(parseInt(fg.slice(i, i + 2), 16) * alpha + parseInt(bg.slice(i, i + 2), 16) * (1 - alpha))
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

const GROUNDS = [
  "moonlit",
  "charcoal-deep",
  "charcoal-raised",
  "elevated",
  "secondary-fill",
  "secondary-fill-highlight",
  "ink-panel",
  "ink-panel-lift",
  "callout-fill",
];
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
  "flow-network",
  "flow-decrypt",
  "flow-tree",
  "flow-omr",
];

for (const theme of ["stealth", "light", "midnight", "pro", "cyberpunk", "paper"]) {
  const v = variables(theme);
  const check = (what: string, ink: string, ground: string) => {
    if (!ink || !ground) throw new Error(`${theme}: ${what} has no color`);
    const ratio = contrast(ink, ground);
    if (ratio < 4.5) throw new Error(`${theme}: ${what} is ${ratio.toFixed(2)}:1, below 4.5:1`);
  };
  for (const ground of GROUNDS) {
    for (const text of TEXT) check(`${text} on ${ground}`, v[`--color-${text}`], v[`--color-${ground}`]);
    if (theme === "cyberpunk" || theme === "paper") {
      check(`chat-selection-bright on ${ground}`, v["--color-chat-selection-bright"], v[`--color-${ground}`]);
    }
    for (let i = 0; i < 8; i++) check(`nick ${i} on ${ground}`, v[`--chat-nick-${i}`], v[`--color-${ground}`]);
  }
  if (v["--color-chat-selection-on"] && v["--color-chat-selection"]) {
    check("chat-selection-on", v["--color-chat-selection-on"], v["--color-chat-selection"]);
  }
  check("dangerous-banner-fg", v["--color-dangerous-banner-fg"], v["--color-dangerous-banner-bg"]);
  check("own message", v["--color-text-header"], v["--color-accent-subtle-container"]);
  check("own nick", v["--color-accent"], v["--color-accent-subtle-container"]);
  check("dangerous on subtle container", v["--color-dangerous"], v["--color-accent-subtle-container"]);
  check("on-accent on accent-pressed", v["--color-on-accent"], v["--color-accent-pressed"]);
  if (theme === "paper") {
    // Worst pixel (#11181a) of pencil-street.webp blended at --art-street-faint (0.08) over #F4F1EA.
    const worstGround = blend("#11181a", v["--color-moonlit"], 0.08);
    for (const text of ["status-ok", "dangerous", "warning", "accent", "text-muted"]) {
      check(`${text} on paper faint-street worst pixel`, v[`--color-${text}`], worstGround);
    }
  }
}

console.log("theme-contrast.test.ts ok");
