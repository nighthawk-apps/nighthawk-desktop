import { supportedLocales } from "../i18n/index.ts";
import { formatTxTime } from "./tx-time.ts";

const noon = Date.UTC(2026, 11, 23, 12) / 1000;
const english = formatTxTime(noon, "en");
if (!english.includes("2026") || !english.includes("Dec")) throw new Error(`english: ${english}`);
for (const { code } of supportedLocales) {
  if (!formatTxTime(noon, code)) throw new Error(`no date in ${code}`);
}
if (!formatTxTime(noon, "not a locale")) throw new Error("an unknown language must not throw");
for (const unknown of [0, -1, NaN]) {
  if (formatTxTime(unknown, "en") !== "") throw new Error(`unknown time ${unknown} must stay empty`);
}
console.log("tx-time ok");
