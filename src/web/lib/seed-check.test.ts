import { readFileSync } from "node:fs";
import {
  DARKFI_MNEMONIC_WORD_COUNT,
  firstWrongWord,
  isDarkfiMnemonicWordCount,
  pickWordNumbers,
  splitMnemonicWords,
} from "./seed-check.ts";

function eq(actual: unknown, expected: unknown, label: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`);
  }
}

eq(pickWordNumbers(22, () => 0), [1, 2, 3], "lowest draws");
eq(pickWordNumbers(22, () => 0.999999), [20, 21, 22], "highest draws");
eq(pickWordNumbers(2, () => 0.5), [1, 2], "fewer words than asked");
for (let i = 0; i < 200; i++) {
  const asked = pickWordNumbers(22);
  eq(new Set(asked).size, 3, "three different words");
  eq(asked.every((n) => n >= 1 && n <= 22), true, "numbers of real words");
}

const words = ["alpha", "bravo", "charlie", "delta"];
eq(firstWrongWord(words, [1, 3, 4], { 1: "alpha", 3: " Charlie ", 4: "delta" }), null, "all right");
eq(firstWrongWord(words, [1, 3, 4], { 1: "alpha", 3: "bravo", 4: "delta" }), 3, "one is wrong");
eq(firstWrongWord(words, [1, 3, 4], { 1: "alpha", 3: "charlie" }), 4, "one is empty");

eq(DARKFI_MNEMONIC_WORD_COUNT, 22, "DarkFi phrases are 22 words");
const twentyTwo = Array.from({ length: 22 }, (_, i) => `word${i + 1}`).join(" ");
eq(splitMnemonicWords(`  ${twentyTwo}  `).length, 22, "trim and split 22 words");
eq(isDarkfiMnemonicWordCount(splitMnemonicWords(twentyTwo)), true, "22 words accepted");
eq(isDarkfiMnemonicWordCount(splitMnemonicWords(Array.from({ length: 12 }, (_, i) => `w${i}`).join(" "))), false, "12 words rejected");
eq(isDarkfiMnemonicWordCount(splitMnemonicWords(Array.from({ length: 24 }, (_, i) => `w${i}`).join(" "))), false, "24 words rejected");
eq(isDarkfiMnemonicWordCount(splitMnemonicWords(Array.from({ length: 21 }, (_, i) => `w${i}`).join(" "))), false, "21 words rejected");
eq(isDarkfiMnemonicWordCount(splitMnemonicWords("")), false, "empty phrase rejected");

const onboarding = readFileSync(new URL("../components/onboarding-flow.ts", import.meta.url), "utf8");
if (onboarding.includes("mnemonic.length < 12")) {
  throw new Error("restore still accepts any phrase of 12+ words");
}
if (!onboarding.includes("isDarkfiMnemonicWordCount")) {
  throw new Error("restore must require the DarkFi 22-word length");
}
if (!onboarding.includes("splitMnemonicWords")) {
  throw new Error("restore must split the typed phrase with splitMnemonicWords");
}
