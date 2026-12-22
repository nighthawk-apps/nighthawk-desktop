import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The macOS web view has no JavaScript dialogs: `confirm()` answers false, `prompt()`
// answers null and `alert()` shows nothing. Every question goes through `askConfirm`.
const root = new URL("..", import.meta.url).pathname;
const native = /(?<![\w.])(?:window\.|globalThis\.)?(?:confirm|alert|prompt)\(/;
let scanned = 0;
for (const name of readdirSync(root, { recursive: true, encoding: "utf8" })) {
  if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue;
  scanned++;
  readFileSync(join(root, name), "utf8")
    .split("\n")
    .forEach((line, i) => {
      const code = line.replace(/^\s*(\/\/|\*).*/, "");
      // A class may have a method of this name; it is declared, and called through `this.`.
      if (/^\s*(private |public |override )?(async )?(confirm|alert|prompt)\(/.test(code)) return;
      if (native.test(code)) throw new Error(`${name}:${i + 1} uses a dialog macOS does not have: ${code.trim()}`);
    });
}
if (scanned < 20) throw new Error(`scanned only ${scanned} files`);
console.log("confirm tests passed");
