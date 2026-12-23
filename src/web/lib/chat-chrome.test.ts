import {
  CHAT_CHROME,
  DELIVERED_IDS_KEY,
  MAX_DELIVERED_IDS,
  decideFud,
  hasFud,
  isOwnNick,
  lexChat,
  loadDeliveredIds,
  parseDeliveredIds,
  parseFud,
  peerNickIndex,
  saveDeliveredIds,
  splitMessageTarget,
  threadIsEncrypted,
} from "./chat-chrome.ts";

if (!isOwnNick("HawkOne", "hawkone")) {
  throw new Error("own nick must be case-insensitive");
}

if (peerNickIndex("alice") !== peerNickIndex("ALICE")) {
  throw new Error("peer nick hash must be case-insensitive");
}

if (!CHAT_CHROME.peerNicks.includes(CHAT_CHROME.peerNicks[peerNickIndex("alice")])) {
  throw new Error("peer nick must land in the Stealth palette");
}

if (CHAT_CHROME.peerNicksLight.length !== CHAT_CHROME.peerNicks.length) {
  throw new Error("light nick palette must match the dark palette length");
}

if (!threadIsEncrypted(true, "alice", [])) {
  throw new Error("direct inbox is encrypted");
}

if (threadIsEncrypted(false, "#dev", ["#Dev"])) {
  throw new Error("public channel stays plaintext even with a stored secret");
}
if (threadIsEncrypted(true, "#dev", [])) {
  throw new Error("a # name in the direct inbox is not a DM");
}

if (threadIsEncrypted(false, "#dev", [])) {
  throw new Error("public channel is not encrypted");
}

const spans = lexChat("see https://dark.fi/docs and fud://QmHash/file.png thanks.");
if (spans[0]?.kind !== "text" || spans[0].value !== "see ") {
  throw new Error(`unexpected first span ${JSON.stringify(spans[0])}`);
}
if (spans[1]?.kind !== "url" || spans[1].value !== "https://dark.fi/docs") {
  throw new Error(`unexpected url span ${JSON.stringify(spans[1])}`);
}
if (!hasFud("fud://abc")) {
  throw new Error("fud lexer missed fud://");
}

const offer = parseFud("fud://Abcd/notes.txt");
if (!offer || offer.infoHash !== "Abcd" || offer.raw !== "fud://Abcd/notes.txt" || offer.fileName !== "notes.txt") {
  throw new Error(`parseFud failed: ${JSON.stringify(offer)}`);
}
if (parseFud("fud://ab/../x")) {
  throw new Error("path traversal must be rejected");
}
if (decideFud(true, true, offer) !== "allowed") {
  throw new Error("tor + enabled should queue");
}
if (decideFud(false, true, offer) !== "disabled") {
  throw new Error("toggle off should disable");
}
if (decideFud(true, false, offer) !== "needsPrivateTransport") {
  throw new Error("clearnet should be rejected");
}

// Delivered IDs parsing: corrupt JSON, non-array payloads, mixed element types, and cap.
for (const bad of [null, undefined, "", "{not-json", "[1,2", "null", "{}", "42", '"str"', "true"]) {
  const parsed = parseDeliveredIds(bad);
  if (parsed.size !== 0) {
    throw new Error(`expected empty Set for ${JSON.stringify(bad)}, got ${parsed.size}`);
  }
}

const filtered = parseDeliveredIds(JSON.stringify(["id1", 42, null, { a: 1 }, true, "id2", "id1"]));
if (filtered.size !== 2 || !filtered.has("id1") || !filtered.has("id2")) {
  throw new Error(`expected only unique strings, got ${JSON.stringify([...filtered])}`);
}

const many = Array.from({ length: MAX_DELIVERED_IDS + 5 }, (_, i) => `msg-${i}`);
const capped = parseDeliveredIds(JSON.stringify(many));
if (capped.size !== MAX_DELIVERED_IDS || capped.has("msg-0") || !capped.has(`msg-${MAX_DELIVERED_IDS + 4}`)) {
  throw new Error(`expected last ${MAX_DELIVERED_IDS} ids retained, got size=${capped.size}`);
}

// loadDeliveredIds / saveDeliveredIds tolerate corrupt storage and storage access exceptions.
const store = new Map<string, string>();
const originalStorage = (globalThis as { localStorage?: Storage }).localStorage;
try {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  });

  store.set(DELIVERED_IDS_KEY, "{corrupt");
  if (loadDeliveredIds().size !== 0) {
    throw new Error("loadDeliveredIds must recover from corrupt JSON");
  }

  store.set(DELIVERED_IDS_KEY, '{"not":"array"}');
  if (loadDeliveredIds().size !== 0) {
    throw new Error("loadDeliveredIds must recover from non-array JSON");
  }

  const saved = saveDeliveredIds(["aaa", "bbb", "aaa"]);
  if (saved.size !== 2 || !saved.has("aaa") || !saved.has("bbb")) {
    throw new Error("saveDeliveredIds must return deduplicated Set");
  }
  const reloaded = loadDeliveredIds();
  if (reloaded.size !== 2 || !reloaded.has("aaa") || !reloaded.has("bbb")) {
    throw new Error("loadDeliveredIds must round-trip saved ids");
  }

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    },
  });
  if (loadDeliveredIds().size !== 0) {
    throw new Error("loadDeliveredIds must return empty Set when localStorage throws");
  }
  const fallbackSaved = saveDeliveredIds(["ccc"]);
  if (fallbackSaved.size !== 1 || !fallbackSaved.has("ccc")) {
    throw new Error("saveDeliveredIds must still return Set when setItem throws");
  }
} finally {
  if (originalStorage === undefined) {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  } else {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: originalStorage,
    });
  }
}

// Nothing of a message may go missing when links are marked.
for (const line of ["see https://x.org/a.", "(fud://abcd1234/f.pdf), then https://x.org; ok", "."]) {
  const spans = lexChat(line);
  if (spans.map((s) => s.value).join("") !== line) {
    throw new Error(`lexChat changed the text: ${JSON.stringify(spans)}`);
  }
}
if (lexChat("see https://x.org/a.")[1]?.value !== "https://x.org/a") {
  throw new Error("the full stop is not part of the link");
}

// A contact's name may have spaces.
for (const [arg, target, text] of [
  ["Friend B via msg", "Friend B", "via msg"],
  ['"Friend B" via msg', "Friend B", "via msg"],
  ["friend b\nvia msg", "Friend B", "via msg"],
  ["Friend Bob hi", "Friend", "Bob hi"],
  ["#dev  two  words", "#dev", "two  words"],
  ["Friend B", "Friend B", ""],
]) {
  const got = splitMessageTarget(arg, ["Friend", "Friend B", ""]);
  if (got.target !== target || got.text !== text) {
    throw new Error(`splitMessageTarget(${JSON.stringify(arg)}): ${JSON.stringify(got)}`);
  }
}

console.log("chat-chrome.test.ts ok");
