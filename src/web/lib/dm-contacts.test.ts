import {
  bumpDmUnread,
  clearDmUnread,
  isSignedContactCard,
  parseNighthawkContactInput,
  upsertDmContact,
} from "./dm-contacts.ts";

// Exact-case Base58 distinction
let contacts = upsertDmContact([], { label: "Alice", publicB58: "AbcDef" });
contacts = upsertDmContact(contacts, { label: "Bob", publicB58: "abcdef" });
if (contacts.length !== 2) {
  throw new Error("case-distinct Base58 public keys must stay distinct");
}

contacts = bumpDmUnread(contacts, "AbcDef");
const alice = contacts.find((c) => c.publicB58 === "AbcDef");
if (!alice || alice.unread !== 1) {
  throw new Error("bumpDmUnread must increment unread count for matching contact");
}
contacts = clearDmUnread(contacts, "AbcDef");
if (contacts.find((c) => c.publicB58 === "AbcDef")?.unread !== 0) {
  throw new Error("clearDmUnread must reset unread count to 0");
}

const iosCard = parseNighthawkContactInput(
  "nighthawk://contact?nick=Alice&dm=PkAliceIos111&dr=1",
);
if (iosCard.publicB58 !== "PkAliceIos111" || iosCard.label !== "Alice" || !iosCard.ratchetCapable) {
  throw new Error(`failed to parse iOS contact card: ${JSON.stringify(iosCard)}`);
}

// Signed Scheme B cards are passed through whole for Rust to verify; their
// `k=` must never be trusted from the unverified URI.
const signed = "nighthawk://card?id=nhid1x&k=PkForged111&e=0&cap=dm,dr&ts=1&sig=bad&n=Eve";
const signedParsed = parseNighthawkContactInput(signed);
if (signedParsed.publicB58 !== signed || signedParsed.ratchetCapable || signedParsed.label) {
  throw new Error(`signed card must pass through unparsed: ${JSON.stringify(signedParsed)}`);
}
if (!isSignedContactCard(signed) || !isSignedContactCard('{"id":"nhid1x"}') || isSignedContactCard("PkRaw")) {
  throw new Error("isSignedContactCard misclassified input");
}

const androidCard = parseNighthawkContactInput(
  "nighthawk://contact?k=PkBobAnd111&name=Bob&dr=1",
);
if (androidCard.publicB58 !== "PkBobAnd111" || androidCard.label !== "Bob" || !androidCard.ratchetCapable) {
  throw new Error(`failed to parse Android contact card: ${JSON.stringify(androidCard)}`);
}
