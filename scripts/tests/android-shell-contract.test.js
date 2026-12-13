import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createAgentHub } from "../../src/agents/hub.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAuthService } from "../../src/core/auth.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createUiRouter } from "../../src/ui/api.js";
import { syncAndroidAssets } from "../sync-android-assets.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ANDROID_ROOT = path.join(REPO_ROOT, "android");

function readRepoFile(relPath) {
  return readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

async function startAndroidTestUiServer(t, { secret = "android-preview-secret-2026" } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-android-shell-"));
  const home = path.join(dir, "home");
  const workspace = path.join(dir, "workspace");
  mkdirSync(home, { recursive: true });
  mkdirSync(workspace, { recursive: true });

  const config = createRuntimeConfig({
    cwd: workspace,
    env: {
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      MCP_SERVER_NAME: "Android-Preview-Host",
      LOCAL_CONTROL_ROOTS: workspace,
    },
  });
  config.state.deviceId = "dev-android-host-1";
  const auth = createAuthService({ config });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  const hub = createAgentHub({
    baseDir: config.state.artifactDir,
    homeDir: home,
    defaultCwd: workspace,
    getAllowedRoots: () => config.state.allowedRoots,
    resolveAllowedCwd: async (c, opts = {}) =>
      config.resolveAllowedPath(c || workspace, { mustExist: opts.mustExist !== false }),
    audit: (entry) => audit.record(entry),
    providers: new Map(),
  });
  const uiRouter = createUiRouter({
    config,
    auth,
    audit,
    agentHub: hub,
    homeDir: home,
    dbPath: path.join(dir, "ui.db"),
    imgCacheDir: path.join(dir, "img-cache"),
    attachmentsDir: path.join(dir, "attachments"),
  });

  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const handled = await uiRouter.handle(req, res, url);
    if (!handled) res.writeHead(404).end("Not Found");
  });
  srv.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (!uiRouter.handleUpgrade(req, socket, head, url)) {
      socket.destroy();
    }
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    try {
      uiRouter.close();
    } catch {}
    srv.closeAllConnections?.();
    await new Promise((resolve) => srv.close(() => resolve()));
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  });
  const port = srv.address().port;
  return { port, origin: `http://127.0.0.1:${port}`, secret };
}

function rawWsUpgrade(port, reqPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, "127.0.0.1");
    let buf = "";
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error("WebSocket upgrade timed out"));
    }, 5000);
    sock.on("connect", () => {
      const wsKey = randomBytes(16).toString("base64");
      const lines = [
        `GET ${reqPath} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${wsKey}`,
        "Sec-WebSocket-Version: 13",
      ];
      for (const [k, v] of Object.entries(headers)) {
        lines.push(`${k}: ${v}`);
      }
      sock.write(`${lines.join("\r\n")}\r\n\r\n`);
    });
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const sep = buf.indexOf("\r\n\r\n");
      if (sep >= 0) {
        clearTimeout(timer);
        const headText = buf.slice(0, sep);
        const m = headText.match(/^HTTP\/1\.1\s+(\d{3})/);
        sock.destroy();
        resolve({ statusCode: m ? Number(m[1]) : 0, headText });
      }
    });
    sock.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

test("Android manifest, network security config, and Gradle build satisfy ultra-thin native shell contract", () => {
  const manifest = readRepoFile("android/app/src/main/AndroidManifest.xml");
  assert.match(manifest, /android:scheme="localmcp"/);
  assert.match(manifest, /android\.intent\.category\.BROWSABLE/);
  assert.match(manifest, /android:networkSecurityConfig="@xml\/network_security_config"/);
  assert.match(manifest, /android:windowSoftInputMode="adjustResize"/);
  assert.match(manifest, /android\.permission\.INTERNET/);
  assert.match(manifest, /android\.permission\.CHANGE_WIFI_MULTICAST_STATE/);
  assert.match(manifest, /android\.permission\.CAMERA/);
  assert.match(manifest, /android\.permission\.POST_NOTIFICATIONS/);
  assert.match(manifest, /QrScannerActivity/);

  const netSec = readRepoFile("android/app/src/main/res/xml/network_security_config.xml");
  assert.match(netSec, /appassets\.androidplatform\.net/);
  assert.match(netSec, /cleartextTrafficPermitted="false"/);
  assert.match(netSec, /cleartextTrafficPermitted="true"/);

  const appGradle = readRepoFile("android/app/build.gradle.kts");
  assert.match(appGradle, /androidx\.webkit:webkit/);
  assert.match(appGradle, /isMinifyEnabled\s*=\s*true/);
  assert.match(appGradle, /isShrinkResources\s*=\s*true/);
  assert.doesNotMatch(appGradle, /flutter|react-native|mlkit|compose/i);

  const workflow = readRepoFile(".github/workflows/android-apk.yml");
  assert.match(workflow, /branches:\s*\[preview\]/);
  assert.match(workflow, /npm run ui:web/);
  assert.match(workflow, /node scripts\/sync-android-assets\.mjs/);
  assert.match(workflow, /LocalMCP-android-preview\.apk/);
  assert.match(workflow, /8 \* 1024 \* 1024/);
});

test("Kotlin native modules satisfy WebViewAssetLoader, Keystore, LAN AirDrop, back-stack and notification contracts", () => {
  const mainKt = readRepoFile("android/app/src/main/java/net/localmcp/mobile/MainActivity.kt");
  assert.match(mainKt, /WebViewAssetLoader/);
  assert.match(mainKt, /enableEdgeToEdge\(\)/);
  assert.match(mainKt, /WindowInsetsCompat\.Type\.displayCutout\(\)/);
  assert.match(mainKt, /WindowInsetsCompat\.Type\.ime\(\)/);
  assert.match(mainKt, /view\.setPadding\(sysBars\.left,\s*sysBars\.top,\s*sysBars\.right,\s*bottomPad\)/);
  assert.match(mainKt, /WindowInsetsCompat\.CONSUMED/);
  assert.match(mainKt, /is-native-insets/);
  assert.match(mainKt, /--safe-top/);
  assert.match(mainKt, /--safe-bottom/);
  assert.match(mainKt, /onShowFileChooser/);
  assert.match(mainKt, /EXTRA_ALLOW_MULTIPLE/);
  assert.match(mainKt, /setDownloadListener/);
  assert.match(mainKt, /__lmcpExportBlobToNative/);
  assert.match(mainKt, /MediaStore\.Downloads/);
  assert.match(mainKt, /DownloadManager/);
  assert.match(mainKt, /ConnectivityManager\.NetworkCallback/);
  assert.match(mainKt, /localmcp:app-resume/);
  assert.match(mainKt, /OnBackPressedCallback/);
  assert.match(mainKt, /__lmcpHandleNativeBack/);
  assert.match(mainKt, /SwipeFriendlyWebView/);
  assert.match(mainKt, /requestDisallowInterceptTouchEvent/);
  assert.match(mainKt, /const val JS_BRIDGE_NAME = "mcpMobile"/);
  assert.match(mainKt, /EndpointPolicy\.isAllowedNetworkUrl/);

  const bridgeKt = readRepoFile("android/app/src/main/java/net/localmcp/mobile/MobileBridge.kt");
  for (const fn of [
    "getApiBaseUrl",
    "getAuthToken",
    "listDevicesJson",
    "getActiveDeviceJson",
    "saveAndConnectDevice",
    "selectDevice",
    "removeDevice",
    "onTokenRenewed",
    "startQrScan",
    "startLanDiscovery",
    "stopLanDiscovery",
    "getSafeInsetsJson",
    "saveBase64Download",
    "downloadUrl",
    "syncTheme",
    "hapticTick",
    "notify",
  ]) {
    assert.match(bridgeKt, new RegExp(`fun\\s+${fn}\\s*\\(`), `MobileBridge missing ${fn}()`);
  }

  const storeKt = readRepoFile("android/app/src/main/java/net/localmcp/mobile/SecureDeviceStore.kt");
  assert.match(storeKt, /AndroidKeyStore/);
  assert.match(storeKt, /AES\/GCM\/NoPadding/);
  assert.match(storeKt, /updateRenewedToken/);

  const lanKt = readRepoFile("android/app/src/main/java/net/localmcp/mobile/LanDiscoveryManager.kt");
  assert.match(lanKt, /DEFAULT_DISCOVERY_PORT\s*=\s*41237/);
  assert.match(lanKt, /239\.255\.87\.87/);
  assert.match(lanKt, /localmcp-airdrop/);
  assert.match(lanKt, /MulticastLock/);
  assert.match(lanKt, /DISCOVER_PROBE/);
  assert.match(lanKt, /GOODBYE/);

  const notifKt = readRepoFile("android/app/src/main/java/net/localmcp/mobile/NotificationHelper.kt");
  assert.match(notifKt, /NotificationChannel/);
  assert.match(notifKt, /localmcp_agent_tasks/);

  const connectHtml = readRepoFile("android/shell-src/connect.html");
  assert.doesNotMatch(connectHtml, /font-size\s*:\s*(?:[0-9]|1[0-2])(?:\.[0-9]+)?px/i);
  assert.match(connectHtml, /#f5f4f1/i);
  assert.match(connectHtml, /#111110/i);
  assert.match(connectHtml, /#dfb053/i);
  assert.match(connectHtml, /window\.mcpMobile/);
  assert.match(connectHtml, /startLanDiscovery/);
  assert.match(connectHtml, /stopLanDiscovery/);
});

test("sync-android-assets.mjs produces complete offline web shell payload inside android assets", async () => {
  const result = await syncAndroidAssets({ rootDir: REPO_ROOT, autoBuild: true, silent: true });
  const webDir = path.join(ANDROID_ROOT, "app", "src", "main", "assets", "web");
  assert.equal(path.resolve(result.outDir), path.resolve(webDir));

  const requiredFiles = [
    "index.html",
    "connect.html",
    ".android-assets-meta.json",
    "assets/app.js",
    "assets/workspace-kit.js",
    "assets/styles.css",
    "assets/theme-init.js",
    "assets/fonts/chakra-petch-500.woff2",
    "assets/fonts/chakra-petch-600.woff2",
    "assets/fonts/chakra-petch-700.woff2",
    "assets/icon.svg",
    "assets/favicon.png",
    "assets/favicon.ico",
    "assets/manifest.json",
  ];
  for (const rel of requiredFiles) {
    const full = path.join(webDir, rel);
    assert.equal(existsSync(full), true, `Missing synced Android web asset: ${rel}`);
    assert.ok(statSync(full).size > 0, `Empty synced Android web asset: ${rel}`);
  }

  const appJs = readFileSync(path.join(webDir, "assets", "app.js"), "utf8");
  assert.match(appJs, /onTokenRenewed/);
  assert.match(appJs, /__lmcpHandleNativeBack/);
  assert.match(appJs, /__lmcpExportBlobToNative/);
  assert.match(appJs, /localmcp:app-resume/);
  const stylesCss = readFileSync(path.join(webDir, "assets", "styles.css"), "utf8");
  assert.match(stylesCss, /--safe-top/);
  assert.match(stylesCss, /--safe-bottom/);
  const navHelpers = readRepoFile("src/ui/public/mobile-nav-helpers.js");
  assert.match(navHelpers, /ANDROID_EDGE_GUARD_PX\s*=\s*20/);
  assert.ok(result.totalBytes < 3 * 1024 * 1024, `Embedded web payload unexpectedly large: ${result.totalBytes} bytes`);
});

test("Server supports Android appassets.androidplatform.net CORS, 30-day sliding Bearer renewal, and WS token auth", async (t) => {
  const { port, origin, secret } = await startAndroidTestUiServer(t);
  const appShellOrigin = "https://appassets.androidplatform.net";

  // 1. CORS preflight with Private Network Access header
  const preflight = await fetch(`${origin}/api/ui/bootstrap`, {
    method: "OPTIONS",
    headers: {
      origin: appShellOrigin,
      "access-control-request-method": "GET",
      "access-control-request-headers": "authorization,content-type",
      "access-control-request-private-network": "true",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), appShellOrigin);
  assert.equal(preflight.headers.get("access-control-allow-private-network"), "true");
  assert.match(preflight.headers.get("access-control-expose-headers") || "", /X-LocalMCP-Renewed-Token/i);

  // 2. Login from Android shell returns 30-day sliding v3 Bearer token
  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: {
      origin: appShellOrigin,
      "content-type": "application/json",
    },
    body: JSON.stringify({ key: secret }),
  });
  assert.equal(loginRes.status, 200);
  const loginBody = await loginRes.json();
  assert.equal(loginBody.ok, true);
  assert.match(String(loginBody.token || ""), /^lmcp_ui_v3\./);
  assert.ok(Number(loginBody.expiresAt || 0) > Date.now() + 25 * 24 * 3600 * 1000);

  // 3. Authenticated API call with Bearer token succeeds from appassets origin
  const checkRes = await fetch(`${origin}/api/ui/session-check`, {
    headers: {
      origin: appShellOrigin,
      authorization: `Bearer ${loginBody.token}`,
    },
  });
  assert.equal(checkRes.status, 200);
  const checkBody = await checkRes.json();
  assert.equal(checkBody.authenticated, true);

  // 4. Sliding renewal triggers when legacy/aging token has < 29 days remaining
  const agingExp = Date.now() + 20 * 24 * 3600 * 1000;
  const agingSig = createHmac("sha256", `lmcp-ui-session-v2:${secret}`).update(String(agingExp)).digest("base64url");
  const agingToken = `${agingExp}.${agingSig}`;
  const renewedRes = await fetch(`${origin}/api/ui/session-check`, {
    headers: {
      origin: appShellOrigin,
      authorization: `Bearer ${agingToken}`,
    },
  });
  assert.equal(renewedRes.status, 200);
  const renewedToken = renewedRes.headers.get("x-localmcp-renewed-token") || "";
  assert.match(renewedToken, /^lmcp_ui_v3\./);
  assert.notEqual(renewedToken, agingToken);
  const renewedExp = Number(renewedRes.headers.get("x-localmcp-token-expires-at") || 0);
  assert.ok(renewedExp > agingExp + 5 * 24 * 3600 * 1000, "Renewed token must slide expiration forward to 30 days");

  // 5. WebSocket upgrade succeeds from appassets origin using secure lmcp-bearer subprotocol
  const wsOk = await rawWsUpgrade(port, "/api/ui/ws", {
    Origin: appShellOrigin,
    "Sec-WebSocket-Protocol": `lmcp-ui-v1, lmcp-bearer.${renewedToken}`,
  });
  assert.equal(wsOk.statusCode, 101);

  // 6. Untrusted cross-origin mutation remains blocked (CSRF protection intact)
  const evilRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: {
      origin: "https://evil.example",
      "content-type": "application/json",
    },
    body: JSON.stringify({ key: secret }),
  });
  assert.equal(evilRes.status, 403);
});
