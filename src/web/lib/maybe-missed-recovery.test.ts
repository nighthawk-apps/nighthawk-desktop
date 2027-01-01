import { readFileSync } from "node:fs";
import { recoverMaybeMissedNotice } from "./maybe-missed-recovery.ts";

function fail(message: string): never {
  throw new Error(message);
}

{
  let disabled = 0;
  let rescanned = 0;
  const result = await recoverMaybeMissedNotice({
    confirmSwitch: async () => false,
    disableUnifomrV4: async () => {
      disabled++;
    },
    rescan: async () => {
      rescanned++;
    },
  });
  if (result !== "cancelled") fail(`cancel should stay cancelled, got ${result}`);
  if (disabled !== 0) fail("cancel must not turn UnifOMR v4 off");
  if (rescanned !== 0) fail("cancel must not rescan");
}

{
  const order: string[] = [];
  const result = await recoverMaybeMissedNotice({
    confirmSwitch: async () => {
      order.push("confirm");
      return true;
    },
    disableUnifomrV4: async () => {
      order.push("disable");
    },
    rescan: async () => {
      order.push("rescan");
    },
  });
  if (result !== "recovered") fail(`confirmed recovery should finish, got ${result}`);
  if (order.join(",") !== "confirm,disable,rescan") {
    fail(`confirmed recovery order was ${order.join(",")}`);
  }
}

const chatScreen = readFileSync(new URL("../components/chat-screen.ts", import.meta.url), "utf8");
const start = chatScreen.indexOf("private async recoverMaybeMissedNotice");
const end = chatScreen.indexOf("private async forgetThread");
if (start < 0 || end < 0 || end <= start) fail("recoverMaybeMissedNotice is missing from chat-screen.ts");
const method = chatScreen.slice(start, end);
if (!method.includes("askConfirm")) {
  fail("MaybeMissed recovery must ask the user before disabling UnifOMR v4");
}
if (!method.includes("recoverMaybeMissedWithConfirm")) {
  fail("MaybeMissed recovery must go through the confirm-then-disable helper");
}
const confirmAt = method.indexOf("askConfirm");
const disableAt = method.indexOf("setUnifomrV4Enabled(false)");
if (disableAt < 0) fail("MaybeMissed recovery still turns UnifOMR v4 off after confirm");
if (confirmAt < 0 || confirmAt > disableAt) {
  fail("askConfirm must run before setUnifomrV4Enabled(false)");
}

console.log("maybe-missed-recovery tests passed");

// The confirm dialog must describe the rescan and must not claim UnifOMR v4 is
// paused, because MaybeMissed recovery is offered whether or not it is paused.
if (!method.includes('t("wallet.omr_rescan_confirm")')) {
  fail("MaybeMissed recovery confirm must use wallet.omr_rescan_confirm");
}
if (method.includes('t("wallet.omr_paused")')) {
  fail("MaybeMissed recovery confirm must not reuse the paused message");
}
{
  const { readdirSync } = await import("node:fs");
  const dir = new URL("../i18n/locales/", import.meta.url);
  const locales = readdirSync(dir).filter((f) => f.endsWith(".json"));
  if (locales.length < 37) fail(`expected all locale files, found ${locales.length}`);
  const en0 = (JSON.parse(readFileSync(new URL("en.json", dir), "utf8")) as Record<string, string>)["wallet.omr_rescan_confirm"];
  for (const file of locales) {
    const table = JSON.parse(readFileSync(new URL(file, dir), "utf8")) as Record<string, string>;
    const text = table["wallet.omr_rescan_confirm"];
    if (!text) fail(`${file} is missing wallet.omr_rescan_confirm`);
    if (file !== "en.json" && text === en0) fail(`${file} rescan confirm is still English`);
    if (text === table["wallet.omr_paused"]) fail(`${file} rescan confirm repeats the paused message`);
  }
  const en = JSON.parse(readFileSync(new URL("en.json", dir), "utf8")) as Record<string, string>;
  if (!/rescan/i.test(en["wallet.omr_rescan_confirm"])) fail("en rescan confirm must mention the rescan");
  if (/paused/i.test(en["wallet.omr_rescan_confirm"])) fail("en rescan confirm must not say paused");
}
