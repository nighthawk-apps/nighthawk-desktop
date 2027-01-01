import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const store = new Map<string, string>();
(globalThis as { document?: { documentElement: { dataset: Record<string, string> } } }).document = {
  documentElement: { dataset: {} },
};
(globalThis as { localStorage?: Storage }).localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => {
    store.set(key, value);
  },
  removeItem: (key: string) => {
    store.delete(key);
  },
  clear: () => store.clear(),
  key: (index: number) => [...store.keys()][index] ?? null,
  get length() {
    return store.size;
  },
};

const { currentTheme, normalizeTheme } = await import("./theme.ts");

for (const name of ["stealth", "light", "paper", "midnight", "cyberpunk", "pro"] as const) {
  if (normalizeTheme(name) !== name) {
    throw new Error(`theme ${name} was not kept`);
  }
}

if (normalizeTheme(null) !== "cyberpunk" || normalizeTheme("nope") !== "cyberpunk") {
  throw new Error("unknown theme must fall back to cyberpunk");
}

if (normalizeTheme("dark") !== "stealth" || normalizeTheme("Dark") !== "stealth") {
  throw new Error('legacy stored theme "dark" must resolve to stealth');
}
if (normalizeTheme(" dark ") !== "stealth") {
  throw new Error('padded legacy stored theme "dark" must resolve to stealth');
}
if (normalizeTheme("light") !== "light") {
  throw new Error("a saved non-dark theme must not be rewritten to stealth");
}

store.set("nighthawk-theme", "dark");
if (currentTheme() !== "stealth" || store.get("nighthawk-theme") !== "stealth") {
  throw new Error('stored "dark" must migrate to stealth without dropping the dark-theme choice');
}
store.set("nighthawk-theme", "midnight");
if (currentTheme() !== "midnight" || store.get("nighthawk-theme") !== "midnight") {
  throw new Error("a saved midnight theme must stay midnight");
}

const localesDir = fileURLToPath(new URL("../i18n/locales/", import.meta.url));
for (const file of readdirSync(localesDir).filter((f) => f.endsWith(".json"))) {
  const table = JSON.parse(readFileSync(join(localesDir, file), "utf8")) as Record<string, string>;
  const label = table["settings.theme_stealth"];
  if (typeof label !== "string" || !label.startsWith("Stealth")) {
    throw new Error(`${file} settings.theme_stealth must name the theme Stealth, got ${JSON.stringify(label)}`);
  }
}

console.log("theme.test.ts ok");
