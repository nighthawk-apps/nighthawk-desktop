import { getLocale, setLocale, supportedLocales, t } from "./index.ts";
import en from "./locales/en.json" with { type: "json" };
import { readdirSync, readFileSync } from "node:fs";

const localesDir = new URL("./locales/", import.meta.url);
const placeholders = (v: string) => (v.match(/\{[A-Za-z0-9_]+\}/g) ?? []).sort().join(",");

const NON_LATIN_LOCALES = new Set([
  "ar", "bg", "bn", "el", "he", "hi", "ja", "kn", "ko", "mr",
  "ne", "pa", "ru", "sa", "ta", "te", "th", "ug", "uk", "ur",
  "zh", "zh-Hant",
]);
// Short technical/brand tokens that legitimately stay in Latin script across locales.
const TECHNICAL_ALLOW_KEYS = new Set([
  "app.name",
  "common.dash",
  "common.ok",
  "dao.days_hours",
  "dao.id",
  "dao.id_label",
  "dao.governance_id_label",
  "mine.stratum_label",
  "network.mainnet",
  "network.testnet",
  "onboarding.testnet_label",
  "settings.arti_status",
  "settings.lwd_url",
  "wallet.token_default",
  "chat.nighthawk_id",
]);
const COGNATE_KEYS = new Set([
  "chat.direct_e2e",
  "flow.notes_rate",
  "settings.transport_direct",
  "settings.start_arti",
  "settings.stop_arti",
  "wallet.alias_optional",
  "dao.block",
]);
const wordCount = (v: string) => (v.match(/[A-Za-z]{2,}/g) ?? []).length;
const normalize = (v: string) => v.replace(/[….!?:·]+$/g, "").trim().toLowerCase();

// Check en.json itself for empty strings or stale UnifOMR v1/v2/v3 labels.
for (const [k, v] of Object.entries(en as Record<string, string>)) {
  if (typeof v !== "string" || !v.trim()) {
    throw new Error(`en.json ${k}: empty string`);
  }
  if (/UnifOMR v[123]\b/.test(v)) {
    throw new Error(`en.json ${k}: stale UnifOMR version reference`);
  }
}

// Every locale carries every English key with the same placeholders, no extra
// dead keys, and no untranslated English strings left behind.
for (const file of readdirSync(localesDir).filter((f) => f.endsWith(".json") && f !== "en.json")) {
  const code = file.slice(0, -".json".length);
  const table = JSON.parse(readFileSync(new URL(file, localesDir), "utf8")) as Record<string, string>;
  const missing = Object.keys(en).filter((k) => !(k in table));
  if (missing.length) throw new Error(`${file} is missing ${missing.join(", ")}`);
  const extra = Object.keys(table).filter((k) => !(k in en));
  if (extra.length) throw new Error(`${file} has extra keys ${extra.join(", ")}`);
  for (const [k, v] of Object.entries(en as Record<string, string>)) {
    const tv = table[k];
    if (typeof tv !== "string" || !tv.trim()) {
      throw new Error(`${file} ${k}: empty translation`);
    }
    if (placeholders(tv) !== placeholders(v)) {
      throw new Error(`${file} ${k}: placeholders ${placeholders(tv)} != ${placeholders(v)}`);
    }
    for (const brand of ["Nighthawk", "DarkFi", "UnifOMR v4", "NHID"]) {
      if (v.includes(brand) && !tv.includes(brand)) throw new Error(`${file} ${k}: no "${brand}" in (${tv})`);
    }
    if (tv.includes("nighthawk") && !v.includes("nighthawk")) {
      throw new Error(`${file} ${k}: brand in small letters (${tv})`);
    }
    if (/UnifOMR v[123]\b/.test(tv)) {
      throw new Error(`${file} ${k}: stale UnifOMR version reference`);
    }
    const normMatch = normalize(tv) === normalize(v);
    if (normMatch && !TECHNICAL_ALLOW_KEYS.has(k) && !COGNATE_KEYS.has(k)) {
      if (wordCount(v) >= 3) {
        throw new Error(`${file} ${k}: appears untranslated from English (${v})`);
      }
      if (NON_LATIN_LOCALES.has(code) && wordCount(v) >= 1 && !/^(DAO|DEX|DRK|PIN|QR|TLS|URL|Tor|Nym|Arti|SOCKS5|RandomX|Stratum|Nighthawk|DarkFi|UnifOMR|Cyberpunk|Paper|Dark|Retro|Stealth|drk)$/i.test(normalize(v))) {
        throw new Error(`${file} ${k}: non-Latin locale left English token (${tv})`);
      }
    }
  }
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

// Node has no document: stand one in so the direction is really checked.
const page = { documentElement: { lang: "", dir: "" } };
const direction = () => page.documentElement.dir;
(globalThis as { document?: unknown }).document = page;
for (const rtl of ["ar", "he", "ug", "ur"]) {
  setLocale(rtl as "ar" | "he" | "ug" | "ur");
  if (direction() !== "rtl") throw new Error(`${rtl} should set dir=rtl`);
}
setLocale("de");
if (direction() !== "ltr") throw new Error("de should set dir=ltr");
delete (globalThis as { document?: unknown }).document;

// Interpolation works on fallback key string and never interprets `$` or nested `{var}` in values.
if (t("Hello {name} #{n}", { name: "Nighthawk", n: 3 }) !== "Hello Nighthawk #3") {
  throw new Error("interpolation failed");
}
if (t("Hi {name} #{n}", { name: "a$&$$b{n}", n: 7 }) !== "Hi a$&$$b{n} #7") {
  throw new Error("interpolation must be single-pass and $-safe");
}

// Restore English for deterministic post-state
setLocale("en");
console.log("i18n/index.test.ts ok");
