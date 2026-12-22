import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import {
  TAILREMOTE_LICENSE,
  TAILREMOTE_RELEASE_ASSETS,
  TAILREMOTE_VERSION,
  createTailRemoteManager,
  isOfficialTailRemoteUrl,
  parseTailRemoteStatusOutput,
  redactSensitiveText,
  resolveTailRemoteAsset,
} from "../../src/remote-desktop/tailremote-manager.js";
import { SUPPORTED_UI_LOCALES, UI_LOCALES } from "../../src/ui/copy.js";
import { createUiRouter } from "../../src/ui/api.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createAuthService } from "../../src/core/auth.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAgentHub } from "../../src/agents/hub.js";
import { createPeerStore } from "../../src/peers/store.js";

function makeTempDir(t) {
  return mkdtemp(path.join(os.tmpdir(), "localmcp-tailremote-test-")).then((dir) => {
    t.after(() => rm(dir, { recursive: true, force: true }).catch(() => {}));
    return dir;
  });
}

function makeFakeChild(pid = 4242) {
  const proc = new EventEmitter();
  proc.pid = pid;
  proc.killed = false;
  proc.exitCode = null;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.killSignals = [];
  proc.kill = (signal = "SIGTERM") => {
    proc.killSignals.push(signal);
    proc.killed = true;
    proc.exitCode = 0;
    queueMicrotask(() => proc.emit("exit", 0, signal));
    return true;
  };
  return proc;
}

function makeMockRes() {
  const headers = {};
  let body = "";
  let resolveDone;
  const done = new Promise((r) => {
    resolveDone = r;
  });
  return {
    statusCode: 200,
    headers,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
    getHeader(k) {
      return headers[String(k).toLowerCase()];
    },
    writeHead(code, hdrs = {}) {
      this.statusCode = code;
      for (const [k, v] of Object.entries(hdrs)) this.setHeader(k, v);
    },
    write(chunk) {
      body += String(chunk || "");
    },
    end(chunk) {
      if (chunk !== undefined) body += String(chunk || "");
      resolveDone({ statusCode: this.statusCode, headers, body });
    },
    done,
    getJson() {
      try {
        return JSON.parse(body);
      } catch {
        return null;
      }
    },
  };
}

function makeMockReq({ method = "GET", url = "/", headers = {}, body = null } = {}) {
  const raw = body ? (typeof body === "string" ? body : JSON.stringify(body)) : "";
  const stream = Readable.from(raw ? [Buffer.from(raw, "utf8")] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = { host: "127.0.0.1:3000", ...headers };
  stream.socket = { remoteAddress: "127.0.0.1" };
  return stream;
}

test("TailRemote defaults to disabled zero-resident state with LAN/Tailscale-only metadata", async (t) => {
  const dataDir = await makeTempDir(t);
  let spawnCount = 0;
  let fetchCount = 0;
  const mgr = createTailRemoteManager({
    dataDir,
    platform: "win32",
    arch: "x64",
    fetchImpl: async () => {
      fetchCount += 1;
      throw new Error("should not fetch when disabled");
    },
    spawnImpl: () => {
      spawnCount += 1;
      return makeFakeChild();
    },
  });
  const st = mgr.getStatus();
  assert.equal(st.enabled, false);
  assert.equal(st.state, "disabled");
  assert.equal(st.running, false);
  assert.equal(st.installed, false);
  assert.equal(st.version, TAILREMOTE_VERSION);
  assert.equal(st.license, TAILREMOTE_LICENSE);
  assert.equal(st.exposure, "lan_tailscale_only");
  assert.equal(st.publicTunnelExposed, false);
  assert.equal(st.ports.tailscaleTcp, 7443);
  assert.equal(st.ports.directTcp, 7444);
  assert.equal(spawnCount, 0);
  assert.equal(fetchCount, 0);
  assert.deepEqual(await readdir(dataDir), []);
});

test("isOfficialTailRemoteUrl enforces strict HTTPS official GitHub release URLs", () => {
  assert.equal(
    isOfficialTailRemoteUrl("https://github.com/LewisOrton/tailremote/releases/download/v2.4.0/TailRemote-2.4.0-windows-x64.zip"),
    true
  );
  assert.equal(
    isOfficialTailRemoteUrl("http://github.com/LewisOrton/tailremote/releases/download/v2.4.0/TailRemote-2.4.0-windows-x64.zip"),
    false
  );
  assert.equal(
    isOfficialTailRemoteUrl("https://evil.example.com/LewisOrton/tailremote/releases/download/v2.4.0/TailRemote-2.4.0-windows-x64.zip"),
    false
  );
  assert.equal(
    isOfficialTailRemoteUrl("https://github.com/other/repo/releases/download/v2.4.0/file.zip"),
    false
  );
});

test("resolveTailRemoteAsset handles supported matrix and rejects unsupported platforms gracefully", () => {
  assert.equal(resolveTailRemoteAsset({ platform: "win32", arch: "x64" }).supported, true);
  assert.equal(resolveTailRemoteAsset({ platform: "darwin", arch: "arm64" }).supported, true);
  assert.equal(
    resolveTailRemoteAsset({ platform: "linux", arch: "x64", env: { WAYLAND_DISPLAY: "wayland-0" } }).supported,
    true
  );
  const linuxX11 = resolveTailRemoteAsset({ platform: "linux", arch: "x64", env: { XDG_SESSION_TYPE: "x11" } });
  assert.equal(linuxX11.supported, false);
  assert.equal(linuxX11.code, "LINUX_WAYLAND_REQUIRED");

  const winArm = resolveTailRemoteAsset({ platform: "win32", arch: "arm64" });
  assert.equal(winArm.supported, false);
  assert.equal(winArm.code, "UNSUPPORTED_PLATFORM");

  const macIntel = resolveTailRemoteAsset({ platform: "darwin", arch: "x64" });
  assert.equal(macIntel.supported, false);
  assert.equal(macIntel.code, "UNSUPPORTED_PLATFORM");
});

test("SHA-256 mismatch rejects download and leaves no residual binary", async (t) => {
  const dataDir = await makeTempDir(t);
  let extracted = false;
  const mgr = createTailRemoteManager({
    dataDir,
    platform: "win32",
    arch: "x64",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "" },
      arrayBuffer: async () => Buffer.from("corrupted-bytes"),
    }),
    execFileImpl: async () => {
      extracted = true;
      return { stdout: "", stderr: "" };
    },
  });
  await assert.rejects(() => mgr.enable(), /SHA-256 verification failed/);
  assert.equal(extracted, false);
  const st = mgr.getStatus();
  assert.equal(st.installed, false);
  assert.equal(st.running, false);
  assert.equal(st.state, "error");
  assert.deepEqual(await readdir(dataDir), []);
});

test("enable/disable/close lifecycle enforces windowsHide: true and stops child cleanly", async (t) => {
  const dataDir = await makeTempDir(t);
  const fakePayload = Buffer.from("fake-tailremote-zip-content");
  const expectedSha = createHash("sha256").update(fakePayload).digest("hex");
  const origAsset = TAILREMOTE_RELEASE_ASSETS["win32-x64"];
  const savedSha = origAsset.sha256;
  let spawnedProc = null;
  let spawnOpts = null;
  let execOpts = null;

  // Use a custom asset check via direct local mock manager pointing to real temp bin
  const binDir = path.join(dataDir, "bin", TAILREMOTE_VERSION);
  await mkdir(binDir, { recursive: true });
  const fakeBin = path.join(binDir, "TailRemote.exe");
  await writeFile(fakeBin, "MZ-fake-binary");

  const statePath = path.join(dataDir, "state.json");
  await writeFile(
    statePath,
    JSON.stringify({
      enabled: false,
      version: TAILREMOTE_VERSION,
      installedBinary: fakeBin,
      sha256: origAsset.sha256,
      mode: "lan_tailscale",
    })
  );

  const mgr = createTailRemoteManager({
    dataDir,
    platform: "win32",
    arch: "x64",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "" },
      arrayBuffer: async () => fakePayload,
    }),
    execFileImpl: async (_file, _args, opts) => {
      execOpts = opts;
      return { stdout: "", stderr: "" };
    },
    spawnImpl: (_file, args, opts) => {
      spawnOpts = { args, opts };
      spawnedProc = makeFakeChild(9876);
      return spawnedProc;
    },
    renderQr: (url) => `<svg data-url="${url}"></svg>`,
  });

  const enabled = await mgr.enable();
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.running, true);
  assert.equal(enabled.state, "running");
  assert.equal(enabled.pid, 9876);
  assert.equal(spawnOpts.opts.windowsHide, true);
  assert.deepEqual(spawnOpts.args, ["start"]);

  spawnedProc.stdout.emit("data", "Status: Running\nMode: Tailscale\nURL: https://demo.ts.net:7443\n");
  const running = mgr.getStatus();
  assert.equal(running.connectUrl, "https://demo.ts.net:7443");
  assert.ok(running.qrSvg.includes("https://demo.ts.net:7443"));

  const disabled = await mgr.disable();
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.running, false);
  assert.equal(disabled.state, "disabled");
  assert.ok(spawnedProc.killSignals.includes("SIGTERM"));

  // Re-enable and verify close() stops process cleanly
  await mgr.enable();
  const secondProc = spawnedProc;
  await mgr.close();
  assert.ok(secondProc.killSignals.includes("SIGTERM"));
  assert.equal(expectedSha.length, 64);
  assert.equal(savedSha.length, 64);
  assert.equal(execOpts, null);
});

test("redactSensitiveText and parseTailRemoteStatusOutput prevent token leakage", () => {
  const raw = "Direct URL: http://192.168.1.10:7444/?token=super_secret_123 Authorization: Bearer abcdef";
  const redacted = redactSensitiveText(raw);
  assert.ok(!redacted.includes("super_secret_123"));
  assert.ok(!redacted.includes("abcdef"));
  assert.ok(redacted.includes("<redacted>"));

  const parsed = parseTailRemoteStatusOutput(
    "Status: Running\nMode: Direct Network\nDisplays: 2\nURL: https://host.ts.net:7443\n"
  );
  assert.equal(parsed.running, true);
  assert.equal(parsed.mode, "direct_lan");
  assert.equal(parsed.displays, 2);
  assert.equal(parsed.url, "https://host.ts.net:7443");
});

test("Owner-only 403 gating protects all /api/ui/remote-desktop/* routes", async (t) => {
  const dir = await makeTempDir(t);
  const secretKey = randomUUID();
  const config = createRuntimeConfig({
    cwd: dir,
    env: { SECRET_KEY: secretKey, ALLOW_PUBLIC_SHARE: "0" },
  });
  const auth = createAuthService({ config });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  const agentHub = createAgentHub({ baseDir: path.join(dir, "tasks"), defaultCwd: dir, providers: new Map() });
  const peerStore = createPeerStore({ config });
  t.after(() => {
    try { peerStore.close(); } catch {}
    try { void agentHub.close?.(); } catch {}
  });

  const peerContact = peerStore.upsertPeer({
    deviceId: "contact-peer-1",
    name: "External Contact",
    role: "peer",
    contactType: "contact",
    accessScope: "read_only",
    token: "contact-token-xyz",
  });
  const mockManager = {
    calls: [],
    getStatus: () => ({ enabled: false, state: "disabled", running: false, license: "AGPL-3.0" }),
    enable: async () => {
      mockManager.calls.push("enable");
      return { enabled: true, state: "running", running: true };
    },
    disable: async () => {
      mockManager.calls.push("disable");
      return { enabled: false, state: "disabled", running: false };
    },
    uninstall: async () => {
      mockManager.calls.push("uninstall");
      return { enabled: false, state: "disabled", installed: false };
    },
    close: async () => {
      mockManager.calls.push("close");
    },
  };

  const router = createUiRouter({
    config,
    auth,
    audit,
    agentHub,
    homeDir: dir,
    dbPath: path.join(dir, "ui.db"),
    peerStore,
    tailremoteManager: mockManager,
    resolvePeerCredential: async (token) => {
      if (token === peerContact.token) {
        return { deviceId: peerContact.deviceId, contactType: "contact", role: "peer" };
      }
      return null;
    },
  });
  t.after(() => router.close());

  const endpoints = [
    ["GET", "/api/ui/remote-desktop/status"],
    ["POST", "/api/ui/remote-desktop/enable"],
    ["POST", "/api/ui/remote-desktop/disable"],
    ["POST", "/api/ui/remote-desktop/uninstall"],
  ];

  // Unauthenticated -> 401
  for (const [method, url] of endpoints) {
    const req = makeMockReq({ method, url });
    const res = makeMockRes();
    const handled = await router.handle(req, res, new URL(`http://127.0.0.1:3000${url}`));
    assert.equal(handled, true);
    assert.equal(res.statusCode, 401, `${method} ${url} must reject unauthenticated`);
  }

  // External contact / non-Owner -> 403
  for (const [method, url] of endpoints) {
    const req = makeMockReq({ method, url });
    const res = makeMockRes();
    const handled = await router.handle(req, res, new URL(`http://127.0.0.1:3000${url}`), {
      peerContext: {
        peerDeviceId: peerContact.deviceId,
        permission: "full",
        localRecord: { deviceId: peerContact.deviceId, contactType: "contact" },
      },
    });
    assert.equal(handled, true);
    assert.equal(res.statusCode, 403, `${method} ${url} must reject external contact with 403`);
  }
  assert.deepEqual(mockManager.calls, []);

  // Owner session via login -> 200
  const loginReq = makeMockReq({ method: "POST", url: "/api/ui/login", body: { key: secretKey } });
  const loginRes = makeMockRes();
  await router.handle(loginReq, loginRes, new URL("http://127.0.0.1:3000/api/ui/login"));
  assert.equal(loginRes.statusCode, 200);
  const setCookie = loginRes.getHeader("set-cookie");
  const cookieHeader = Array.isArray(setCookie) ? setCookie.map((c) => c.split(";")[0]).join("; ") : String(setCookie || "").split(";")[0];

  for (const [method, url] of endpoints) {
    const req = makeMockReq({
      method,
      url,
      headers: { cookie: cookieHeader },
    });
    const res = makeMockRes();
    const handled = await router.handle(req, res, new URL(`http://127.0.0.1:3000${url}`));
    assert.equal(handled, true);
    assert.equal(res.statusCode, 200, `${method} ${url} must allow Owner`);
  }
  assert.deepEqual(mockManager.calls, ["enable", "disable", "uninstall"]);
  assert.equal(existsSync(path.join(dir, "external", "tailremote")), false);
});

test("9-locale copy.js defines identical remoteDesktop keys across all locales", () => {
  const keys = [
    "rdTitle",
    "rdSubtitle",
    "rdEnableBtn",
    "rdDisableBtn",
    "rdUninstallBtn",
    "rdStatusDisabled",
    "rdStatusDownloading",
    "rdStatusVerifying",
    "rdStatusStarting",
    "rdStatusRunning",
    "rdStatusUnsupported",
    "rdStatusError",
    "rdNetworkNote",
    "rdAttribution",
  ];
  for (const locale of SUPPORTED_UI_LOCALES) {
    const settings = UI_LOCALES[locale]?.desktop?.settings;
    assert.ok(settings, `Missing desktop.settings for locale ${locale}`);
    for (const k of keys) {
      assert.equal(typeof settings[k], "string", `Missing ${locale}.desktop.settings.${k}`);
      assert.ok(settings[k].trim().length > 0, `Empty ${locale}.desktop.settings.${k}`);
    }
  }
});
