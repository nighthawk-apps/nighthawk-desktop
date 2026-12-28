import { buildPaymentUri, parsePaymentUri } from "./payment-uri.ts";

const uri = buildPaymentUri("drk1abc", "1.5", "lunch");
const parsed = parsePaymentUri(uri);
if (!parsed || parsed.address !== "drk1abc" || parsed.amount !== "1.5" || parsed.memo !== "lunch") {
  throw new Error(`invoice roundtrip failed: ${uri} -> ${JSON.stringify(parsed)}`);
}

if (buildPaymentUri("drk1abc") !== "drk:drk1abc") {
  throw new Error("bare invoice should omit the query");
}

if (parsePaymentUri(buildPaymentUri("drk1abc", "nope", "x"))?.amount) {
  throw new Error("invalid amount must not survive a roundtrip");
}

// "~~~?>" is "fn5+Pz4=" in base64: other wallets may send the plus sign unescaped, or "-".
for (const memo of ["fn5%2BPz4%3D", "fn5+Pz4=", "fn5-Pz4"]) {
  if (parsePaymentUri(`drk:drk1abc?memo=${memo}`)?.memo !== "~~~?>") {
    throw new Error(`memo ${memo} was not read`);
  }
}

// What the phones write or read as well.
for (const [link, amount] of [
  ["drk:drk1abc?amount=7.", "7"],
  ["drk:drk1abc?amount=.5", "0.5"],
  ["darkfi:drk1abc?amount=1.50", "1.5"],
]) {
  const read = parsePaymentUri(link);
  if (read?.address !== "drk1abc" || read.amount !== amount) {
    throw new Error(`${link} was read as ${JSON.stringify(read)}`);
  }
}
for (const amount of [".", "1..", "1e3", "-1", "0."]) {
  if (parsePaymentUri(`drk:drk1abc?amount=${amount}`) !== null) {
    throw new Error(`amount ${amount} must be refused`);
  }
}

console.log("payment-uri.test.ts ok");

if (parsePaymentUri("drk:drk1abc?amount=1&token=drk")?.amount !== "1") {
  throw new Error("a request that names DRK must be read");
}

// Two amounts in one link: one wallet would pay the first and another the second.
// And this wallet would pay a request for another token in DRK.
for (const query of ["amount=1&amount=1000", "amount=1&AMOUNT=1000", "amount=1&token=USDC"]) {
  if (parsePaymentUri(`drk:drk1abc?${query}`) !== null) {
    throw new Error(`${query} must be refused`);
  }
}
