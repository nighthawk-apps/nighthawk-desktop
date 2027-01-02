#!/usr/bin/env node
// Seeded random-interaction UI property test for nighthawk-desktop (G-013).
// Checks: no crashes, no uncaught page errors, no console.error, no focus traps.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import net from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new globalThis.URL("..", import.meta.url));

function loadPlaywright() {
  try {
    return require("playwright");
  } catch (err) {
    // ESM require can ignore NODE_PATH, which is set lazily in some runtimes.
    if (err.code !== "MODULE_NOT_FOUND" || !process.env.NODE_PATH) throw err;
    for (const dir of process.env.NODE_PATH.split(process.platform === "win32" ? ";" : ":")) {
      try {
        return require(join(dir, "playwright"));
      } catch (inner) {
        if (inner.code !== "MODULE_NOT_FOUND") throw inner;
      }
    }
    throw err;
  }
}
const { chromium } = loadPlaywright();

function intEnv(name, fallback, minimum = 0) {
  const raw = process.env[name] ?? String(fallback);
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be an integer, got ${JSON.stringify(raw)}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`${name} must be >= ${minimum}`);
  return value;
}

const SEED = intEnv("UI_PROP_SEED", 20270101);
const STEPS = intEnv("UI_PROP_STEPS", 60, 1);
const PORT = intEnv("UI_PROP_PORT", 4173, 1);
const READY_TIMEOUT_MS = intEnv("UI_PROP_READY_TIMEOUT_MS", 20000, 1);
const TEST_TIMEOUT_MS = intEnv("UI_PROP_TIMEOUT_MS", 120000, 1);
const ACTION_TIMEOUT_MS = 5000;
const STOP_TIMEOUT_MS = 3000;
const URL = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function bounded(promise, ms, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + " timed out after " + ms + "ms")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let server;
let serverError;
let serverLog = "";
let browser;

function serverGroupAlive() {
  if (!server?.pid) return false;
  if (process.platform === "win32") return server.exitCode === null && server.signalCode === null;
  try {
    process.kill(-server.pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

function signalServer(signal) {
  if (!server?.pid) return;
  try {
    if (process.platform === "win32") server.kill(signal);
    else process.kill(-server.pid, signal);
  } catch (err) {
    if (err.code !== "ESRCH") console.error("[ui-property-test] failed to stop preview server:", err.message);
  }
}

async function stopServer() {
  if (!server) return;
  signalServer("SIGTERM");
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (serverGroupAlive() && Date.now() < deadline) await sleep(100);
  if (serverGroupAlive()) {
    signalServer("SIGKILL");
    const killDeadline = Date.now() + STOP_TIMEOUT_MS;
    while (serverGroupAlive() && Date.now() < killDeadline) await sleep(100);
  }
  server.stdout?.destroy();
  server.stderr?.destroy();
  if (serverGroupAlive()) throw new Error("Preview server process group did not exit after SIGKILL");
}

process.on("exit", () => {
  if (serverGroupAlive()) signalServer("SIGKILL");
});

async function assertPortFree() {
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", (err) => reject(new Error(`Preview port ${PORT} is unavailable: ${err.message}`)));
    probe.listen(PORT, "127.0.0.1", () => probe.close(resolve));
  });
}

async function waitForServer(url, timeoutMs = READY_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no response";
  while (Date.now() < deadline) {
    if (serverError) throw new Error(`Could not start preview server: ${serverError.message}`);
    if (server.exitCode !== null || server.signalCode !== null) {
      throw new Error(`Preview server exited before becoming ready (code=${server.exitCode}, signal=${server.signalCode})\n${serverLog}`);
    }
    try {
      const remaining = Math.max(1, deadline - Date.now());
      const res = await fetch(url, { signal: AbortSignal.timeout(Math.min(1000, remaining)) });
      await res.body?.cancel();
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err.cause?.code ?? err.message;
    }
    await sleep(Math.min(250, Math.max(0, deadline - Date.now())));
  }
  throw new Error(`Preview server did not respond at ${url} within ${timeoutMs}ms (${lastError})\n${serverLog}`);
}

let interrupt;
let stopRequested = false;
const interrupted = new Promise((_, reject) => {
  interrupt = reject;
});
// The race below consumes this rejection; avoid an unhandled rejection during cleanup.
interrupted.catch(() => {});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => { stopRequested = true; interrupt(new Error(`Interrupted by ${signal}`)); });
}

async function runTest() {
  await assertPortFree();
  const vitePackage = require.resolve("vite/package.json", { paths: [root] });
  const viteBin = join(dirname(vitePackage), "bin", "vite.js");
  // Run Vite directly in its own process group so shutdown also stops any descendants.
  server = spawn(process.execPath, [viteBin, "preview", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], {
    cwd: root,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env },
  });
  server.on("error", (err) => { serverError = err; });
  for (const stream of [server.stdout, server.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => { serverLog = (serverLog + chunk).slice(-4000); });
  }

  await waitForServer(URL, READY_TIMEOUT_MS);
  console.log("[ui-property-test] preview server ready at " + URL);
  browser = await chromium.launch({ headless: true, timeout: 30000 });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  context.setDefaultTimeout(ACTION_TIMEOUT_MS);
  context.setDefaultNavigationTimeout(30000);
  const page = await context.newPage();

  let crashed = false;
  const pageErrors = [];
  const consoleErrors = [];

  page.on("crash", () => {
    crashed = true;
  });
  page.on("pageerror", (err) => {
    pageErrors.push(String(err));
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  // Minimal Tauri v2 IPC mock so the web shell renders cleanly outside native Tauri.
  await page.addInitScript(() => {
    window.__TAURI_INTERNALS__ = {
      invoke: async (cmd) => {
        const c = String(cmd);
        if (c === "wallet_exists") return false;
        if (c === "generate_mnemonic") return Array.from({ length: 22 }, (_, i) => "word" + (i + 1));
        if (c === "new_wallet_birthday") return 100000;
        if (c === "wallet_balance") return "0";
        if (c === "wallet_address" || c === "generate_address") return "drk_test_addr";
        if (c === "wallet_addresses" || c.includes("list") || c.includes("contacts") || c.includes("messages") || c.includes("channels")) return [];
        if (c === "app_status") return { wallet_exists: false, network: "testnet", version: "3.5.1" };
        if (c === "get_prefs") return { network: "testnet", theme: "stealth", language: "en" };
        if (c.includes("status") || c.includes("prefs") || c.includes("sync")) return {};
        return null;
      },
      transformCallback: () => 1,
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    };
  });

  await page.goto(URL, { waitUntil: "networkidle", timeout: 30000 });
  await page.waitForTimeout(500);

  const rand = mulberry32(SEED);
  let clicks = 0;
  let tabs = 0;
  let focusTrapDetected = false;

  for (let i = 0; i < STEPS; i++) {
    if (crashed) break;
    const roll = rand();
    if (roll < 0.65) {
      const candidates = await page.locator("button:visible:not([disabled]), [role='tab']:visible, a:visible").all();
      if (candidates.length > 0) {
        const pick = candidates[Math.floor(rand() * candidates.length)];
        try {
          await pick.click({ timeout: 1000 });
          clicks++;
        } catch {
          // Element may detach mid-transition; ignore benign race.
        }
      }
    } else if (roll < 0.85) {
      await page.keyboard.press("Tab");
      tabs++;
    } else {
      await page.keyboard.press("Escape");
    }
    await page.waitForTimeout(30);
  }

  // Focus-trap invariant: with >=2 visible focusable elements and no open modal dialog,
  // repeated Tab presses must not stay stuck on a single element.
  const focusCheck = await page.evaluate(() => {
    const focusables = Array.from(
      document.querySelectorAll("button, a[href], input, select, textarea, [tabindex]:not([tabindex='-1'])")
    ).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !el.hasAttribute("disabled");
    });
    const openDialog = document.querySelector("[role='dialog']:not([hidden]), dialog[open]");
    return { focusableCount: focusables.length, hasOpenDialog: Boolean(openDialog) };
  });

  if (focusCheck.focusableCount >= 2 && !focusCheck.hasOpenDialog) {
    const seen = new Set();
    for (let k = 0; k < Math.min(8, focusCheck.focusableCount + 2); k++) {
      await page.keyboard.press("Tab");
      const tag = await page.evaluate(() => {
        const a = document.activeElement;
        return a ? `${a.tagName}#${a.id}.${a.className}` : "NONE";
      });
      seen.add(tag);
    }
    if (seen.size <= 1) focusTrapDetected = true;
  }

  await browser.close();

  const summary = {
    seed: SEED,
    steps: STEPS,
    clicks,
    tabs,
    crashed,
    pageErrors: pageErrors.length,
    consoleErrors: consoleErrors.length,
    focusTrapDetected,
  };
  console.log("[ui-property-test]", JSON.stringify(summary));
  if (pageErrors.length) console.error("Page errors:", pageErrors.slice(0, 5));
  if (consoleErrors.length) console.error("Console errors:", consoleErrors.slice(0, 5));

  if (crashed || clicks === 0 || pageErrors.length > 0 || consoleErrors.length > 0 || focusTrapDetected) {
    return 1;
  }
  return 0;
}

let exitCode = 1;
console.log(`[ui-property-test] seed=${SEED} steps=${STEPS} timeout_ms=${TEST_TIMEOUT_MS}`);
try {
  exitCode = await bounded(Promise.race([runTest(), interrupted]), TEST_TIMEOUT_MS, "UI property test");
} catch (err) {
  console.error("[ui-property-test] ERROR: " + (err?.stack ?? String(err)));
} finally {
  if (browser?.isConnected()) {
    try {
      await bounded(browser.close(), 5000, "Closing browser");
    } catch (err) {
      console.error("[ui-property-test] " + err.message);
      exitCode = 1;
    }
  }
  try {
    await stopServer();
  } catch (err) {
    console.error("[ui-property-test] " + err.message);
    exitCode = 1;
  }
}

if (stopRequested) {
  console.error("[ui-property-test] interrupted");
  exitCode = 1;
}
if (exitCode === 0) console.log(`[ui-property-test] PASS seed=${SEED}`);
else console.error(`[ui-property-test] FAIL seed=${SEED}`);
process.exit(exitCode);
