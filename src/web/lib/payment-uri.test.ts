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

console.log("payment-uri.test.ts ok");

// Two amounts in one link: one wallet would pay the first and another the second.
for (const query of ["amount=1&amount=1000", "amount=1&AMOUNT=1000"]) {
  if (parsePaymentUri(`drk:drk1abc?${query}`) !== null) {
    throw new Error(`${query} must be refused`);
  }
}
