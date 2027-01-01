#!/usr/bin/env node
// Seeded random-interaction UI property test for nighthawk-desktop (G-013).
// Checks: no crashes, no uncaught page errors, no console.error, no focus traps.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const SEED = Number.parseInt(process.env.UI_PROP_SEED ?? "20270101", 10);
const STEPS = Number.parseInt(process.env.UI_PROP_STEPS ?? "60", 10);
const PORT = Number.parseInt(process.env.UI_PROP_PORT ?? "4173", 10);
const URL = `http://127.0.0.1:${PORT}/`;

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

async function waitForServer(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Preview server did not respond at ${url} within ${timeoutMs}ms`);
}

const server = spawn("pnpm", ["preview", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], {
  stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env },
});

const cleanup = () => {
  if (!server.killed) server.kill("SIGTERM");
};
process.on("exit", cleanup);

try {
  await waitForServer(URL);
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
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
    process.exit(1);
  }
  console.log("[ui-property-test] PASS");
} finally {
  cleanup();
}
