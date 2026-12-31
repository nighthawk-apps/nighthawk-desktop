import { setLocale, t } from "../i18n/index.ts";
import {
  bumpDmUnread,
  clearDmUnread,
  contactSupportsWalletFrames,
  isSignedContactCard,
  parseNighthawkContactInput,
  UNSIGNED_CONTACT_URI_ERROR_KEY,
  upsertDmContact,
} from "./dm-contacts.ts";

setLocale("en");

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

let unsignedRejected = false;
try {
  parseNighthawkContactInput("nighthawk://contact?nick=Alice&dm=PkAliceIos111&dr=1");
} catch (e) {
  unsignedRejected =
    e instanceof Error &&
    e.message === t(UNSIGNED_CONTACT_URI_ERROR_KEY) &&
    e.message.includes("nighthawk://card?");
}
if (!unsignedRejected) {
  throw new Error("unsigned nighthawk://contact? must be rejected");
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

const rawKey = parseNighthawkContactInput("PkRawDarkIrc111");
if (rawKey.publicB58 !== "PkRawDarkIrc111" || rawKey.ratchetCapable || rawKey.label) {
  throw new Error(`raw DarkIRC key must pass through: ${JSON.stringify(rawKey)}`);
}

const baseContact = {
  id: "1",
  label: "Alice",
  publicB58: "PkAlice",
  lastSeenAt: 0,
  unread: 0,
};
if (contactSupportsWalletFrames(null) || contactSupportsWalletFrames(baseContact)) {
  throw new Error("unsigned contact must not support wallet frames");
}
if (
  contactSupportsWalletFrames({
    ...baseContact,
    signatureVerified: false,
    pqPublicB64: "pq",
    capabilities: ["dm", "omr4"],
  })
) {
  throw new Error("unverified omr4 contact must not support wallet frames");
}
if (
  contactSupportsWalletFrames({
    ...baseContact,
    signatureVerified: true,
    pqPublicB64: null,
    capabilities: ["dm", "omr4"],
  })
) {
  throw new Error("verified omr4 contact without PQ key must not support wallet frames");
}
if (
  contactSupportsWalletFrames({
    ...baseContact,
    signatureVerified: true,
    pqPublicB64: "pq",
    capabilities: ["dm", "dr", "pq"],
  })
) {
  throw new Error("verified contact without omr4 capability must not support wallet frames");
}
if (
  !contactSupportsWalletFrames({
    ...baseContact,
    signatureVerified: true,
    pqPublicB64: "pq",
    capabilities: ["dm", "dr", "pq", "omr4"],
  })
) {
  throw new Error("verified contact with PQ key and omr4 must support wallet frames");
}

console.log("dm-contacts.test.ts ok");
