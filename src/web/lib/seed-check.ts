/** How many words the user types back before a new wallet is made. */
const WORDS_ASKED = 3;

/**
 * DarkFi wallet mnemonics are exactly 22 words.
 * Matches `blackhawk::validate_darkfi_mnemonic_words` (`phrase.len() != 22`).
 */
export const DARKFI_MNEMONIC_WORD_COUNT = 22;

/** Split a typed recovery phrase on whitespace, dropping empty pieces. */
export function splitMnemonicWords(text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/** True only when `words` has the DarkFi 22-word length. */
export function isDarkfiMnemonicWordCount(words: readonly string[]): boolean {
  return words.length === DARKFI_MNEMONIC_WORD_COUNT;
}

/** Different word numbers, counted from 1 and in order, out of `count` words. */
export function pickWordNumbers(count: number, random: () => number = Math.random): number[] {
  const left = Array.from({ length: count }, (_, i) => i + 1);
  const picked: number[] = [];
  while (picked.length < WORDS_ASKED && left.length > 0) {
    picked.push(...left.splice(Math.floor(random() * left.length), 1));
  }
  return picked.sort((a, b) => a - b);
}

/** The first asked number whose answer is not that word, or null when all are right. */
export function firstWrongWord(
  words: string[],
  asked: number[],
  answers: Record<number, string>,
): number | null {
  const wrong = asked.find((n) => (answers[n] ?? "").trim().toLowerCase() !== words[n - 1]);
  return wrong ?? null;
}
