import {
  DEFAULT_SHELL,
  RAIL_TABS,
  WALLET_SECTIONS,
  bindShellLifecycle,
  formatShellHash,
  isTransferSection,
  parseShellHash,
  parseStoredShell,
  resolveShell,
  serializeShell,
  type ShellEventTarget,
  type ShellLifecycleHost,
  type ShellState,
} from "./shell-session.ts";

function fail(message: string): never {
  throw new Error(message);
}

function expectCount(actual: number, expected: number, message: string) {
  if (actual !== expected) fail(`${message} (${actual} != ${expected})`);
}

if (RAIL_TABS[0] !== "wallet" || RAIL_TABS.join(",") !== "wallet,chat,dex,dao,mine,settings") {
  fail(`rail must be wallet-first, got ${RAIL_TABS.join(",")}`);
}

if (
  WALLET_SECTIONS.join(",") !==
  "summary,send,receive,request,transactions,tokens,more"
) {
  fail(`wallet sections drifted: ${WALLET_SECTIONS.join(",")}`);
}

if (DEFAULT_SHELL.tab !== "wallet" || DEFAULT_SHELL.section !== "summary" || DEFAULT_SHELL.discreet) {
  fail("fresh install must open the wallet summary with balances visible");
}

const fresh = resolveShell("", null);
if (fresh.tab !== "wallet" || fresh.section !== "summary" || fresh.discreet !== false) {
  fail("empty hash and storage must use the default shell");
}

const storedChat = serializeShell({ tab: "chat", section: "tokens", discreet: true });
const fromStorage = resolveShell("", storedChat);
if (fromStorage.tab !== "chat" || fromStorage.section !== "tokens" || !fromStorage.discreet) {
  fail("stored shell must resume when the hash is empty");
}

const deepSend = resolveShell("#wallet/send", storedChat);
if (deepSend.tab !== "wallet" || deepSend.section !== "send" || !deepSend.discreet) {
  fail("hash must override tab and section and keep discreet from storage");
}

const chatHash = resolveShell("#chat", storedChat);
if (chatHash.tab !== "chat" || chatHash.section !== "tokens" || !chatHash.discreet) {
  fail("a tab-only hash must keep the stored wallet section");
}

const walletOnly = resolveShell("#wallet", storedChat);
if (walletOnly.tab !== "wallet" || walletOnly.section !== "tokens") {
  fail("#wallet must keep the stored section");
}

if (resolveShell("#nope", storedChat).tab !== "chat") {
  fail("an unknown hash must fall back to storage");
}
if (resolveShell("#chat/send", storedChat).tab !== "chat") {
  fail("a section on a non-wallet tab must fall back to storage");
}
if (resolveShell("#wallet/nope", null).tab !== "wallet" || resolveShell("#wallet/nope", null).section !== "summary") {
  fail("an unknown wallet section with no storage must use the default");
}

if (parseStoredShell("{") !== null || parseStoredShell('{"tab":"chat"}') !== null) {
  fail("broken storage must be ignored");
}
if (parseShellHash("") !== null || parseShellHash("#") !== null) {
  fail("an empty hash is not a deep link");
}

for (const section of WALLET_SECTIONS) {
  const state: ShellState = { tab: "wallet", section, discreet: true };
  const hash = formatShellHash(state);
  if (hash.includes("discreet") || hash.includes("true")) {
    fail(`hash leaked discreet mode: ${hash}`);
  }
  const parsed = parseShellHash(hash);
  if (!parsed || parsed.tab !== "wallet" || parsed.section !== section) {
    fail(`hash did not round-trip ${section}`);
  }
  const again = parseStoredShell(serializeShell(state));
  if (!again || again.section !== section || !again.discreet) {
    fail(`storage did not round-trip ${section}`);
  }
}

if (!isTransferSection("send") || !isTransferSection("receive") || !isTransferSection("request")) {
  fail("send, receive, and request are transfer sections");
}
if (isTransferSection("summary") || isTransferSection("more")) {
  fail("summary and more are not transfer sections");
}

class Bus implements ShellEventTarget {
  visibilityState = "visible";
  private map = new Map<string, Set<() => void>>();

  addEventListener(type: string, fn: () => void) {
    let set = this.map.get(type);
    if (!set) {
      set = new Set();
      this.map.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: () => void) {
    this.map.get(type)?.delete(fn);
  }

  emit(type: string) {
    for (const fn of [...(this.map.get(type) ?? [])]) fn();
  }

  count(type: string) {
    return this.map.get(type)?.size ?? 0;
  }
}

const doc = new Bus();
const win = new Bus();
const host: ShellLifecycleHost = { document: doc, window: win };
let flush = 0;
let resume = 0;
let hashed = 0;
const unbind = bindShellLifecycle(
  {
    onFlush: () => {
      flush += 1;
    },
    onResume: () => {
      resume += 1;
    },
    onHash: () => {
      hashed += 1;
    },
  },
  host,
);

doc.visibilityState = "hidden";
doc.emit("visibilitychange");
expectCount(flush, 1, "hiding the window must flush the shell");
doc.visibilityState = "visible";
doc.emit("visibilitychange");
expectCount(flush, 1, "a visible window must not flush");
win.emit("pagehide");
expectCount(flush, 2, "pagehide must flush for backgrounding");
win.emit("pageshow");
expectCount(resume, 1, "pageshow must resume the shell");
win.emit("hashchange");
expectCount(hashed, 1, "hashchange must re-read the deep link");
unbind();
win.emit("pagehide");
doc.visibilityState = "hidden";
doc.emit("visibilitychange");
expectCount(flush, 2, "unbind must drop the background listeners");
expectCount(doc.count("visibilitychange"), 0, "visibility listener leaked");
expectCount(win.count("pagehide"), 0, "pagehide listener leaked");

const detached = bindShellLifecycle({
  onFlush: () => fail("no host should not flush"),
  onResume: () => fail("no host should not resume"),
  onHash: () => fail("no host should not read the hash"),
});
detached();

console.log("shell-session.test.ts ok");
