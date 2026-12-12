import { getLocale, setLocale, supportedLocales, t } from "./index.ts";
import en from "./locales/en.json" with { type: "json" };
import { readdirSync, readFileSync } from "node:fs";

const localesDir = new URL("./locales/", import.meta.url);
const placeholders = (v: string) => (v.match(/\{[A-Za-z0-9_]+\}/g) ?? []).sort().join(",");

// Every locale carries every English key with the same placeholders, so no screen
// silently falls back to English or drops a value.
for (const file of readdirSync(localesDir).filter((f) => f.endsWith(".json") && f !== "en.json")) {
  const table = JSON.parse(readFileSync(new URL(file, localesDir), "utf8")) as Record<string, string>;
  const missing = Object.keys(en).filter((k) => !(k in table));
  if (missing.length) throw new Error(`${file} is missing ${missing.join(", ")}`);
  for (const [k, v] of Object.entries(en as Record<string, string>)) {
    if (placeholders(table[k]) !== placeholders(v)) {
      throw new Error(`${file} ${k}: placeholders ${placeholders(table[k])} != ${placeholders(v)}`);
    }
  }
  const code = file.slice(0, -".json".length);
  if (!supportedLocales.some((l) => l.code === code)) throw new Error(`${code} is not in supportedLocales`);
}

if (supportedLocales.length < 37) {
  throw new Error(`expected at least 37 locales, got ${supportedLocales.length}`);
}

setLocale("en");
if (getLocale() !== "en") throw new Error("setLocale('en') failed");
if (t("nav.wallet") !== "Wallet") throw new Error(`unexpected en nav.wallet: ${t("nav.wallet")}`);
if (t("nonexistent.key") !== "nonexistent.key") {
  throw new Error("missing key should return key itself");
}

setLocale("ja");
if (getLocale() !== "ja") throw new Error("setLocale('ja') failed");
if (!t("nav.settings") || t("nav.settings") === "nav.settings") {
  throw new Error("ja translation missing for nav.settings");
}

setLocale("ar");
if (getLocale() !== "ar") throw new Error("setLocale('ar') failed");
if (!t("nav.chat") || t("nav.chat") === "nav.chat") {
  throw new Error("ar translation missing for nav.chat");
}

setLocale("he");
if (typeof document !== "undefined" && document.documentElement.dir !== "rtl") {
  throw new Error("he should set dir=rtl");
}

// Interpolation works on fallback key string as well
if (t("Hello {name} #{n}", { name: "Nighthawk", n: 3 }) !== "Hello Nighthawk #3") {
  throw new Error("interpolation failed");
}

// Restore English for deterministic post-state
setLocale("en");
console.log("i18n/index.test.ts ok");
