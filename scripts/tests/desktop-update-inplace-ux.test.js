import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..", "..");

const hotUpdater = require(path.join(ROOT, "desktop", "hot-updater.cjs"));
const updateState = require(path.join(ROOT, "src", "core", "update-state.cjs"));
const { UI_LOCALES } = await import(pathToFileURL(path.join(ROOT, "src", "ui", "copy.js")).href);

async function makeTempDir(t, prefix = "lmcp-inplace-ux-") {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  return dir;
}

test("evaluateInPlaceDeltaEligibility enforces mainProcessHash, writable appDir, deps, and platform", () => {
  const hashA = "0123456789abcdef";
  const hashB = "fedcba9876543210";

  const okWin = hotUpdater.evaluateInPlaceDeltaEligibility({
    localMainHash: hashA,
    remoteMainHash: hashA,
    stagedMainHash: hashA,
    platform: "win32",
    isDevMode: false,
    isAppDirWritable: true,
    depsMatch: true,
  });
  assert.equal(okWin.inPlaceEligible, true);
  assert.equal(okWin.requiresRestart, false);
  assert.equal(okWin.estimatedRestartSeconds, 0);

  const okMac = hotUpdater.evaluateInPlaceDeltaEligibility({
    localMainHash: hashA,
    remoteMainHash: hashA,
    platform: "darwin",
    isDevMode: false,
    isAppDirWritable: true,
    depsMatch: true,
  });
  assert.equal(okMac.inPlaceEligible, true);
  assert.equal(okMac.requiresRestart, false);

  const changedMain = hotUpdater.evaluateInPlaceDeltaEligibility({
    localMainHash: hashA,
    remoteMainHash: hashB,
    platform: "win32",
    isDevMode: false,
    isAppDirWritable: true,
    depsMatch: true,
  });
  assert.equal(changedMain.inPlaceEligible, false);
  assert.equal(changedMain.requiresRestart, true);
  assert.equal(changedMain.reason, "main_process_changed");
  assert.equal(changedMain.estimatedRestartSeconds, 8);

  const changedStaged = hotUpdater.evaluateInPlaceDeltaEligibility({
    localMainHash: hashA,
    remoteMainHash: hashA,
    stagedMainHash: hashB,
    platform: "win32",
    isDevMode: false,
    isAppDirWritable: true,
    depsMatch: true,
  });
  assert.equal(changedStaged.inPlaceEligible, false);
  assert.equal(changedStaged.requiresRestart, true);
  assert.equal(changedStaged.reason, "staged_main_process_changed");

  const missingHash = hotUpdater.evaluateInPlaceDeltaEligibility({
    localMainHash: hashA,
    remoteMainHash: "",
    platform: "win32",
    isDevMode: false,
    isAppDirWritable: true,
  });
  assert.equal(missingHash.inPlaceEligible, false);
  assert.equal(missingHash.requiresRestart, true);
  assert.equal(missingHash.reason, "missing_main_process_hash");

  const depsChanged = hotUpdater.evaluateInPlaceDeltaEligibility({
    localMainHash: hashA,
    remoteMainHash: hashA,
    platform: "win32",
    isDevMode: false,
    isAppDirWritable: true,
    depsMatch: false,
  });
  assert.equal(depsChanged.inPlaceEligible, false);
  assert.equal(depsChanged.requiresRestart, true);
  assert.equal(depsChanged.reason, "deps_changed");

  const readOnly = hotUpdater.evaluateInPlaceDeltaEligibility({
    localMainHash: hashA,
    remoteMainHash: hashA,
    platform: "win32",
    isDevMode: false,
    isAppDirWritable: false,
  });
  assert.equal(readOnly.inPlaceEligible, false);
  assert.equal(readOnly.requiresRestart, true);
  assert.equal(readOnly.reason, "app_dir_not_writable");

  const linux = hotUpdater.evaluateInPlaceDeltaEligibility({
    localMainHash: hashA,
    remoteMainHash: hashA,
    platform: "linux",
    isDevMode: false,
    isAppDirWritable: true,
  });
  assert.equal(linux.inPlaceEligible, false);
  assert.equal(linux.requiresRestart, true);
  assert.equal(linux.reason, "platform_unsupported");
});

test("buildUnifiedUpdateState keeps requiresRestart honest for in-place vs restart delta vs full", async (t) => {
  const dataDir = await makeTempDir(t);

  const inPlace = updateState.buildUnifiedUpdateState({
    currentVersion: "0.3.0-beta.10",
    dataDir,
    raw: {
      latestVersion: "0.3.0-beta.11",
      updateMode: "hot",
      readyToApply: true,
      inPlaceEligible: true,
      requiresRestart: false,
      expectedBytes: 8 * 1024 * 1024,
    },
  });
  assert.equal(inPlace.updateInfo.updateMode, "hot");
  assert.equal(inPlace.updateInfo.inPlaceEligible, true);
  assert.equal(inPlace.updateInfo.requiresRestart, false);
  assert.equal(inPlace.updateInfo.estimatedRestartSeconds, 0);

  const deltaRestart = updateState.buildUnifiedUpdateState({
    currentVersion: "0.3.0-beta.10",
    dataDir,
    raw: {
      latestVersion: "0.3.0-beta.11",
      updateMode: "hot",
      readyToApply: true,
      inPlaceEligible: false,
      requiresRestart: true,
      inPlaceSkipReason: "main_process_changed",
      estimatedRestartSeconds: 8,
      expectedBytes: 8 * 1024 * 1024,
    },
  });
  assert.equal(deltaRestart.updateInfo.updateMode, "hot");
  assert.equal(deltaRestart.updateInfo.inPlaceEligible, false);
  assert.equal(deltaRestart.updateInfo.requiresRestart, true);
  assert.equal(deltaRestart.updateInfo.inPlaceSkipReason, "main_process_changed");
  assert.equal(deltaRestart.updateInfo.estimatedRestartSeconds, 8);

  // Fail-safe: omitting inPlaceEligible must NOT claim zero-restart.
  const failSafe = updateState.buildUnifiedUpdateState({
    currentVersion: "0.3.0-beta.10",
    dataDir,
    raw: {
      latestVersion: "0.3.0-beta.11",
      updateMode: "hot",
      readyToApply: true,
    },
  });
  assert.equal(failSafe.updateInfo.inPlaceEligible, false);
  assert.equal(failSafe.updateInfo.requiresRestart, true);
});

test("real computeMainProcessHash drives in-place swap vs restart decision on fake appDir/stagedRoot", async (t) => {
  const dir = await makeTempDir(t);
  const appDir = path.join(dir, "app");
  const stagedSame = path.join(dir, "staged-same");
  const stagedChanged = path.join(dir, "staged-changed");

  for (const root of [appDir, stagedSame, stagedChanged]) {
    await fsp.mkdir(path.join(root, "desktop", "renderer-dist"), { recursive: true });
    await fsp.mkdir(path.join(root, "src"), { recursive: true });
    await fsp.writeFile(path.join(root, "desktop", "main.cjs"), "// main v1\n", "utf8");
    await fsp.writeFile(path.join(root, "desktop", "preload.cjs"), "// preload v1\n", "utf8");
    await fsp.writeFile(path.join(root, "desktop", "hot-updater.cjs"), "// updater v1\n", "utf8");
    await fsp.writeFile(path.join(root, "package.json"), JSON.stringify({ version: root === appDir ? "0.3.0-beta.10" : "0.3.0-beta.11", dependencies: { dotenv: "^16.5.0" } }), "utf8");
    await fsp.writeFile(path.join(root, "src", "server.js"), root === appDir ? "// v1" : "// v2", "utf8");
    await fsp.writeFile(path.join(root, "desktop", "renderer-dist", "index.html"), root === appDir ? "<h1>v1</h1>" : "<h1>v2</h1>", "utf8");
  }
  await fsp.writeFile(path.join(stagedChanged, "desktop", "main.cjs"), "// main v2\n", "utf8");

  const localHash = hotUpdater.computeMainProcessHash(appDir);
  const sameHash = hotUpdater.computeMainProcessHash(stagedSame);
  const changedHash = hotUpdater.computeMainProcessHash(stagedChanged);
  assert.equal(localHash, sameHash);
  assert.notEqual(localHash, changedHash);

  const sameEval = hotUpdater.evaluateInPlaceDeltaEligibility({
    localMainHash: localHash,
    remoteMainHash: sameHash,
    stagedMainHash: sameHash,
    platform: "win32",
    isDevMode: false,
    isAppDirWritable: true,
    depsMatch: true,
  });
  assert.equal(sameEval.inPlaceEligible, true);
  assert.equal(sameEval.requiresRestart, false);

  const changedEval = hotUpdater.evaluateInPlaceDeltaEligibility({
    localMainHash: localHash,
    remoteMainHash: changedHash,
    stagedMainHash: changedHash,
    platform: "win32",
    isDevMode: false,
    isAppDirWritable: true,
    depsMatch: true,
  });
  assert.equal(changedEval.inPlaceEligible, false);
  assert.equal(changedEval.requiresRestart, true);
  assert.equal(changedEval.reason, "main_process_changed");
});

test("swapDirectoryAtomicWithRollback swaps cleanly and rolls back on failure without leaving residue", async (t) => {
  const dir = await makeTempDir(t);
  const srcV2 = path.join(dir, "staged-src");
  const target = path.join(dir, "app-src");
  const backup = path.join(dir, ".bak-src");
  await fsp.mkdir(srcV2, { recursive: true });
  await fsp.mkdir(target, { recursive: true });
  await fsp.writeFile(path.join(target, "server.js"), "v1", "utf8");
  await fsp.writeFile(path.join(srcV2, "server.js"), "v2", "utf8");

  // Failure mid-swap must roll back cleanly.
  let renameCount = 0;
  const failed = hotUpdater.swapDirectoryAtomicWithRollback(srcV2, target, backup, {
    renameFn: (from, to) => {
      renameCount += 1;
      if (renameCount === 2) throw new Error("simulated EBUSY");
      fs.renameSync(from, to);
    },
  });
  assert.equal(failed.ok, false);
  assert.equal(await fsp.readFile(path.join(target, "server.js"), "utf8"), "v1");

  // Successful swap + cleanup leaves v2 in place and zero backup residue.
  const ok = hotUpdater.swapDirectoryAtomicWithRollback(srcV2, target, backup);
  assert.equal(ok.ok, true);
  assert.equal(await fsp.readFile(path.join(target, "server.js"), "utf8"), "v2");
  ok.cleanup();
  assert.equal(fs.existsSync(backup), false);
});

test("writePostUpdateMarker / consumePostUpdateMarker round-trips returnView, expectReconnect, and inPlace", async (t) => {
  const dataDir = await makeTempDir(t);
  hotUpdater.writePostUpdateMarker(dataDir, {
    targetVersion: "0.3.0-beta.11",
    previousVersion: "0.3.0-beta.10",
    showWindow: true,
    returnView: "about",
    expectReconnect: true,
    inPlace: false,
  });
  const consumed = hotUpdater.consumePostUpdateMarker(dataDir);
  assert.equal(consumed.targetVersion, "0.3.0-beta.11");
  assert.equal(consumed.previousVersion, "0.3.0-beta.10");
  assert.equal(consumed.returnView, "about");
  assert.equal(consumed.expectReconnect, true);
  assert.equal(consumed.inPlace, false);
  assert.equal(hotUpdater.consumePostUpdateMarker(dataDir), null);
});

test("desktop renderer has zero window.confirm calls and main.cjs supports inPlace before active-task defer", async () => {
  const rendererDir = path.join(ROOT, "desktop", "renderer-src");
  const files = await fsp.readdir(rendererDir);
  for (const name of files) {
    if (!/\.(jsx?|tsx?)$/.test(name)) continue;
    const src = await fsp.readFile(path.join(rendererDir, name), "utf8");
    assert.equal(/window\.confirm\s*\(/.test(src), false, `Found forbidden window.confirm in ${name}`);
  }

  const mainSrc = await fsp.readFile(path.join(ROOT, "desktop", "main.cjs"), "utf8");
  assert.ok(mainSrc.includes("async applyAppDeltaInPlace("), "main.cjs must implement applyAppDeltaInPlace");
  assert.ok(mainSrc.includes("!inPlaceCheck.inPlaceEligible"), "installUpdate must skip defer modal when inPlaceEligible");
  assert.ok(mainSrc.includes("case \"deferUpdateUntilIdle\":"), "main.cjs must handle deferUpdateUntilIdle IPC");
  assert.ok(mainSrc.includes("case \"clearPostUpdateUi\":"), "main.cjs must handle clearPostUpdateUi IPC");
  assert.ok(mainSrc.includes("inPlace: true,"), "main.cjs must return inPlace: true on in-place apply");

  const rmSrc = await fsp.readFile(path.join(ROOT, "desktop", "runtime-manager.cjs"), "utf8");
  assert.ok(rmSrc.includes("evaluateInPlaceDeltaEligibility("), "runtime-manager.cjs must evaluate mainProcessHash eligibility");
  assert.ok(rmSrc.includes("remoteMainProcessHash"), "runtime-manager.cjs must propagate remoteMainProcessHash");
});

test("all 9 UI locales include honest delta-restart, full-restart, modal, and UU overlay keys", () => {
  const required = [
    "updateModeHotWithSize",
    "updateModeHot",
    "updateModeDeltaRestartWithSize",
    "updateModeDeltaRestart",
    "updateModeFullWithSize",
    "updateModeFull",
    "applyingOverlayInPlaceTitle",
    "applyingOverlayReconnectingTitle",
    "applyingOverlaySubHint",
    "applyingOverlayInPlaceHint",
    "restartModalTitle",
    "restartModalVersionLabel",
    "restartModalTasksNote",
    "restartModalConfirmBtn",
    "restartModalDeferBtn",
    "restartModalCancelBtn",
    "deferredIdleToast",
  ];
  for (const [locale, copy] of Object.entries(UI_LOCALES)) {
    const about = copy?.desktop?.about || {};
    for (const key of required) {
      assert.ok(typeof about[key] === "string" && about[key].trim().length > 0, `Missing ${key} in ${locale}`);
    }
    assert.ok(about.updateModeDeltaRestartWithSize.includes("{size}"), `${locale} delta badge missing {size}`);
    assert.ok(about.updateModeDeltaRestartWithSize.includes("{sec}"), `${locale} delta badge missing {sec}`);
    assert.ok(about.updateModeFullWithSize.includes("{size}"), `${locale} full badge missing {size}`);
    assert.ok(about.updateModeFullWithSize.includes("{sec}"), `${locale} full badge missing {sec}`);
    assert.ok(about.restartModalTasksNote.includes("{n}"), `${locale} modal note missing {n}`);
    assert.ok(about.restartModalTasksNote.includes("{sec}"), `${locale} modal note missing {sec}`);
  }
});

test("Playwright desktop update UX: honest badges, dark restart modal, no false cancel toast, UU overlay, route restore, LINK ACTIVE toast", async (t) => {
  const distDir = path.join(ROOT, "desktop", "renderer-dist");
  const distIndex = path.join(distDir, "index.html");
  assert.ok(fs.existsSync(distIndex), "desktop/renderer-dist/index.html must exist (run npm run desktop:ui)");

  const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webp": "image/webp",
    ".woff2": "font/woff2",
    ".json": "application/json; charset=utf-8",
  };
  const server = http.createServer((req, res) => {
    const cleanPath = decodeURIComponent(String(req.url || "/").split("?")[0]);
    const rel = cleanPath === "/" ? "index.html" : cleanPath.replace(/^\/+/, "");
    const target = path.resolve(distDir, rel);
    if (!target.startsWith(distDir) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
      res.writeHead(404).end("Not found");
      return;
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream" });
    fs.createReadStream(target).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}/`;

  const { chromium } = await import("playwright");
  const screenshotDir = String(process.env.LOCALMCP_UPDATE_UX_SCREENSHOT_DIR || "").trim();
  if (screenshotDir) {
    await fsp.mkdir(screenshotDir, { recursive: true });
  }

  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (err) {
    t.skip(`Playwright Chromium unavailable: ${err?.message || err}`);
    return;
  }
  t.after(() => browser.close().catch(() => {}));

  const context = await browser.newContext({ viewport: { width: 1120, height: 760 } });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on("pageerror", (err) => consoleErrors.push(err.message));

  await page.addInitScript(() => {
    window.__dialogCalls = 0;
    window.confirm = () => {
      window.__dialogCalls += 1;
      return false;
    };
    const listeners = [];
    const baseState = () => ({
      phase: "connected",
      platform: "win32",
      arch: "x64",
      appVersion: "0.3.0-beta.10",
      publicOrigin: "https://demo.localmcp.test",
      activeProvider: "cloudflare_auth",
      localUrl: "http://127.0.0.1:35037/mcp",
      secretKey: "demo-secret-key-should-not-flash",
      activeTaskCount: 20,
      settings: {
        language: "zh",
        theme: "dark",
        connectionMode: "public",
        updatePolicy: "auto_hot_notify_restart",
        updateChannel: "preview",
        autoUpdate: true,
        autoCopyOnConnect: false,
        onboardingDone: true,
        onboardingDismissed: true,
        permissions: {},
        allowedRoots: [],
      },
      updateInfo: {
        state: "available",
        hasUpdate: true,
        currentVersion: "0.3.0-beta.10",
        latestVersion: "0.3.0-beta.11",
        updateMode: "hot",
        updateType: "hot",
        inPlaceEligible: false,
        requiresRestart: true,
        inPlaceSkipReason: "main_process_changed",
        estimatedRestartSeconds: 8,
        expectedBytes: 8 * 1024 * 1024,
        readyToApply: false,
        activeTaskCount: 20,
        notes: ["Fix desktop update flow"],
      },
    });
    window.__mockState = baseState();
    window.__invokeLog = [];
    window.__pushMockState = (next) => {
      window.__mockState = next;
      for (const fn of listeners) fn(next);
    };
    window.mcpDesktop = {
      platform: "win32",
      arch: "x64",
      invoke: async (action, payload) => {
        window.__invokeLog.push({ action, payload });
        if (action === "getState") return window.__mockState;
        if (action === "updateDesktopSettings" || action === "updateSettings" || action === "saveSettings" || /guide|onboard/i.test(action)) {
          return window.__mockState;
        }
        if (action === "getLogs") return { records: [], totalCount: 0, truncated: false, omittedCount: 0 };
        if (action === "getGuide") return { content: "", preview: null };
        if (action === "getPeers") return { peers: [] };
        if (action === "listPendingQuestions") return { questions: [] };
        if (action === "getAgentQuotas") return { quotas: [] };
        if (action === "discoverLocalTools") return { skills: [], tools: [] };
        if (action === "installUpdate") {
          if (window.__mockState.updateInfo?.inPlaceEligible && !window.__mockState.updateInfo?.requiresRestart) {
            return { ok: true, inPlace: true, version: "0.3.0-beta.11", requiresRestart: false, tunnelKeptAlive: true };
          }
          if (!payload?.force && !payload?.confirmed && window.__mockState.activeTaskCount > 0) {
            return {
              ok: false,
              deferred: true,
              reason: "active_agent_tasks_running",
              activeTaskCount: 20,
              state: "ready_to_restart",
              requiresRestart: true,
              inPlaceEligible: false,
              updateMode: "hot",
              version: "0.3.0-beta.11",
              currentVersion: "0.3.0-beta.10",
              estimatedRestartSeconds: 8,
            };
          }
          return { ok: true, fastSwap: true, hotApplied: true, requiresRestart: true, inPlace: false };
        }
        if (action === "deferUpdateUntilIdle") {
          return { ok: true, deferred: true, deferredApplyVersion: payload?.version || "0.3.0-beta.11" };
        }
        if (action === "clearPostUpdateUi") {
          return { ok: true };
        }
        return { ok: true };
      },
      onState: (cb) => {
        listeners.push(cb);
        return () => {};
      },
      onLogLine: () => () => {},
      onUsage: () => () => {},
      onWindowActivity: () => () => {},
      onProtocolUri: () => () => {},
      onToast: () => () => {},
      onAuditEvent: () => () => {},
      onPeerEvent: () => () => {},
      onQuestionEvent: () => () => {},
    };
  });

  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(300);

  const verBtn = page.locator("footer button").filter({ hasText: "v0.3.0-beta.10" }).first();
  await verBtn.waitFor({ timeout: 8000 });
  const skipGuideBtn = page.getByRole("button", { name: "跳过" });
  if (await skipGuideBtn.isVisible().catch(() => false)) {
    await skipGuideBtn.click();
    await skipGuideBtn.waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
  }
  await verBtn.click({ force: true });
  await page.waitForSelector("[data-update-badges='true']", { timeout: 8000 });
  await page.waitForTimeout(150);

  // 1) Delta-restart honest badge: deduplicated, single line, no overflow.
  const deltaBadgeMetrics = await page.evaluate(() => {
    const row = document.querySelector("[data-update-badges='true']");
    const chip = document.querySelector("[data-update-mode-badge]");
    const rect = row.getBoundingClientRect();
    return {
      rowText: row.textContent || "",
      modeAttr: chip?.getAttribute("data-update-mode-badge"),
      modeText: chip?.textContent || "",
      scrollWidth: row.scrollWidth,
      clientWidth: row.clientWidth,
      height: rect.height,
    };
  });
  assert.equal(deltaBadgeMetrics.modeAttr, "delta-restart");
  assert.ok(deltaBadgeMetrics.modeText.includes("8"), `Expected ~8s restart hint, got: ${deltaBadgeMetrics.modeText}`);
  assert.ok(!deltaBadgeMetrics.modeText.includes("免重启"), `Restart delta badge must NOT claim 免重启: ${deltaBadgeMetrics.modeText}`);
  assert.ok(!deltaBadgeMetrics.rowText.includes("可更新"), `Redundant 可更新 chip should be deduplicated: ${deltaBadgeMetrics.rowText}`);
  assert.ok(deltaBadgeMetrics.height <= 36, `Badge row wrapped to multiple lines (height=${deltaBadgeMetrics.height})`);
  assert.ok(deltaBadgeMetrics.scrollWidth <= deltaBadgeMetrics.clientWidth + 1, "Badge row overflowed horizontally");
  if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "02-badges-delta-restart.png") });

  // 2) Click "立即更新" -> dark modal opens (NO window.confirm!), then cancel produces NO false cancel toast.
  await page.getByRole("button", { name: "立即更新" }).click();
  await page.waitForSelector("[data-update-restart-modal='true']", { timeout: 5000 });
  const modalText = await page.locator("[data-update-restart-modal='true']").innerText();
  assert.ok(modalText.includes("v0.3.0-beta.10 → v0.3.0-beta.11"));
  assert.ok(modalText.includes("20"));
  assert.ok(modalText.includes("8"));
  assert.ok(modalText.includes("立即重启更新"));
  assert.ok(modalText.includes("等任务空闲自动更新"));
  assert.ok(modalText.includes("取消"));
  assert.equal(await page.evaluate(() => window.__dialogCalls), 0, "window.confirm must never be called");
  if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "03-restart-confirm-modal.png") });

  await page.locator("[data-restart-modal-cancel='true']").click();
  await page.waitForSelector("[data-update-restart-modal='true']", { state: "detached", timeout: 3000 });
  const afterCancelToasts = await page.locator("[data-toast-item='true']").allInnerTexts();
  assert.equal(afterCancelToasts.some((s) => s.includes("取消更新下载")), false, `Cancel modal must NOT emit cancelledDownloadToast: ${afterCancelToasts.join("|")}`);

  // 3) Re-open modal -> click "等任务空闲自动更新" -> calls deferUpdateUntilIdle.
  await page.getByRole("button", { name: "立即更新" }).click();
  await page.waitForSelector("[data-update-restart-modal='true']", { timeout: 5000 });
  await page.locator("[data-restart-modal-defer='true']").click();
  await page.waitForTimeout(150);
  const deferCalled = await page.evaluate(() =>
    window.__invokeLog.some((x) => x.action === "deferUpdateUntilIdle" && x.payload?.version === "0.3.0-beta.11")
  );
  assert.equal(deferCalled, true, "deferUpdateUntilIdle IPC must be called");

  // 4) Switch to true in-place eligible -> honest zero-drop badge + clicking update with 20 tasks does NOT open modal.
  await page.evaluate(() => {
    window.__pushMockState({
      ...window.__mockState,
      updateInfo: {
        ...window.__mockState.updateInfo,
        inPlaceEligible: true,
        requiresRestart: false,
        inPlaceSkipReason: "",
        estimatedRestartSeconds: 0,
      },
    });
  });
  await page.waitForTimeout(150);
  const inPlaceBadge = await page.locator("[data-update-mode-badge]").getAttribute("data-update-mode-badge");
  const inPlaceText = await page.locator("[data-update-mode-badge]").innerText();
  assert.equal(inPlaceBadge, "in-place");
  assert.ok(inPlaceText.includes("免重启"), `True in-place badge should show 免重启: ${inPlaceText}`);
  if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "01-badges-inplace.png") });

  await page.getByRole("button", { name: "立即更新" }).click();
  await page.waitForTimeout(200);
  assert.equal(await page.locator("[data-update-restart-modal='true']").count(), 0, "In-place update must NOT open restart modal even with 20 active tasks");

  // 5) Simulate post-update relaunch while reconnecting (SYNCING): UU overlay covers screen, toast held until LINK ACTIVE, route restored to about.
  await page.evaluate(() => {
    const next = {
      ...window.__mockState,
      phase: "connecting",
      appVersion: "0.3.0-beta.11",
      postUpdateReturnView: "about",
      postUpdateExpectReconnect: true,
      postUpdateTargetVersion: "0.3.0-beta.11",
      postUpdateInPlace: false,
      justUpdated: { version: "0.3.0-beta.11", previousVersion: "0.3.0-beta.10" },
      updateInfo: {
        state: "idle",
        hasUpdate: false,
        currentVersion: "0.3.0-beta.11",
        latestVersion: "0.3.0-beta.11",
        updateMode: "",
        requiresRestart: false,
        inPlaceEligible: false,
        justUpdated: { version: "0.3.0-beta.11", previousVersion: "0.3.0-beta.10" },
      },
    };
    window.__mockState = next;
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  // Re-inject post-update state via fresh page with addInitScript for clean boot simulation.
  const page2 = await context.newPage();
  await page2.addInitScript(() => {
    const listeners = [];
    window.__mockState = {
      phase: "connecting",
      platform: "win32",
      arch: "x64",
      appVersion: "0.3.0-beta.11",
      publicOrigin: "",
      activeProvider: "cloudflare_auth",
      localUrl: "http://127.0.0.1:35037/mcp",
      secretKey: "demo-secret-key-should-not-flash",
      postUpdateReturnView: "about",
      postUpdateExpectReconnect: true,
      postUpdateTargetVersion: "0.3.0-beta.11",
      postUpdateInPlace: false,
      justUpdated: { version: "0.3.0-beta.11", previousVersion: "0.3.0-beta.10" },
      settings: {
        language: "zh",
        theme: "dark",
        connectionMode: "public",
        updatePolicy: "auto_hot_notify_restart",
        updateChannel: "preview",
        autoUpdate: true,
        autoCopyOnConnect: false,
        onboardingDone: true,
        onboardingDismissed: true,
        permissions: {},
        allowedRoots: [],
      },
      updateInfo: {
        state: "idle",
        hasUpdate: false,
        currentVersion: "0.3.0-beta.11",
        latestVersion: "0.3.0-beta.11",
        updateMode: "",
        requiresRestart: false,
        inPlaceEligible: false,
        justUpdated: { version: "0.3.0-beta.11", previousVersion: "0.3.0-beta.10" },
      },
    };
    window.__pushMockState = (next) => {
      window.__mockState = next;
      for (const fn of listeners) fn(next);
    };
    window.mcpDesktop = {
      platform: "win32",
      arch: "x64",
      invoke: async (action) => {
        if (action === "getState") return window.__mockState;
        if (action === "updateDesktopSettings" || action === "updateSettings" || action === "saveSettings" || /guide|onboard/i.test(action)) {
          return window.__mockState;
        }
        if (action === "getLogs") return { records: [], totalCount: 0, truncated: false, omittedCount: 0 };
        if (action === "getGuide") return { content: "", preview: null };
        if (action === "getPeers") return { peers: [] };
        if (action === "listPendingQuestions") return { questions: [] };
        if (action === "getAgentQuotas") return { quotas: [] };
        if (action === "discoverLocalTools") return { skills: [], tools: [] };
        return { ok: true };
      },
      onState: (cb) => {
        listeners.push(cb);
        return () => {};
      },
      onLogLine: () => () => {},
      onUsage: () => () => {},
      onWindowActivity: () => () => {},
      onProtocolUri: () => () => {},
      onToast: () => () => {},
      onAuditEvent: () => () => {},
      onPeerEvent: () => () => {},
      onQuestionEvent: () => () => {},
    };
  });
  await page2.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await page2.waitForSelector("[data-cutover-overlay='true']", { timeout: 8000 });
  const overlayMode = await page2.locator("[data-cutover-overlay='true']").getAttribute("data-cutover-mode");
  assert.equal(overlayMode, "reconnecting");
  // Arrival toast MUST NOT appear while still connecting (before LINK ACTIVE).
  const toastsWhileConnecting = await page2.locator("[data-toast-item='true']").allInnerTexts();
  assert.equal(toastsWhileConnecting.some((s) => s.includes("已升级至 v0.3.0-beta.11")), false, "Toast must wait for LINK ACTIVE");
  if (screenshotDir) await page2.screenshot({ path: path.join(screenshotDir, "04-uu-loading-overlay.png") });

  // Now simulate LINK ACTIVE (phase: "connected").
  await page2.evaluate(() => {
    window.__pushMockState({
      ...window.__mockState,
      phase: "connected",
      publicOrigin: "https://demo.localmcp.test",
    });
  });
  await page2.waitForSelector("[data-cutover-overlay='true']", { state: "detached", timeout: 5000 });
  await page2.waitForTimeout(200);
  const restoredText = await page2.locator("body").innerText();
  assert.ok(restoredText.includes("更新 / 关于"), "Must restore About page instead of Connect page");
  assert.ok(restoredText.includes("v0.3.0-beta.11"), "Restored About page must show new version v0.3.0-beta.11");
  const toastsAfterConnected = await page2.locator("[data-toast-item='true']").allInnerTexts();
  assert.ok(toastsAfterConnected.some((s) => s.includes("已升级至 v0.3.0-beta.11")), `Expected arrival toast after LINK ACTIVE, got: ${toastsAfterConnected.join("|")}`);
  if (screenshotDir) await page2.screenshot({ path: path.join(screenshotDir, "05-restored-about-new-version.png") });

  assert.equal(consoleErrors.length, 0, `Unexpected renderer errors: ${consoleErrors.join("; ")}`);
});
