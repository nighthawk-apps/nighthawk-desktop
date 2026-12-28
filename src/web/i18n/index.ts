/** Lightweight i18n for Nighthawk desktop (Lit). */
import en from "./locales/en.json" with { type: "json" };
import ja from "./locales/ja.json" with { type: "json" };
import zh from "./locales/zh.json" with { type: "json" };
import zh_Hant from "./locales/zh-Hant.json" with { type: "json" };
import ko from "./locales/ko.json" with { type: "json" };
import id from "./locales/id.json" with { type: "json" };
import es from "./locales/es.json" with { type: "json" };
import pt from "./locales/pt.json" with { type: "json" };
import pt_PT from "./locales/pt-PT.json" with { type: "json" };
import ar from "./locales/ar.json" with { type: "json" };
import bg from "./locales/bg.json" with { type: "json" };
import bn from "./locales/bn.json" with { type: "json" };
import cs from "./locales/cs.json" with { type: "json" };
import da from "./locales/da.json" with { type: "json" };
import de from "./locales/de.json" with { type: "json" };
import el from "./locales/el.json" with { type: "json" };
import fi from "./locales/fi.json" with { type: "json" };
import fr from "./locales/fr.json" with { type: "json" };
import he from "./locales/he.json" with { type: "json" };
import hi from "./locales/hi.json" with { type: "json" };
import is from "./locales/is.json" with { type: "json" };
import it from "./locales/it.json" with { type: "json" };
import kn from "./locales/kn.json" with { type: "json" };
import mr from "./locales/mr.json" with { type: "json" };
import ne from "./locales/ne.json" with { type: "json" };
import nl from "./locales/nl.json" with { type: "json" };
import no from "./locales/no.json" with { type: "json" };
import pa from "./locales/pa.json" with { type: "json" };
import ro from "./locales/ro.json" with { type: "json" };
import ru from "./locales/ru.json" with { type: "json" };
import sa from "./locales/sa.json" with { type: "json" };
import ta from "./locales/ta.json" with { type: "json" };
import te from "./locales/te.json" with { type: "json" };
import th from "./locales/th.json" with { type: "json" };
import ug from "./locales/ug.json" with { type: "json" };
import uk from "./locales/uk.json" with { type: "json" };
import ur from "./locales/ur.json" with { type: "json" };

export type LocaleCode =
  | "en"
  | "ja"
  | "zh"
  | "zh-Hant"
  | "ko"
  | "id"
  | "es"
  | "pt"
  | "pt-PT"
  | "ar"
  | "bg"
  | "bn"
  | "cs"
  | "da"
  | "de"
  | "el"
  | "fi"
  | "fr"
  | "he"
  | "hi"
  | "is"
  | "it"
  | "kn"
  | "mr"
  | "ne"
  | "nl"
  | "no"
  | "pa"
  | "ro"
  | "ru"
  | "sa"
  | "ta"
  | "te"
  | "th"
  | "ug"
  | "uk"
  | "ur";

const catalogs: Record<LocaleCode, Record<string, string>> = {
  en: en as Record<string, string>,
  ja: ja as Record<string, string>,
  zh: zh as Record<string, string>,
  "zh-Hant": zh_Hant as Record<string, string>,
  ko: ko as Record<string, string>,
  id: id as Record<string, string>,
  es: es as Record<string, string>,
  pt: pt as Record<string, string>,
  "pt-PT": pt_PT as Record<string, string>,
  ar: ar as Record<string, string>,
  bg: bg as Record<string, string>,
  bn: bn as Record<string, string>,
  cs: cs as Record<string, string>,
  da: da as Record<string, string>,
  de: de as Record<string, string>,
  el: el as Record<string, string>,
  fi: fi as Record<string, string>,
  fr: fr as Record<string, string>,
  he: he as Record<string, string>,
  hi: hi as Record<string, string>,
  is: is as Record<string, string>,
  it: it as Record<string, string>,
  kn: kn as Record<string, string>,
  mr: mr as Record<string, string>,
  ne: ne as Record<string, string>,
  nl: nl as Record<string, string>,
  no: no as Record<string, string>,
  pa: pa as Record<string, string>,
  ro: ro as Record<string, string>,
  ru: ru as Record<string, string>,
  sa: sa as Record<string, string>,
  ta: ta as Record<string, string>,
  te: te as Record<string, string>,
  th: th as Record<string, string>,
  ug: ug as Record<string, string>,
  uk: uk as Record<string, string>,
  ur: ur as Record<string, string>,
};

const STORAGE_KEY = "nh.locale";

function detectLocale(): LocaleCode {
  try {
    const saved = localStorage.getItem(STORAGE_KEY) as LocaleCode | null;
    if (saved && saved in catalogs) return saved;
  } catch {
    /* ignore */
  }
  const nav = (typeof navigator !== "undefined" ? navigator.language : "en").toLowerCase();
  const map: [string, LocaleCode][] = [
    ["zh-hant", "zh-Hant"],
    ["zh-tw", "zh-Hant"],
    ["zh-hk", "zh-Hant"],
    ["zh-mo", "zh-Hant"],
    ["pt-pt", "pt-PT"],
    ["nb", "no"],
    ["nn", "no"],
    ["iw", "he"],
    ["ja", "ja"],
    ["zh", "zh"],
    ["ko", "ko"],
    ["id", "id"],
    ["es", "es"],
    ["pt", "pt"],
    ["ar", "ar"],
    ["bg", "bg"],
    ["bn", "bn"],
    ["cs", "cs"],
    ["da", "da"],
    ["de", "de"],
    ["el", "el"],
    ["fi", "fi"],
    ["fr", "fr"],
    ["he", "he"],
    ["hi", "hi"],
    ["is", "is"],
    ["it", "it"],
    ["kn", "kn"],
    ["mr", "mr"],
    ["ne", "ne"],
    ["nl", "nl"],
    ["no", "no"],
    ["pa", "pa"],
    ["ro", "ro"],
    ["ru", "ru"],
    ["sa", "sa"],
    ["ta", "ta"],
    ["te", "te"],
    ["th", "th"],
    ["ug", "ug"],
    ["uk", "uk"],
    ["ur", "ur"],
  ];
  for (const [prefix, code] of map) {
    if (nav.startsWith(prefix)) return code;
  }
  return "en";
}

const RTL_LOCALES: ReadonlySet<LocaleCode> = new Set<LocaleCode>(["ar", "he", "ug", "ur"]);

let current: LocaleCode = detectLocale();

export function getLocale(): LocaleCode {
  return current;
}

export function setLocale(code: LocaleCode): void {
  current = code;
  try {
    localStorage.setItem(STORAGE_KEY, code);
  } catch {
    /* ignore */
  }
  if (typeof document !== "undefined") {
    document.documentElement.lang = code === "zh" ? "zh-CN" : code;
    document.documentElement.dir = RTL_LOCALES.has(code) ? "rtl" : "ltr";
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("nh-locale-changed", { detail: code }));
  }
}

/** Translate a key; falls back to English then the key itself. */
export function t(key: string, vars?: Record<string, string | number>): string {
  const cat = catalogs[current] || catalogs.en;
  let s = cat[key] ?? catalogs.en[key] ?? key;
  if (vars) {
    s = s.replace(/\{([A-Za-z0-9_]+)\}/g, (match, k: string) =>
      Object.hasOwn(vars, k) ? String(vars[k]) : match,
    );
  }
  return s;
}

export const supportedLocales: { code: LocaleCode; label: string }[] = [
  { code: "en", label: "English" },
  { code: "ja", label: "日本語" },
  { code: "zh", label: "中文（简体）" },
  { code: "zh-Hant", label: "中文（繁體）" },
  { code: "ko", label: "한국어" },
  { code: "id", label: "Indonesia" },
  { code: "es", label: "Español" },
  { code: "pt", label: "Português (Brasil)" },
  { code: "pt-PT", label: "Português (Portugal)" },
  { code: "ar", label: "العربية" },
  { code: "bg", label: "Български" },
  { code: "bn", label: "বাংলা" },
  { code: "cs", label: "Čeština" },
  { code: "da", label: "Dansk" },
  { code: "de", label: "Deutsch" },
  { code: "el", label: "Ελληνικά" },
  { code: "fi", label: "Suomi" },
  { code: "fr", label: "Français" },
  { code: "he", label: "עברית" },
  { code: "hi", label: "हिन्दी" },
  { code: "is", label: "Íslenska" },
  { code: "it", label: "Italiano" },
  { code: "kn", label: "ಕನ್ನಡ" },
  { code: "mr", label: "मराठी" },
  { code: "ne", label: "नेपाली" },
  { code: "nl", label: "Nederlands" },
  { code: "no", label: "Norsk" },
  { code: "pa", label: "ਪੰਜਾਬੀ" },
  { code: "ro", label: "Română" },
  { code: "ru", label: "Русский" },
  { code: "sa", label: "संस्कृतम्" },
  { code: "ta", label: "தமிழ்" },
  { code: "te", label: "తెలుగు" },
  { code: "th", label: "ไทย" },
  { code: "ug", label: "ئۇيغۇرچە" },
  { code: "uk", label: "Українська" },
  { code: "ur", label: "اردو" },
];

setLocale(current);
