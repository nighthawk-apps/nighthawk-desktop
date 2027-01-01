import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setLocale, t } from "../i18n/index.ts";
import en from "../i18n/locales/en.json" with { type: "json" };

const webRoot = fileURLToPath(new URL("..", import.meta.url));
const read = (rel: string) => readFileSync(join(webRoot, rel), "utf8");

const REQUIRED_KEYS = [
  "chat.nighthawk_id",
  "chat.copy_nighthawk_id",
  "chat.nighthawk_id_copied",
  "chat.calls_mobile_only",
  "settings.about_legal_header",
  "settings.about_legal_info",
  "sync.poll_failed",
  "mine.threads_save_failed",
] as const;

const mainApp = read("components/main-app.ts");
if (mainApp.includes("ignore transient background sync poll errors")) {
  throw new Error("main-app.ts still swallows background sync poll errors");
}
if (!mainApp.includes("recordSyncPollFailure") || !mainApp.includes("recordSyncPollSuccess")) {
  throw new Error("main-app.ts must track consecutive background sync poll failures");
}
if (!mainApp.includes('t("sync.poll_failed")')) {
  throw new Error("main-app.ts must surface a localized sync poll error");
}
if (!mainApp.includes("console.warn")) {
  throw new Error("main-app.ts must log persistent background sync poll errors");
}

const mineScreen = read("components/mine-screen.ts");
if (/persistThreads\(\)[\s\S]*?catch\s*\{\s*\/\* ignore \*\//.test(mineScreen)) {
  throw new Error("mine-screen.ts still swallows setPrefs failures");
}
if (!mineScreen.includes("applyMineThreadsSave")) {
  throw new Error("mine-screen.ts must revert thread UI state on setPrefs failure");
}
if (!mineScreen.includes("createMineThreadsPersister") || !mineScreen.includes("noteChange")) {
  throw new Error("mine-screen.ts must serialize miner thread saves and ignore superseded completions");
}
if (!mineScreen.includes('t("mine.threads_save_failed")')) {
  throw new Error("mine-screen.ts must show a localized miner thread save error");
}

const chatScreen = read("components/chat-screen.ts");
if (!chatScreen.includes("card.nhid") || !chatScreen.includes("contactNhid")) {
  throw new Error("chat-screen.ts must keep the nhid from dmMyContactCard");
}
if (!chatScreen.includes('t("chat.nighthawk_id")')) {
  throw new Error("chat identity panel must label the Nighthawk ID");
}
if (!chatScreen.includes('t("chat.copy_nighthawk_id")')) {
  throw new Error("chat identity panel must offer Copy Nighthawk ID");
}
if (!chatScreen.includes("this.contactNhid") || !chatScreen.includes("copyNighthawkId")) {
  throw new Error("chat identity panel must display and copy the nhid1 value");
}

const settingsScreen = read("components/settings-screen.ts");
if (!settingsScreen.includes('t("settings.about_legal_header")')) {
  throw new Error("desktop About must show the Legal header");
}
if (!settingsScreen.includes('t("settings.about_legal_info")')) {
  throw new Error("desktop About must show the own-risk disclosure");
}
if (!settingsScreen.includes('t("chat.nighthawk_id")') || !settingsScreen.includes('t("chat.copy_nighthawk_id")')) {
  throw new Error("Chat settings must show Nighthawk ID with a copy action");
}
if (!settingsScreen.includes("dmMyContactCard")) {
  throw new Error("Chat settings must load nhid from dmMyContactCard");
}
if (!settingsScreen.includes('t("chat.calls_mobile_only")')) {
  throw new Error("Chat settings must note that 1:1 calls are available on Nighthawk Android and iOS");
}

const walletScreen = read("components/wallet-screen.ts");
const sendAt = walletScreen.indexOf('openTransfer("send")');
const receiveAt = walletScreen.indexOf('openTransfer("receive")');
const requestAt = walletScreen.indexOf('openTransfer("request")');
if (!(sendAt >= 0 && sendAt < receiveAt && receiveAt < requestAt)) {
  throw new Error("Wallet primary actions must be Send, Receive, Request");
}

const appScopeBackup =
  settingsScreen.includes('this.scope !== "app"') &&
  settingsScreen.includes("renderBackupCard") &&
  settingsScreen.includes("this.doBackup");
if (!appScopeBackup) {
  throw new Error("Settings must expose the same seed backup flow used by Wallet → More");
}
if (settingsScreen.includes('@click=${this.openWalletMore}>${t("settings.show_seed_backup")}')) {
  throw new Error("Settings seed backup must open the reveal flow, not only jump to Wallet → More");
}

const catalogsDir = join(webRoot, "i18n/locales");
const enTable = en as Record<string, string>;
for (const key of REQUIRED_KEYS) {
  if (typeof enTable[key] !== "string" || !enTable[key].trim()) {
    throw new Error(`en.json missing i18n key ${key}`);
  }
}
if (!enTable["settings.about_legal_info"].includes("own risk")) {
  throw new Error("en about legal info must include the own-risk disclosure");
}
if (enTable["chat.copy_nighthawk_id"] !== "Copy Nighthawk ID") {
  throw new Error("en copy Nighthawk ID label mismatch");
}
if (enTable["chat.calls_mobile_only"] !== "1:1 voice and video calls are available on Nighthawk Android and iOS.") {
  throw new Error("en chat.calls_mobile_only must name Nighthawk Android and iOS");
}

for (const file of readdirSync(catalogsDir).filter((f) => f.endsWith(".json"))) {
  const table = JSON.parse(readFileSync(join(catalogsDir, file), "utf8")) as Record<string, string>;
  for (const key of REQUIRED_KEYS) {
    if (typeof table[key] !== "string" || !table[key].trim()) {
      throw new Error(`${file} missing i18n key ${key}`);
    }
  }
}

setLocale("en");
if (t("chat.nighthawk_id") !== "Nighthawk ID") {
  throw new Error(`unexpected en chat.nighthawk_id: ${t("chat.nighthawk_id")}`);
}
if (t("settings.about_legal_header") !== "Legal") {
  throw new Error(`unexpected en settings.about_legal_header: ${t("settings.about_legal_header")}`);
}

setLocale("ja");
if (t("settings.about_legal_header") === "Legal" || t("settings.about_legal_header") === "settings.about_legal_header") {
  throw new Error("ja Legal header must be translated");
}
if (t("chat.copy_nighthawk_id") === "Copy Nighthawk ID") {
  throw new Error("ja Copy Nighthawk ID must be translated");
}
if (t("chat.calls_mobile_only") === enTable["chat.calls_mobile_only"] || t("chat.calls_mobile_only") === "chat.calls_mobile_only") {
  throw new Error("ja chat.calls_mobile_only must be translated");
}
if (!t("chat.calls_mobile_only").includes("Nighthawk")) {
  throw new Error("ja chat.calls_mobile_only must keep the Nighthawk brand name");
}

// About must name the licence the repository actually ships.
{
  const license = readFileSync(join(webRoot, "../../LICENSE"), "utf8");
  if (!license.includes("GNU AFFERO GENERAL PUBLIC LICENSE")) {
    throw new Error("LICENSE is not the GNU Affero General Public License; update the About legal text");
  }
  for (const file of readdirSync(catalogsDir).filter((f) => f.endsWith(".json"))) {
    const table = JSON.parse(readFileSync(join(catalogsDir, file), "utf8")) as Record<string, string>;
    const legal = table["settings.about_legal_info"] ?? "";
    if (!legal.includes("AGPL-3.0")) {
      throw new Error(`${file} settings.about_legal_info must name the AGPL-3.0 licence`);
    }
    if (/\bMIT\b/.test(legal)) {
      throw new Error(`${file} settings.about_legal_info still names the MIT licence`);
    }
  }
}

setLocale("en");
console.log("g005-ux.test.ts ok");
