import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setLocale, t } from "../i18n/index.ts";
import {
  parseNighthawkContactInput,
  UNSIGNED_CONTACT_URI_ERROR_KEY,
} from "./dm-contacts.ts";
import {
  CHAT_REQUEST_DIALOG_TITLE_ID,
  chatRequestDialogDismissesOnKey,
} from "./chat-request-dialog.ts";
import en from "../i18n/locales/en.json" with { type: "json" };

const webRoot = fileURLToPath(new URL("..", import.meta.url));
const read = (rel: string) => readFileSync(join(webRoot, rel), "utf8");

const REQUIRED_KEYS = [
  "chat.reserved_wallet_frame",
  "chat.cmd_nick_usage",
  "chat.cmd_nick_set",
  "chat.cmd_join_usage",
  "chat.cmd_joined",
  "chat.cmd_left",
  "chat.cmd_me_usage",
  "chat.cmd_msg_usage",
  "chat.cmd_whoami",
  "chat.cmd_whoami_unnamed",
  "chat.cmd_channels",
  "chat.cmd_help",
  "chat.cmd_unknown",
  "chat.unsigned_contact_uri",
  "wallet.qr_alt",
  "wallet.mint_amount_placeholder",
  "flow.now",
] as const;

if (!chatRequestDialogDismissesOnKey("Escape")) {
  throw new Error("Escape must dismiss the chat request dialog");
}
if (chatRequestDialogDismissesOnKey("Enter") || chatRequestDialogDismissesOnKey("Esc")) {
  throw new Error("only Escape dismisses the chat request dialog");
}

const chatScreen = read("components/chat-screen.ts");
if (!chatScreen.includes('role="dialog"')) {
  throw new Error("chat request modal must set role=dialog");
}
if (!chatScreen.includes('aria-modal="true"')) {
  throw new Error("chat request modal must set aria-modal=true");
}
if (!chatScreen.includes("aria-labelledby=${CHAT_REQUEST_DIALOG_TITLE_ID}")) {
  throw new Error("chat request modal must set aria-labelledby to the title id");
}
if (!chatScreen.includes(`id=\${CHAT_REQUEST_DIALOG_TITLE_ID}`)) {
  throw new Error("chat request modal title must carry the labelledby id");
}
if (!chatScreen.includes("chatRequestDialogDismissesOnKey")) {
  throw new Error("chat request modal must close on Escape");
}
if (!chatScreen.includes("this.showRequestModal = false")) {
  throw new Error("Escape handling must close the chat request modal");
}
if (CHAT_REQUEST_DIALOG_TITLE_ID !== "chat-request-dialog-title") {
  throw new Error(`unexpected dialog title id ${CHAT_REQUEST_DIALOG_TITLE_ID}`);
}

const hardcodedChat = [
  "Reserved wallet frame prefix cannot be sent manually",
  "Usage: /nick <name>",
  "Your nickname is now:",
  "Usage: /join <#channel>",
  "Joined channel:",
  "Left channel:",
  "Usage: /me <action>",
  "Usage: /msg <target> <message>",
  "You are ${this.nick",
  "Unknown command '",
  "Available DarkIRC commands:",
];
for (const snippet of hardcodedChat) {
  if (chatScreen.includes(snippet)) {
    throw new Error(`chat-screen.ts still hardcodes English: ${snippet}`);
  }
}
for (const key of REQUIRED_KEYS.filter((k) => k.startsWith("chat.cmd_") || k === "chat.reserved_wallet_frame")) {
  if (!chatScreen.includes(`t("${key}"`)) {
    throw new Error(`chat-screen.ts must localize via t("${key}")`);
  }
}

const dmContacts = read("lib/dm-contacts.ts");
if (dmContacts.includes("Unsigned nighthawk://contact?")) {
  throw new Error("dm-contacts.ts still hardcodes the unsigned-card rejection");
}
if (!dmContacts.includes("UNSIGNED_CONTACT_URI_ERROR_KEY") || !dmContacts.includes("t(UNSIGNED_CONTACT_URI_ERROR_KEY)")) {
  throw new Error("dm-contacts.ts must throw the localized unsigned-card error");
}

const walletScreen = read("components/wallet-screen.ts");
if (walletScreen.includes('alt="QR"') || walletScreen.includes('placeholder="e.g. 100"')) {
  throw new Error("wallet-screen.ts still hardcodes QR alt text or mint placeholder");
}
if (!walletScreen.includes('t("wallet.qr_alt")') || !walletScreen.includes('t("wallet.mint_amount_placeholder")')) {
  throw new Error("wallet-screen.ts must localize QR alt text and mint placeholder");
}

const flowWave = read("components/flow-sync-wave.ts");
if (flowWave.includes('fillText("now"')) {
  throw new Error('flow-sync-wave.ts still hardcodes the "now" label');
}
if (!flowWave.includes('t("flow.now")')) {
  throw new Error("flow-sync-wave.ts must localize the now label");
}

const catalogsDir = join(webRoot, "i18n/locales");
const enTable = en as Record<string, string>;
for (const key of REQUIRED_KEYS) {
  if (typeof enTable[key] !== "string" || !enTable[key].trim()) {
    throw new Error(`en.json missing i18n key ${key}`);
  }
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
if (t("chat.reserved_wallet_frame") !== enTable["chat.reserved_wallet_frame"]) {
  throw new Error("t(chat.reserved_wallet_frame) must return the English catalog string");
}
if (t("flow.now") !== "now") {
  throw new Error(`unexpected en flow.now: ${t("flow.now")}`);
}
if (t("wallet.qr_alt") === "QR" || t("wallet.qr_alt") === "wallet.qr_alt") {
  throw new Error("wallet.qr_alt must be a descriptive localized label");
}

let unsignedMessage = "";
try {
  parseNighthawkContactInput("nighthawk://contact?nick=Alice&dm=PkAliceIos111&dr=1");
} catch (e) {
  unsignedMessage = e instanceof Error ? e.message : "";
}
if (unsignedMessage !== t(UNSIGNED_CONTACT_URI_ERROR_KEY)) {
  throw new Error(`unsigned contact rejection must use i18n, got ${JSON.stringify(unsignedMessage)}`);
}
if (!unsignedMessage.includes("nighthawk://card?")) {
  throw new Error("unsigned contact rejection must still name the signed card scheme");
}

setLocale("ja");
if (t("flow.now") === "now" || t("flow.now") === "flow.now") {
  throw new Error("ja flow.now must be translated");
}
if (t(UNSIGNED_CONTACT_URI_ERROR_KEY) === UNSIGNED_CONTACT_URI_ERROR_KEY) {
  throw new Error("ja unsigned-card rejection must resolve");
}

setLocale("en");
console.log("a11y-i18n.test.ts ok");
