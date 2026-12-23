import { firstWrongWord, pickWordNumbers } from "./seed-check.ts";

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
