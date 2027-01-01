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
