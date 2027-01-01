import { readFileSync } from "node:fs";
import { chatRequestDialogTabTarget } from "./chat-request-dialog.ts";

function fail(message: string): never {
  throw new Error(message);
}

// Four controls: amount, memo, Cancel, Post request.
const n = 4;
if (chatRequestDialogTabTarget(n, n - 1, false) !== 0) fail("Tab on the last control must wrap to the first");
if (chatRequestDialogTabTarget(n, 0, true) !== n - 1) fail("Shift+Tab on the first control must wrap to the last");
if (chatRequestDialogTabTarget(n, 1, false) !== null) fail("Tab in the middle must keep the browser order");
if (chatRequestDialogTabTarget(n, 1, true) !== null) fail("Shift+Tab in the middle must keep the browser order");
if (chatRequestDialogTabTarget(n, -1, false) !== 0) fail("Tab from the dialog itself must enter the first control");
if (chatRequestDialogTabTarget(n, -1, true) !== n - 1) fail("Shift+Tab from the dialog itself must enter the last control");
if (chatRequestDialogTabTarget(0, -1, false) !== -1) fail("A dialog with no controls keeps focus on itself");

const chat = readFileSync(new URL("../components/chat-screen.ts", import.meta.url), "utf8");
if (!chat.includes("@keydown=${(e: KeyboardEvent) => {\n                  this.onRequestModalTab(e);")) {
  fail("request dialog must trap Tab");
}
if (!chat.includes("if (opener?.isConnected) opener.focus();")) {
  fail("closing the request dialog must restore focus to the opener");
}
if (!chat.includes("this.requestModalOpener =")) {
  fail("opening the request dialog must remember the opener");
}

console.log("chat-request-dialog tests passed");
