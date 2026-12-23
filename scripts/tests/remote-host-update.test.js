import { skipOrFailPlaywright } from "./helpers/playwright-gate.js";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { createAgentHub } from "../../src/agents/hub.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAuthService } from "../../src/core/auth.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createUiRouter } from "../../src/ui/api.js";
import { UI_LOCALES } from "../../src/ui/copy.js";
import {
  compareSemverSimple,
  hasHostUpdateAvailable,
  isHostUpdateInProgress,
  isUpdateCheckStale,
  renderHostUpdateBannerMarkup,
  renderHostUpdateLoadingOverlayMarkup,
  renderHostUpdatePromptModalMarkup,
} from "../../src/ui/public/host-update-module.js";

const require = createRequire(import.meta.url);
const { RuntimeManager } = require("../../desktop/runtime-manager.cjs");

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function resolvePythonPlaywrightBin() {
  const candidates = process.platform === "win32" ? ["python", "py"] : ["python3", "python"];
  for (const bin of candidates) {
    const probeArgs = bin === "py" ? ["-3", "-c", "import playwright; print('ok')"] : ["-c", "import playwright; print('ok')"];
    const probe = spawnSync(bin, probeArgs, {
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
    });
    if (probe.status === 0 && String(probe.stdout || "").includes("ok")) {
      return bin;
    }
  }
  return "";
}

function runPythonAsync(bin, args, timeoutMs = 120000) {
  return new Promise((resolve) => {
    const finalArgs = bin === "py" ? ["-3", ...args] : args;
    const child = spawn(bin, finalArgs, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = [];
    const err = [];
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      try {
        child.kill();
      } catch {}
    }, timeoutMs);
    child.stdout?.on("data", (d) => out.push(d));
    child.stderr?.on("data", (d) => err.push(d));
    child.once("error", (e) => {
      clearTimeout(timer);
      resolve({ status: 1, stdout: "", stderr: String(e?.message || e) });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({
        status: killed ? 124 : Number(code ?? 1),
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

function makeUpdatePayload({
  currentVersion = "0.3.0",
  latestVersion = "0.3.1",
  state = "available",
  policy = "auto_hot_notify_restart",
  hasUpdate = true,
  downloading = false,
  verifying = false,
  applying = false,
  applyingVersion = "",
  applyStage = "",
  downloadProgress = 0,
  downloadedBytes = 0,
  totalBytes = 46_137_344,
  downloadSpeedBytesPerSec = 0,
  error = "",
  checkedAt = new Date().toISOString(),
  notes = ["支持一键远程更新并自动重连", "优化弱网状态恢复体验"],
  justUpdated = null,
} = {}) {
  return {
    state,
    policy,
    channel: "stable",
    updateChannel: "stable",
    autoUpdate: policy === "auto_hot_notify_restart",
    currentVersion,
    canApply: true,
    applying,
    applyingVersion,
    applyStage,
    justUpdated,
    updateInfo: {
      state,
      policy,
      currentVersion,
      latestVersion,
      hasUpdate,
      downloading,
      verifying,
      applying,
      applyingVersion,
      applyStage,
      downloadProgress,
      downloadedBytes,
      totalBytes,
      expectedBytes: totalBytes,
      downloadSpeedBytesPerSec,
      checkedAt,
      notes,
      notesI18n: {
        zh: notes,
        en: ["One-click remote update with automatic reconnect", "Improved weak-network recovery"],
      },
      summary: notes[0] || "",
      highlights: notes,
      releaseUrl: "https://github.com/ssesweb/local-mcp/releases/latest",
      releasePage: "https://github.com/ssesweb/local-mcp/releases/latest",
      ...(error ? { error } : {}),
      justUpdated,
    },
    ...(error ? { error } : {}),
  };
}

test("host-update-module version comparison, suppression when up-to-date, and overlay markup", () => {
  assert.equal(compareSemverSimple("0.3.1", "0.3.0"), 1);
  assert.equal(compareSemverSimple("0.3.0", "0.3.0"), 0);
  assert.equal(compareSemverSimple("0.3.1-beta.2", "0.3.1-beta.1"), 1);
  assert.equal(compareSemverSimple("0.3.1", "0.3.1-rc.1"), 1);

  const available = makeUpdatePayload({ currentVersion: "0.3.0", latestVersion: "0.3.1", hasUpdate: true });
  const upToDate = makeUpdatePayload({ currentVersion: "0.3.1", latestVersion: "0.3.1", state: "idle", hasUpdate: false });
  const disabled = makeUpdatePayload({ currentVersion: "0.3.0", latestVersion: "0.3.1", state: "disabled", policy: "disabled", hasUpdate: false });

  assert.equal(hasHostUpdateAvailable(available, "0.3.0"), true);
  assert.equal(hasHostUpdateAvailable(upToDate, "0.3.1"), false);
  assert.equal(hasHostUpdateAvailable(disabled, "0.3.0"), false);
  assert.equal(isHostUpdateInProgress(available), false);
  assert.equal(isHostUpdateInProgress(makeUpdatePayload({ downloading: true, state: "downloading" })), true);
  assert.equal(isHostUpdateInProgress(makeUpdatePayload({ applying: true, applyStage: "installing" })), true);
  assert.equal(isUpdateCheckStale({ updateInfo: { checkedAt: "" } }), true);
  assert.equal(isUpdateCheckStale({ updateInfo: { checkedAt: new Date().toISOString() } }), false);

  const wbZh = UI_LOCALES.zh.workbench;
  assert.equal(renderHostUpdatePromptModalMarkup({ open: true, updateStatus: upToDate, currentVersion: "0.3.1", copy: wbZh }), "");
  const promptHtml = renderHostUpdatePromptModalMarkup({
    open: true,
    updateStatus: available,
    currentVersion: "0.3.0",
    deviceName: "Workstation-A",
    locale: "zh",
    copy: wbZh,
  });
  assert.match(promptHtml, /v0\.3\.0/);
  assert.match(promptHtml, /v0\.3\.1/);
  assert.match(promptHtml, /data-action="start-host-update"/);
  assert.match(promptHtml, /data-action="dismiss-host-update-prompt"/);

  const bannerHtml = renderHostUpdateBannerMarkup({
    updateStatus: available,
    currentVersion: "0.3.0",
    dismissedModal: true,
    copy: wbZh,
  });
  assert.match(bannerHtml, /v0\.3\.0 → v0\.3\.1/);
  assert.equal(
    renderHostUpdateBannerMarkup({ updateStatus: upToDate, currentVersion: "0.3.1", dismissedModal: true, copy: wbZh }),
    ""
  );

  const dlOverlay = renderHostUpdateLoadingOverlayMarkup({
    flow: {
      active: true,
      phase: "downloading",
      fromVersion: "0.3.0",
      toVersion: "0.3.1",
      percent: 42,
      downloadedBytes: 19_293_798,
      totalBytes: 46_137_344,
      speedBytesPerSec: 5_452_595,
    },
    copy: wbZh,
  });
  assert.match(dlOverlay, /host-update-spinner-ring/);
  assert.match(dlOverlay, /42%/);
  assert.match(dlOverlay, /下载/);
  assert.match(dlOverlay, /安装/);
  assert.match(dlOverlay, /重启/);
  assert.match(dlOverlay, /重连/);

  const errOverlay = renderHostUpdateLoadingOverlayMarkup({
    flow: {
      active: true,
      phase: "error",
      failedPhase: "downloading",
      fromVersion: "0.3.0",
      toVersion: "0.3.1",
      error: "SHA-256 校验失败",
      retryable: true,
    },
    copy: wbZh,
  });
  assert.doesNotMatch(errOverlay, /host-update-spinner-ring/);
  assert.match(errOverlay, /SHA-256 校验失败/);
  assert.match(errOverlay, /data-action="retry-host-update"/);
  assert.match(errOverlay, /data-action="close-host-update-overlay"/);
});

test("remote controller UI update endpoints allow authorized owner directly and preserve user-segmented boundaries", async (t) => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-remote-upd-api-"));

  const secret = "remote-owner-update-secret-42";
  const config = createRuntimeConfig({
    cwd: tmpRoot,
    env: {
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      LOCAL_CONTROL_ROOTS: tmpRoot,
      LOCALMCP_RUNTIME_DIR: path.join(tmpRoot, "rt"),
      UI_LANGUAGE: "zh",
    },
  });
  const auth = createAuthService({ config });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  const agentHub = createAgentHub({ baseDir: path.join(tmpRoot, "hub"), defaultCwd: tmpRoot, providers: new Map() });

  let applyCalls = 0;
  let lastApplyArgs = null;
  let checkCalls = 0;
  let lastCheckArgs = null;
  let currentPayload = makeUpdatePayload({ currentVersion: "0.3.0", latestVersion: "0.3.1", state: "available" });
  const updateController = {
    getStatus: async () => currentPayload,
    checkUpdate: async (opts) => {
      checkCalls += 1;
      lastCheckArgs = opts;
      return currentPayload;
    },
    applyUpdate: async (opts) => {
      applyCalls += 1;
      lastApplyArgs = opts;
      currentPayload = makeUpdatePayload({
        currentVersion: "0.3.0",
        latestVersion: "0.3.1",
        state: "downloading",
        downloading: true,
        downloadProgress: 25,
      });
      return {
        ok: true,
        started: true,
        stage: "downloading",
        previousVersion: "0.3.0",
        targetVersion: "0.3.1",
        ...currentPayload,
      };
    },
  };

  const uiRouter = createUiRouter({
    config,
    auth,
    audit,
    agentHub,
    homeDir: tmpRoot,
    dbPath: "",
    enableRoomScheduleTimer: false,
    updateController,
  });

  const srv = http.createServer((req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    void uiRouter.handle(req, res, url).then((handled) => {
      if (!handled && !res.writableEnded) {
        res.writeHead(404).end();
      }
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(async () => {
    uiRouter.close();
    await agentHub.close();
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
    rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  });
  const origin = `http://127.0.0.1:${srv.address().port}`;

  // 1. Unauthenticated stranger is rejected by standard connection auth (401)
  const unauthApply = await fetch(`${origin}/api/ui/update/apply`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: "{}",
  });
  assert.equal(unauthApply.status, 401);
  assert.equal(applyCalls, 0);

  const unauthGetCheck = await fetch(`${origin}/api/ui/update-status?check=1`);
  assert.equal(unauthGetCheck.status, 401);
  assert.equal(checkCalls, 0);

  // 2. Authorized remote owner logs in via /api/ui/login and triggers check + apply directly without extra confirmation
  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ key: secret }),
  });
  assert.equal(loginRes.status, 200);
  const setCookie = loginRes.headers.get("set-cookie") || "";
  const cookiePair = setCookie.split(";")[0];
  assert.ok(cookiePair.includes("lmcp_ui_sess="));

  // Read-only silent probe via GET ?check=1 succeeds even behind a cross-port reverse proxy (Origin != Host)
  const silentGetCheckRes = await fetch(`${origin}/api/ui/update-status?check=1`, {
    method: "GET",
    headers: { cookie: cookiePair, origin: "http://127.0.0.1:65432" },
  });
  assert.equal(silentGetCheckRes.status, 200);
  const silentGetCheckJson = await silentGetCheckRes.json();
  assert.equal(silentGetCheckJson.ok, true);
  assert.equal(silentGetCheckJson.checked, true);
  assert.equal(silentGetCheckJson.updateInfo.latestVersion, "0.3.1");
  assert.equal(checkCalls, 1);
  assert.equal(lastCheckArgs.silent, true);
  assert.equal(lastCheckArgs.force, false);

  const checkRes = await fetch(`${origin}/api/ui/update/check`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: cookiePair, origin },
    body: JSON.stringify({ silent: false }),
  });
  assert.equal(checkRes.status, 200);
  const checkJson = await checkRes.json();
  assert.equal(checkJson.ok, true);
  assert.equal(checkJson.updateInfo.latestVersion, "0.3.1");
  assert.equal(checkCalls, 2);

  const applyRes = await fetch(`${origin}/api/ui/update/apply`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: cookiePair, origin },
    body: JSON.stringify({}),
  });
  assert.equal(applyRes.status, 200);
  const applyJson = await applyRes.json();
  assert.equal(applyJson.ok, true);
  assert.equal(applyJson.started, true);
  assert.equal(applyJson.stage, "downloading");
  assert.equal(applyCalls, 1);
  assert.equal(lastApplyArgs.force, true);

  const statusRes = await fetch(`${origin}/api/ui/update-status`, {
    headers: { cookie: cookiePair },
  });
  assert.equal(statusRes.status, 200);
  const statusJson = await statusRes.json();
  assert.equal(statusJson.updateInfo.downloading, true);
  assert.equal(statusJson.updateInfo.downloadProgress, 25);

  // 3. Readonly peer context and external contacts (contactType=contact) remain blocked by existing user-segmented boundaries (403)
  const invokePeerUpdateReq = async (pathname, peerContext, method = "POST") => {
    let status = 0;
    let bodyText = "";
    const mockRes = {
      statusCode: 0,
      headers: {},
      writableEnded: false,
      writeHead(code, headers) {
        status = code;
        this.statusCode = code;
        this.headers = headers || {};
      },
      end(chunk) {
        if (chunk) bodyText += String(chunk);
        this.writableEnded = true;
      },
    };
    await uiRouter.handle(
      {
        method,
        url: pathname,
        headers: { host: `127.0.0.1:${srv.address().port}` },
        socket: { remoteAddress: "127.0.0.1" },
      },
      mockRes,
      new URL(`${origin}${pathname}`),
      { peerContext }
    );
    let json = null;
    try {
      json = bodyText ? JSON.parse(bodyText) : null;
    } catch {}
    return { status, json };
  };

  const readonlyApply = await invokePeerUpdateReq("/api/ui/update/apply", {
    deviceId: "peer-ro",
    permission: "readonly",
    localRecord: { deviceId: "peer-ro", contactType: "device" },
  });
  assert.equal(readonlyApply.status, 403);
  assert.equal(readonlyApply.json?.code, "PEER_PERMISSION_DENIED");
  assert.equal(applyCalls, 1);

  const externalContactRoApply = await invokePeerUpdateReq("/api/ui/update/apply", {
    deviceId: "ext-contact-ro",
    permission: "readonly",
    localRecord: { deviceId: "ext-contact-ro", contactType: "contact" },
  });
  assert.equal(externalContactRoApply.status, 403);
  assert.equal(applyCalls, 1);

  const externalContactRwApply = await invokePeerUpdateReq("/api/ui/update/apply", {
    deviceId: "ext-contact-rw",
    permission: "readwrite",
    localRecord: { deviceId: "ext-contact-rw", contactType: "contact" },
  });
  assert.equal(externalContactRwApply.status, 403);
  assert.equal(externalContactRwApply.json?.code, "CONTACT_SCOPE_DENIED");
  assert.equal(applyCalls, 1);

  const externalContactCheck = await invokePeerUpdateReq("/api/ui/update/check", {
    deviceId: "ext-contact-rw",
    permission: "readwrite",
    localRecord: { deviceId: "ext-contact-rw", contactType: "contact" },
  });
  assert.equal(externalContactCheck.status, 403);
  assert.equal(externalContactCheck.json?.code, "CONTACT_SCOPE_DENIED");

  const externalContactGetCheck = await invokePeerUpdateReq(
    "/api/ui/update-status?check=1",
    {
      deviceId: "ext-contact-rw",
      permission: "readwrite",
      localRecord: { deviceId: "ext-contact-rw", contactType: "contact" },
    },
    "GET"
  );
  assert.equal(externalContactGetCheck.status, 403);
  assert.equal(externalContactGetCheck.json?.code, "CONTACT_SCOPE_DENIED");
  assert.equal(checkCalls, 2);
});

test("real Desktop RuntimeManager IPC asyncStart updates non-blockingly, reports live stages, and surfaces errors cleanly", async (t) => {
  const sandbox = mkdtempSync(path.join(os.tmpdir(), "lmcp-remote-upd-ipc-"));

  const assetName =
    process.platform === "darwin"
      ? "LocalMCP-9.9.2-mac-arm64.zip"
      : process.platform === "linux"
        ? "LocalMCP-9.9.2-linux-x64.AppImage"
        : "LocalMCP-9.9.2-win-x64.msi";
  const payloadBytes = Buffer.from("REAL-IPC-TEST-INSTALLER-PAYLOAD-V992");
  const payloadSha = createHash("sha256").update(payloadBytes).digest("hex");
  let failChecksumOnce = false;
  let srvOrigin = "";

  const mockSrv = http.createServer((req, res) => {
    if (req.url === "/version.json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          version: "9.9.2",
          notes: ["Async one-click remote update verified"],
          notesI18n: { zh: ["支持异步一键远程更新"], en: ["Async one-click remote update verified"] },
          releasePage: `${srvOrigin}/releases`,
          downloads: {
            winSetup: `${srvOrigin}/LocalMCP-9.9.2-win-x64.msi`,
            macZip: `${srvOrigin}/LocalMCP-9.9.2-mac-arm64.zip`,
            linuxAppImage: `${srvOrigin}/LocalMCP-9.9.2-linux-x64.AppImage`,
            checksums: `${srvOrigin}/SHA256SUMS.txt`,
          },
        })
      );
      return;
    }
    if (req.url === "/SHA256SUMS.txt") {
      const sha = failChecksumOnce ? "0".repeat(64) : payloadSha;
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(
        `${sha}  LocalMCP-9.9.2-win-x64.msi\n${sha}  LocalMCP-9.9.2-mac-arm64.zip\n${sha}  LocalMCP-9.9.2-linux-x64.AppImage\n`
      );
      return;
    }
    if (req.url === `/${assetName}`) {
      if (req.method === "HEAD") {
        res.writeHead(200, { "content-length": String(payloadBytes.length) }).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(payloadBytes.length) }).end(payloadBytes);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => mockSrv.listen(0, "127.0.0.1", r));
  srvOrigin = `http://127.0.0.1:${mockSrv.address().port}`;

  const desktopDataDir = path.join(sandbox, "desktop-rt");
  const manager = new RuntimeManager(REPO_ROOT, {
    dataDir: desktopDataDir,
    isBundled: true,
    mode: "installed",
    updateSources: [`${srvOrigin}/version.json`],
    allowLoopbackPatchForTests: true,
    downloadRetryDelaysMs: [10],
  });
  t.after(async () => {
    await manager.dispose();
    mockSrv.closeAllConnections?.();
    await new Promise((r) => mockSrv.close(r));
    rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  });
  manager.nodeBinary = process.execPath;
  manager.saveSettings({ connectionMode: "local", language: "zh", allowedRoots: [desktopDataDir] });

  const applyEvents = [];
  manager.on("request-full-apply", (prep) => applyEvents.push(prep));

  try {
    const rtState = await manager.startSession();
    assert.equal(rtState.phase, "connected", rtState.errorMessage);
    const uiOrigin = `http://127.0.0.1:${rtState.sessionPort}`;

    // 1. Check via real /api/ui/update/check -> supervisor IPC
    const checkRes = await fetch(`${uiOrigin}/api/ui/update/check`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: uiOrigin },
      body: JSON.stringify({ silent: false }),
    });
    assert.equal(checkRes.status, 200);
    const checkJson = await checkRes.json();
    assert.equal(checkJson.ok, true);
    assert.equal(checkJson.canApply, true);
    assert.equal(checkJson.updateInfo.hasUpdate, true);
    assert.equal(checkJson.updateInfo.latestVersion, "9.9.2");

    // 2. First test checksum mismatch error capture -> never stuck spinning
    failChecksumOnce = true;
    const failApplyRes = await fetch(`${uiOrigin}/api/ui/update/apply`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: uiOrigin },
      body: JSON.stringify({ recheck: true }),
    });
    assert.equal(failApplyRes.status, 200);
    const failStart = await failApplyRes.json();
    assert.equal(failStart.ok, true);
    assert.equal(failStart.started, true);

    let errStatus = null;
    for (let i = 0; i < 60; i += 1) {
      const stRes = await fetch(`${uiOrigin}/api/ui/update-status`);
      const stJson = await stRes.json();
      if (!stJson.applying && !stJson.updateInfo.downloading && !stJson.updateInfo.verifying && stJson.updateInfo.error) {
        errStatus = stJson;
        break;
      }
      await delay(50);
    }
    assert.ok(errStatus, "Expected failure status to surface cleanly after checksum mismatch");
    assert.match(errStatus.updateInfo.error, /SHA-256|校验|失败/i);
    assert.equal(applyEvents.length, 0);

    // 3. Retry with valid checksum -> non-blocking start, live status progresses, emits request-full-apply!
    failChecksumOnce = false;
    const okApplyRes = await fetch(`${uiOrigin}/api/ui/update/apply`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: uiOrigin },
      body: JSON.stringify({ rotateSource: true, recheck: true }),
    });
    assert.equal(okApplyRes.status, 200);
    const okStart = await okApplyRes.json();
    assert.equal(okStart.ok, true);
    assert.equal(okStart.started, true);

    let sawApplyingStage = false;
    for (let i = 0; i < 80; i += 1) {
      const stRes = await fetch(`${uiOrigin}/api/ui/update-status`);
      const stJson = await stRes.json();
      if (stJson.applying || stJson.applyStage === "installing" || stJson.applyStage === "restarting") {
        sawApplyingStage = true;
      }
      if (applyEvents.length > 0 && sawApplyingStage) break;
      await delay(50);
    }
    assert.equal(applyEvents.length, 1, "Expected desktop supervisor to emit request-full-apply");
    assert.equal(sawApplyingStage, true, "Expected /api/ui/update-status to report live applying/installing/restarting stage");
  } finally {
    await manager.dispose();
  }
});

test("Remote Workbench Playwright E2E: up-to-date silence, UU-Remote detect->click->spin->reconnect->vNew, failure+retry, timeout guard, and viewport check", async (t) => {
  const pyBin = resolvePythonPlaywrightBin();
  if (!pyBin) {
    skipOrFailPlaywright(t, "Python playwright package is unavailable in this environment");
    return;
  }

  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-remote-upd-e2e-"));
  const evidenceDir = String(process.env.LMCP_UPDATE_EVIDENCE_DIR || "").trim();
  if (evidenceDir) {
    mkdirSync(evidenceDir, { recursive: true });
  }

  const secret = "e2e-remote-update-secret-7788";
  const config = createRuntimeConfig({
    cwd: tmpRoot,
    env: {
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      LOCAL_CONTROL_ROOTS: tmpRoot,
      LOCALMCP_RUNTIME_DIR: path.join(tmpRoot, "rt"),
      UI_LANGUAGE: "zh",
      MCP_SERVER_NAME: "Workstation-Office",
    },
  });
  const auth = createAuthService({ config });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  const agentHub = createAgentHub({ baseDir: path.join(tmpRoot, "hub"), defaultCwd: tmpRoot, providers: new Map() });

  // Scenario driver controlled via /__test/scenario endpoint for deterministic multi-scenario verification
  const sim = {
    mode: "up_to_date", // up_to_date | happy | fail_then_retry | reconnect_timeout
    currentVersion: "0.3.0",
    latestVersion: "0.3.0",
    hasUpdate: false,
    state: "idle",
    downloading: false,
    verifying: false,
    applying: false,
    applyingVersion: "",
    applyStage: "",
    downloadProgress: 0,
    downloadedBytes: 0,
    totalBytes: 46_137_344,
    downloadSpeedBytesPerSec: 0,
    error: "",
    justUpdated: null,
    pollCount: 0,
    applyCount: 0,
    lastRotateSource: false,
    simulateOffline: false,
  };

  function resetSim(mode) {
    sim.mode = mode;
    sim.pollCount = 0;
    sim.applyCount = 0;
    sim.lastRotateSource = false;
    sim.simulateOffline = false;
    sim.downloading = false;
    sim.verifying = false;
    sim.applying = false;
    sim.applyingVersion = "";
    sim.applyStage = "";
    sim.downloadProgress = 0;
    sim.downloadedBytes = 0;
    sim.downloadSpeedBytesPerSec = 0;
    sim.error = "";
    sim.justUpdated = null;
    if (mode === "up_to_date") {
      sim.currentVersion = "0.3.0";
      sim.latestVersion = "0.3.0";
      sim.hasUpdate = false;
      sim.state = "idle";
    } else {
      sim.currentVersion = "0.3.0";
      sim.latestVersion = "0.3.1";
      sim.hasUpdate = true;
      sim.state = "available";
    }
  }

  function snapshotSim() {
    return makeUpdatePayload({
      currentVersion: sim.currentVersion,
      latestVersion: sim.latestVersion,
      state: sim.state,
      hasUpdate: sim.hasUpdate,
      downloading: sim.downloading,
      verifying: sim.verifying,
      applying: sim.applying,
      applyingVersion: sim.applyingVersion,
      applyStage: sim.applyStage,
      downloadProgress: sim.downloadProgress,
      downloadedBytes: sim.downloadedBytes,
      totalBytes: sim.totalBytes,
      downloadSpeedBytesPerSec: sim.downloadSpeedBytesPerSec,
      error: sim.error,
      justUpdated: sim.justUpdated,
    });
  }

  const updateController = {
    getStatus: async ({ live }) => {
      if (live && sim.applyCount > 0 && sim.state !== "idle" && sim.state !== "error") {
        sim.pollCount += 1;
        if (sim.mode === "happy" || (sim.mode === "fail_then_retry" && sim.applyCount >= 2)) {
          if (sim.pollCount === 1) {
            sim.state = "downloading";
            sim.downloading = true;
            sim.downloadProgress = 42;
            sim.downloadedBytes = 19_293_798;
            sim.downloadSpeedBytesPerSec = 5_452_595;
          } else if (sim.pollCount === 2) {
            sim.state = "verifying";
            sim.downloading = false;
            sim.verifying = true;
            sim.downloadProgress = 100;
            sim.downloadedBytes = sim.totalBytes;
            sim.downloadSpeedBytesPerSec = 0;
          } else if (sim.pollCount === 3) {
            sim.state = "ready_to_restart";
            sim.verifying = false;
            sim.applying = true;
            sim.applyingVersion = "0.3.1";
            sim.applyStage = "installing";
          } else if (sim.pollCount === 4) {
            sim.applyStage = "restarting";
            sim.simulateOffline = true;
          } else if (sim.pollCount === 5) {
            sim.simulateOffline = true;
          } else if (sim.pollCount >= 6) {
            sim.simulateOffline = false;
            sim.currentVersion = "0.3.1";
            sim.latestVersion = "0.3.1";
            sim.hasUpdate = false;
            sim.state = "idle";
            sim.downloading = false;
            sim.verifying = false;
            sim.applying = false;
            sim.applyingVersion = "";
            sim.applyStage = "";
            sim.justUpdated = {
              version: "0.3.1",
              previousVersion: "0.3.0",
              updatedAt: new Date().toISOString(),
              summary: "一键远程更新完成",
              highlights: ["支持一键远程更新并自动重连"],
            };
          }
        } else if (sim.mode === "fail_then_retry" && sim.applyCount === 1) {
          if (sim.pollCount === 1) {
            sim.state = "downloading";
            sim.downloading = true;
            sim.downloadProgress = 35;
            sim.downloadedBytes = 16_000_000;
            sim.downloadSpeedBytesPerSec = 4_200_000;
          } else {
            sim.state = "error";
            sim.downloading = false;
            sim.verifying = false;
            sim.applying = false;
            sim.applyStage = "";
            sim.error = "安装包 SHA-256 校验失败，请切换镜像重试";
          }
        } else if (sim.mode === "reconnect_timeout") {
          sim.applying = true;
          sim.applyStage = "restarting";
          sim.simulateOffline = true;
        }
      }
      return snapshotSim();
    },
    checkUpdate: async () => snapshotSim(),
    applyUpdate: async ({ rotateSource }) => {
      sim.applyCount += 1;
      sim.pollCount = 0;
      sim.lastRotateSource = Boolean(rotateSource);
      sim.simulateOffline = false;
      sim.error = "";
      sim.state = "downloading";
      sim.downloading = true;
      sim.verifying = false;
      sim.applying = false;
      sim.applyingVersion = "0.3.1";
      sim.applyStage = "downloading";
      sim.downloadProgress = 12;
      sim.downloadedBytes = 5_500_000;
      sim.downloadSpeedBytesPerSec = 4_800_000;
      return {
        ok: true,
        started: true,
        stage: "downloading",
        previousVersion: sim.currentVersion,
        targetVersion: "0.3.1",
        ...snapshotSim(),
      };
    },
  };

  const uiRouter = createUiRouter({
    config,
    auth,
    audit,
    agentHub,
    homeDir: tmpRoot,
    dbPath: "",
    enableRoomScheduleTimer: false,
    updateController,
  });

  const srv = http.createServer((req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    if (url.pathname === "/__test/scenario" && req.method === "POST") {
      let raw = "";
      req.on("data", (c) => {
        raw += c;
      });
      req.on("end", () => {
        const body = raw ? JSON.parse(raw) : {};
        resetSim(String(body.mode || "up_to_date"));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, mode: sim.mode }));
      });
      return;
    }
    if (url.pathname === "/__test/sim-state" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ applyCount: sim.applyCount, lastRotateSource: sim.lastRotateSource, currentVersion: sim.currentVersion }));
      return;
    }
    if (url.pathname === "/api/ui/update-status" && sim.simulateOffline) {
      if (sim.mode === "happy" || (sim.mode === "fail_then_retry" && sim.applyCount >= 2)) {
        sim.pollCount += 1;
        if (sim.pollCount >= 6) {
          sim.simulateOffline = false;
          sim.currentVersion = "0.3.1";
          sim.latestVersion = "0.3.1";
          sim.hasUpdate = false;
          sim.state = "idle";
          sim.downloading = false;
          sim.verifying = false;
          sim.applying = false;
          sim.applyingVersion = "";
          sim.applyStage = "";
          sim.justUpdated = { version: "0.3.1", previousVersion: "0.3.0", updatedAt: new Date().toISOString() };
        }
      }
      if (sim.simulateOffline) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, code: "PEER_OFFLINE", error: "Host restarting" }));
        return;
      }
    }
    void uiRouter.handle(req, res, url).then((handled) => {
      if (!handled && !res.writableEnded) {
        res.writeHead(404).end();
      }
    });
  });
  srv.on("upgrade", (req, socket, head) => {
    uiRouter.handleUpgrade(req, socket, head);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(async () => {
    uiRouter.close();
    await agentHub.close();
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
    rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  });
  const origin = `http://127.0.0.1:${srv.address().port}`;

  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ key: secret }),
  });
  assert.equal(loginRes.status, 200);
  const setCookie = loginRes.headers.get("set-cookie") || "";
  const cookiePair = setCookie.split(";", 1)[0];
  assert.ok(cookiePair.includes("="), `Missing session cookie: ${setCookie}`);

  const pyScript = path.join(tmpRoot, "verify_remote_update_e2e.py");
  writeFileSync(
    pyScript,
    `
import json, os, sys, urllib.request
from playwright.sync_api import sync_playwright

origin = sys.argv[1]
cookie_pair = sys.argv[2]
evidence_dir = sys.argv[3] if len(sys.argv) > 3 else ""
ck_name, ck_val = cookie_pair.split("=", 1)

def set_scenario(mode):
    req = urllib.request.Request(
        f"{origin}/__test/scenario",
        data=json.dumps({"mode": mode}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=5) as r:
        assert r.status == 200

def get_sim_state():
    with urllib.request.urlopen(f"{origin}/__test/sim-state", timeout=5) as r:
        return json.loads(r.read().decode("utf-8"))

def snap(page, name):
    if evidence_dir:
        page.screenshot(path=os.path.join(evidence_dir, f"{name}.png"), full_page=False)

def open_authenticated_remote(browser, viewport, init_script=""):
    ctx = browser.new_context(viewport=viewport)
    ctx.add_cookies([{"name": ck_name, "value": ck_val, "url": origin}])
    page = ctx.new_page()
    if init_script:
        page.add_init_script(init_script)
    page.add_init_script("localStorage.setItem('lmcp_ui_lang', 'zh'); localStorage.setItem('lmcp_ui_theme', 'dark');")
    page.goto(f"{origin}/remote/chat", wait_until="domcontentloaded")
    page.wait_for_selector("#cockpit-body", timeout=15000)
    return ctx, page

with sync_playwright() as p:
    browser = p.chromium.launch()
    page_errors = []
    unexpected_console_errors = []

    def attach_error_hook(page):
        def on_console(m):
            if m.type == "error":
                txt = str(m.text or "")
                if "503 (Service Unavailable)" in txt:
                    return
                unexpected_console_errors.append(txt)
        page.on("console", on_console)
        page.on("pageerror", lambda e: page_errors.append(str(e)))

    # 1. Up-to-date host must NOT disturb user
    set_scenario("up_to_date")
    ctx1, p1 = open_authenticated_remote(browser, {"width": 1440, "height": 900})
    attach_error_hook(p1)
    p1.wait_for_timeout(450)
    assert p1.locator("[data-host-update-prompt]").count() == 0, "Up-to-date host must not show prompt"
    assert p1.locator("[data-host-update-banner]").count() == 0, "Up-to-date host must not show banner"
    assert p1.locator("[data-host-update-overlay]").count() == 0, "Up-to-date host must not show overlay"
    ctx1.close()

    # 2. Happy path: detect -> prompt (v0.3.0 -> v0.3.1) -> click -> downloading -> installing -> restarting/reconnecting -> completed -> auto back to workbench showing v0.3.1
    set_scenario("happy")
    ctx2, p2 = open_authenticated_remote(
        browser,
        {"width": 1440, "height": 900},
        "window.__LMCP_UPDATE_TIMINGS = { pollIntervalMs: 200, reconnectPollIntervalMs: 200, completeHoldMs: 600 };",
    )
    attach_error_hook(p2)

    p2.wait_for_selector("[data-host-update-prompt]", timeout=10000)
    prompt_text = p2.locator("[data-host-update-prompt]").inner_text()
    assert "v0.3.0" in prompt_text and "v0.3.1" in prompt_text, f"Prompt missing version diff: {prompt_text}"
    layout_prompt = p2.evaluate("""() => {
      const ov = document.documentElement.scrollWidth <= window.innerWidth;
      const card = document.querySelector('.host-update-prompt-card');
      const rect = card.getBoundingClientRect();
      return { ov, inView: rect.left >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight };
    }""")
    assert layout_prompt["ov"] and layout_prompt["inView"], f"Prompt layout failed: {layout_prompt}"
    snap(p2, "01-update-prompt-v030-to-v031")

    # Click Later -> banner appears, clicking Update Now launches overlay directly
    p2.click('[data-action="dismiss-host-update-prompt"]')
    p2.wait_for_selector("[data-host-update-banner]", timeout=5000)
    banner_txt = p2.locator("[data-host-update-banner]").inner_text()
    assert "v0.3.0" in banner_txt and "v0.3.1" in banner_txt, f"Banner missing versions: {banner_txt}"

    p2.click('[data-host-update-banner] [data-action="start-host-update"]')
    p2.wait_for_selector("[data-host-update-overlay]", timeout=5000)

    seen_phases = []
    captured_dl = False
    captured_install = False
    captured_reconnect = False
    captured_done = False

    for _ in range(90):
        phase = p2.evaluate("() => document.querySelector('[data-host-update-overlay]')?.getAttribute('data-host-update-phase') || ''")
        if not phase:
            break
        if not seen_phases or seen_phases[-1] != phase:
            seen_phases.append(phase)
        if phase == "downloading" and not captured_dl:
            txt = p2.evaluate("() => document.querySelector('[data-host-update-overlay]')?.innerText || ''")
            if "42%" in txt or "12%" in txt:
                snap(p2, "02-loading-downloading")
                captured_dl = True
        if phase == "installing" and not captured_install:
            snap(p2, "03-loading-installing")
            captured_install = True
        if phase in ("restarting", "reconnecting") and not captured_reconnect:
            snap(p2, "04-loading-reconnecting")
            captured_reconnect = True
        if phase == "completed" and not captured_done:
            snap(p2, "05-loading-completed-v031")
            captured_done = True
        p2.wait_for_timeout(120)

    assert p2.locator("[data-host-update-overlay]").count() == 0, f"Overlay did not auto-close after completion; seen={seen_phases}"
    assert "downloading" in seen_phases, f"Missing downloading phase: {seen_phases}"
    assert any(x in seen_phases for x in ("installing", "restarting", "reconnecting")), f"Missing install/restart/reconnect phase: {seen_phases}"
    assert "completed" in seen_phases, f"Missing completed phase: {seen_phases}"
    assert p2.locator("[data-host-update-prompt]").count() == 0, "Prompt must stay gone after reaching v0.3.1"

    # Navigate to Settings -> About and verify new version v0.3.1 is shown in workbench
    p2.click('#desktop-left-rail [data-mobile-tab="me"]')
    p2.wait_for_selector('[data-action="me-open-subview"][data-me-subview="about"]', timeout=5000)
    p2.click('[data-action="me-open-subview"][data-me-subview="about"]')
    p2.wait_for_selector("[data-host-update-settings-row]", timeout=5000)
    about_row_txt = p2.locator("[data-host-update-settings-row]").inner_text()
    assert "v0.3.1" in about_row_txt, f"About row must show updated version v0.3.1, got: {about_row_txt}"
    snap(p2, "06-workbench-back-showing-v031")
    ctx2.close()

    # 3. Failure gives explicit reason + Retry succeeds with rotateSource=true
    set_scenario("fail_then_retry")
    ctx3, p3 = open_authenticated_remote(
        browser,
        {"width": 1440, "height": 900},
        "window.__LMCP_UPDATE_TIMINGS = { pollIntervalMs: 140, reconnectPollIntervalMs: 140, completeHoldMs: 350 };",
    )
    attach_error_hook(p3)
    p3.wait_for_selector("[data-host-update-prompt]", timeout=10000)
    p3.click('[data-host-update-prompt] [data-action="start-host-update"]')
    p3.wait_for_selector('[data-host-update-overlay][data-host-update-phase="error"]', timeout=10000)
    err_reason = p3.locator("[data-host-update-error-reason]").inner_text()
    assert "SHA-256" in err_reason, f"Expected explicit failure reason, got: {err_reason}"
    assert p3.locator(".host-update-spinner-ring").count() == 0, "Spinner must stop on error"
    assert p3.locator('[data-action="retry-host-update"]').is_visible()
    assert p3.locator('[data-action="close-host-update-overlay"]').is_visible()
    snap(p3, "07-failure-reason-and-retry")

    p3.click('[data-action="retry-host-update"]')
    retry_phases = []
    for _ in range(90):
        ph3 = p3.evaluate("() => document.querySelector('[data-host-update-overlay]')?.getAttribute('data-host-update-phase') || ''")
        if not ph3:
            break
        if not retry_phases or retry_phases[-1] != ph3:
            retry_phases.append(ph3)
        p3.wait_for_timeout(100)
    sim_state = get_sim_state()
    assert p3.locator("[data-host-update-overlay]").count() == 0, f"Retry overlay did not auto-close; retry_phases={retry_phases} sim={sim_state}"
    assert "completed" in retry_phases, f"Retry missed completed phase; retry_phases={retry_phases} sim={sim_state}"
    assert sim_state["applyCount"] == 2 and sim_state["lastRotateSource"] is True, f"Retry did not rotate source: {sim_state}"
    ctx3.close()

    # 4. Reconnect timeout protection (never spins forever) + Mobile 375x812 zero overflow check
    set_scenario("reconnect_timeout")
    ctx4, p4 = open_authenticated_remote(
        browser,
        {"width": 375, "height": 812},
        "window.__LMCP_UPDATE_TIMINGS = { pollIntervalMs: 100, reconnectPollIntervalMs: 100, reconnectTimeoutMs: 650 };",
    )
    attach_error_hook(p4)
    p4.wait_for_selector("[data-host-update-prompt]", timeout=10000)
    mob_ov_prompt = p4.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth")
    assert mob_ov_prompt, "Mobile prompt caused horizontal overflow"
    p4.click('[data-host-update-prompt] [data-action="start-host-update"]')
    p4.wait_for_selector('[data-host-update-overlay][data-host-update-phase="error"]', timeout=10000)
    timeout_reason = p4.locator("[data-host-update-error-reason]").inner_text()
    assert "超时" in timeout_reason or "timed out" in timeout_reason.lower(), f"Expected timeout reason, got: {timeout_reason}"
    mob_ov_err = p4.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth")
    assert mob_ov_err, "Mobile error overlay caused horizontal overflow"
    snap(p4, "08-mobile-timeout-error-retry")
    p4.click('[data-action="close-host-update-overlay"]')
    assert p4.locator("[data-host-update-overlay]").count() == 0, "Back to workbench button must close error overlay"
    ctx4.close()

    browser.close()
    assert len(page_errors) == 0, f"Unexpected page errors: {page_errors}"
    assert len(unexpected_console_errors) == 0, f"Unexpected browser console errors: {unexpected_console_errors}"
    print("E2E_REMOTE_HOST_UPDATE_OK", json.dumps({"seen_phases": seen_phases}))
`,
    "utf8"
  );

  const res = await runPythonAsync(pyBin, [pyScript, origin, cookiePair, evidenceDir], 120000);
  assert.equal(res.status, 0, `Playwright E2E failed (exit=${res.status}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  assert.match(res.stdout, /E2E_REMOTE_HOST_UPDATE_OK/);
});

test("UI changelog surfaces display all 14+ items safely in scrollable containers without truncation", async () => {
  const { readFileSync } = await import("node:fs");
  const { registerHooks } = await import("node:module");
  const { parseReleaseNotesBlocks, renderReleaseNotesHtml } = await import("../../src/ui/public/release-notes.js");
  const { pickLocalizedHostReleaseNotes } = await import("../../src/ui/public/host-update-module.js");

  const manyNotes = Array.from({ length: 14 }, (_, idx) => `修复与优化条目 ${idx + 1}: **加粗** \`code-${idx + 1}\``);
  manyNotes.push("安全转义校验 <script>alert(1)</script> [bad](javascript:alert(2)) [good](https://example.com/rel)");
  const technicalDetails = [
    "fix(ui): raw commit one (1111111)",
    "feat(bots): raw commit two (2222222)",
  ];
  const updateStatus = makeUpdatePayload({
    currentVersion: "0.3.1-beta.13",
    latestVersion: "0.3.1-beta.14",
    notes: manyNotes,
  });
  updateStatus.updateInfo.notesI18n = { zh: manyNotes, en: manyNotes };
  updateStatus.updateInfo.summary = "共 15 项核心更新";
  updateStatus.updateInfo.summaryI18n = { zh: "共 15 项核心更新", en: "15 key updates" };
  updateStatus.updateInfo.technicalDetails = technicalDetails;

  // 1. Host update helper and prompt modal keep every single note inside scrollable container
  const picked = pickLocalizedHostReleaseNotes(updateStatus, "zh");
  assert.equal(picked.notes.length, 15);
  assert.deepEqual(picked.technicalDetails, technicalDetails);

  const promptHtml = renderHostUpdatePromptModalMarkup({
    open: true,
    updateStatus,
    currentVersion: "0.3.1-beta.13",
    deviceName: "Workstation-B",
    locale: "zh",
    copy: UI_LOCALES.zh.workbench,
  });
  assert.ok(promptHtml.includes('data-release-notes-scroll="true"'));
  for (let i = 1; i <= 14; i += 1) {
    assert.ok(promptHtml.includes(`修复与优化条目 ${i}`), `host prompt modal dropped note ${i}`);
  }
  assert.ok(promptHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!promptHtml.includes("<script>alert(1)</script>"));
  assert.ok(!promptHtml.includes('href="javascript:'));
  assert.ok(promptHtml.includes('href="https://example.com/rel"'));
  assert.ok(promptHtml.includes("<details class=\"rn-details\">"));
  assert.ok(!promptHtml.includes("<details class=\"rn-details\" open"));
  assert.ok(promptHtml.includes("1111111"));

  // 2. Structured markdown parsing renders headings, bullets, links, and collapsed <details> safely
  const structuredMd = [
    "#### 本版亮点",
    "- 支持完整更新日志滚动显示",
    "#### 修复与优化",
    "##### 界面与交互",
    "- 修复列表锚点丢数据",
    "#### 更新提示",
    "- 检测到 Android 原生变动，请安装最新 APK。",
    "<details>",
    "<summary><b>完整提交明细 (Technical Details)</b></summary>",
    "- **Fix(ui)**: raw commit (abcdef1)",
    "</details>",
  ].join("\n");
  const blocks = parseReleaseNotesBlocks(structuredMd);
  assert.equal(blocks[0].type, "heading");
  assert.equal(blocks[0].level, 4);
  assert.ok(blocks.some((b) => b.type === "heading" && b.level === 5 && b.text === "界面与交互"));
  assert.ok(blocks.some((b) => b.type === "details" && b.items.length === 1));
  const structuredHtml = renderReleaseNotesHtml(structuredMd, { locale: "zh" });
  assert.ok(structuredHtml.includes('<h4 class="rn-heading is-section">本版亮点</h4>'));
  assert.ok(structuredHtml.includes('<h5 class="rn-heading is-group">界面与交互</h5>'));
  assert.ok(structuredHtml.includes('<details class="rn-details">'));

  // 3. Web About subview renders all 15 items without slicing to 6
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("/assets/")) {
        return {
          shortCircuit: true,
          url: new URL(`../../src/ui/public/${specifier.slice("/assets/".length)}`, import.meta.url).href,
        };
      }
      return nextResolve(specifier, context);
    },
  });
  const { renderMobileMeTabMarkup } = await import("../../src/ui/public/mobile-tabs-module.js");
  const aboutHtml = renderMobileMeTabMarkup({
    isAndroid: false,
    meSubView: "about",
    langPref: "zh",
    resolvedLang: "zh",
    currentVersion: "0.3.1-beta.13",
    updateStatus,
    copy: UI_LOCALES.zh.room,
    wbCopy: UI_LOCALES.zh.workbench,
    icons: {},
  });
  assert.ok(aboutHtml.includes('data-web-release-notes="1"'));
  assert.ok(aboutHtml.includes('data-release-notes-scroll="true"'));
  for (let i = 1; i <= 14; i += 1) {
    assert.ok(aboutHtml.includes(`修复与优化条目 ${i}`), `web about dropped note ${i}`);
  }
  assert.ok(!aboutHtml.includes("<script>alert(1)</script>"));
  assert.ok(aboutHtml.includes("1111111"));

  // 4. Static regression guards on Desktop React, app.js, and styles.css
  const desktopSrc = readFileSync(path.join(REPO_ROOT, "desktop", "renderer-src", "App.jsx"), "utf8");
  assert.doesNotMatch(desktopSrc, /localizedNotes\.slice\(0,\s*6\)/);
  assert.match(desktopSrc, /data-release-notes-scroll="true"/);
  assert.match(desktopSrc, /parseReleaseNotesBlocks/);
  assert.doesNotMatch(desktopSrc, /dangerouslySetInnerHTML/);

  const appSrc = readFileSync(path.join(REPO_ROOT, "src", "ui", "public", "app.js"), "utf8");
  assert.doesNotMatch(appSrc, /rawNotes\.map\(\(x\) => String\(x \|\| ""\)\.trim\(\)\)\.filter\(Boolean\)\.slice\(0,\s*6\)/);
  assert.match(appSrc, /renderReleaseNotesHtml/);

  const cssSrc = readFileSync(path.join(REPO_ROOT, "src", "ui", "public", "styles.css"), "utf8");
  assert.match(cssSrc, /\.me-release-scroll\s*\{[\s\S]*?overflow-y:\s*auto/);
  assert.match(cssSrc, /\.host-update-notes\s*\{[\s\S]*?overflow-y:\s*auto/);
});
