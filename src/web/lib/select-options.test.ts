import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Lit sets `.value` on a <select> before it makes the options of a list. The browser ignores
// a value without an option and shows the first one: Settings showed the first language for
// everyone. In a list, the option itself says that it is chosen, with `.selected`.
const root = fileURLToPath(new URL("../components", import.meta.url));
let lists = 0;
for (const name of readdirSync(root).filter((n) => n.endsWith(".ts"))) {
  const source = readFileSync(join(root, name), "utf8");
  for (const [select] of source.matchAll(/<select[\s\S]*?<\/select>/g)) {
    if (!select.includes(".map(")) continue;
    lists++;
    const head = select.slice(0, select.indexOf("<option"));
    if (/\s\.value=\$/.test(head) || !select.includes(".selected=${")) {
      throw new Error(`${name}: use .selected on the options of this list:\n${select}`);
    }
  }
}
if (lists < 5) throw new Error(`found only ${lists} lists`);
console.log("select-options tests passed");
