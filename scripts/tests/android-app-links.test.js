import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ANDROID_APP_PACKAGE_NAME,
  ANDROID_APP_SHA256_CERT_FINGERPRINTS,
  ASSET_LINKS_PATH,
  buildAssetLinksPayload,
} from "../../src/core/assetlinks.js";
import { analyzeAuthInput, extractSessionDeepLinkTarget, renderAuthPageHtml } from "../../src/core/auth-page.js";
import { UI_LOCALES } from "../../src/ui/copy.js";
import {
  consumePendingMobileRoute,
  consumePendingMobileSessionId,
  savePendingMobileRoute,
} from "../../src/ui/public/mobile-bridge.js";
import {
  ANDROID_PREVIEW_APK_URL,
  androidDownloadOptions,
  buildOpenInAppDeepLink,
  buildOpenInAppIntentUrl,
  buildOpenInAppLaunchUrl,
  buildRemoteChatRoutePath,
  consumeAppFallbackFlag,
  isAndroidExternalBrowser,
  isAndroidInAppBrowser,
  NATIVE_APP_PREF_STORAGE_KEY,
  NATIVE_APP_PROBE_TIMEOUT_MS,
  normalizeDeepLinkEngine,
  parseRemoteChatDeepLink,
  resolveColdDeepLinkTarget,
  startNativeAppLaunchProbe,
  stripSensitiveAuthFromUrl,
} from "../../src/ui/public/mobile-nav-helpers.js";
import { normalizeSessionLookupId } from "../../src/ui/sessions/controller-helpers.js";

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { RuntimeManager } = require("../../desktop/runtime-manager.cjs");

test("buildAssetLinksPayload returns valid Android Digital Asset Links statement with official SHA-256 fingerprint", () => {
  assert.equal(ASSET_LINKS_PATH, "/.well-known/assetlinks.json");
  assert.equal(ANDROID_APP_PACKAGE_NAME, "net.localmcp.mobile");
  assert.equal(ANDROID_APP_SHA256_CERT_FINGERPRINTS.length, 1);
  assert.match(ANDROID_APP_SHA256_CERT_FINGERPRINTS[0], /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);

  const payload = buildAssetLinksPayload();
  assert.equal(Array.isArray(payload), true);
  assert.equal(payload.length, 1);
  assert.deepEqual(payload[0], {
    relation: ["delegate_permission/common.handle_all_urls"],
    target: {
      namespace: "android_app",
      package_name: "net.localmcp.mobile",
      sha256_cert_fingerprints: [...ANDROID_APP_SHA256_CERT_FINGERPRINTS],
    },
  });
});

test("Server serves GET and HEAD /.well-known/assetlinks.json publicly without auth in named and quick tunnel modes", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-assetlinks-"));
  const manager = new RuntimeManager(REPO_ROOT, { dataDir: dir });
  manager.nodeBinary = process.execPath;
  manager.settings.connectionMode = "tunnel";
  manager.settings.allowedRoots = [dir];
  manager.sessionSecret = randomUUID();
  manager.activeProvider = "cloudflare_auth";
  manager.publicOrigin = "https://mcp-node-1.localmcp.net";
  const port = await manager.pickFreePort();
  manager.writeSessionEnvFile(port, manager.sessionSecret, {
    tunnelMode: "cloudflare_auth",
    publicMcpUrl: "https://mcp-node-1.localmcp.net/mcp",
  });

  t.after(async () => {
    try {
      await manager.dispose();
    } catch {}
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  });

  await manager.spawnBackend(manager.generation, port);
  const origin = `http://127.0.0.1:${port}`;

  const res = await fetch(`${origin}/.well-known/assetlinks.json`, {
    headers: { "x-forwarded-for": "203.0.113.10" },
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /^application\/json/i);
  assert.equal(res.headers.get("cache-control"), "public, max-age=3600");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const json = await res.json();
  assert.deepEqual(json, buildAssetLinksPayload());

  const headRes = await fetch(`${origin}/.well-known/assetlinks.json`, {
    method: "HEAD",
    headers: { "x-forwarded-for": "203.0.113.10" },
  });
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), "");

  // Unknown .well-known route stays 404 JSON in named tunnel mode
  const namedUnknownRes = await fetch(`${origin}/.well-known/unknown`, {
    headers: { "x-forwarded-for": "203.0.113.10" },
  });
  assert.equal(namedUnknownRes.status, 404);

  // Quick tunnel mode must also serve /.well-known/assetlinks.json without secret-key
  manager.activeProvider = "cloudflare_quick";
  manager.writeSessionEnvFile(port, manager.sessionSecret, {
    tunnelMode: "cloudflare_quick",
    publicMcpUrl: "https://quick-node.trycloudflare.com/mcp",
  });
  const reloadRes = await fetch(
    `${origin}/__local_admin/reload?secret-key=${encodeURIComponent(manager.sessionSecret)}`,
    { method: "POST" }
  );
  assert.equal(reloadRes.status, 200);
  const reloadJson = await reloadRes.json();
  assert.equal(reloadJson.quickTunnel, true);

  const quickRes = await fetch(`${origin}/.well-known/assetlinks.json`, {
    headers: { "x-forwarded-for": "203.0.113.11" },
  });
  assert.equal(quickRes.status, 200);
  const quickJson = await quickRes.json();
  assert.equal(quickJson[0].target.package_name, "net.localmcp.mobile");

  // Unknown .well-known route stays protected (401) in unauthenticated quick tunnel mode
  const quickUnknownRes = await fetch(`${origin}/.well-known/unknown`, {
    headers: { "x-forwarded-for": "203.0.113.11" },
  });
  assert.equal(quickUnknownRes.status, 401);
});

test("Android external browser detection, Open-in-App deep link sanitization, and session route parser work accurately", () => {
  const androidChromeUa =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36";
  const androidWeChatUa =
    "Mozilla/5.0 (Linux; Android 14; M2102J2SC Build/UKQ1) AppleWebKit/537.36 MicroMessenger/8.0.50 Mobile Safari/537.36";
  const androidWebViewUa = `${androidChromeUa} LocalMCPAndroid/0.3.0-preview`;
  const desktopChromeUa =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
  const iosSafariUa =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1";

  assert.equal(isAndroidExternalBrowser({ userAgent: androidChromeUa, hasNativeBridge: false, hostname: "mcp-1.localmcp.net" }), true);
  assert.equal(isAndroidExternalBrowser({ userAgent: androidWeChatUa, hasNativeBridge: false, hostname: "custom.example.com" }), true);
  assert.equal(isAndroidExternalBrowser({ userAgent: androidChromeUa, hasNativeBridge: true, hostname: "mcp-1.localmcp.net" }), false);
  assert.equal(isAndroidExternalBrowser({ userAgent: androidWebViewUa, hasNativeBridge: false, hostname: "mcp-1.localmcp.net" }), false);
  assert.equal(isAndroidExternalBrowser({ userAgent: androidChromeUa, hasNativeBridge: false, hostname: "appassets.androidplatform.net" }), false);
  assert.equal(isAndroidExternalBrowser({ userAgent: desktopChromeUa, hasNativeBridge: false, hostname: "mcp-1.localmcp.net" }), false);
  assert.equal(isAndroidExternalBrowser({ userAgent: iosSafariUa, hasNativeBridge: false, hostname: "mcp-1.localmcp.net" }), false);

  const dirtyUrl = "https://my-tunnel.example.com/remote/chat/win_abc/codex/session/sess-42?secret-key=leak&foo=1#k=hashleak";
  const cleanUrl = "https://my-tunnel.example.com/remote/chat/win_abc/codex/session/sess-42?foo=1";
  assert.equal(stripSensitiveAuthFromUrl(dirtyUrl), cleanUrl);
  assert.equal(buildOpenInAppDeepLink(dirtyUrl), `localmcp://open?url=${encodeURIComponent(cleanUrl)}`);

  const intentUrl = buildOpenInAppIntentUrl(dirtyUrl);
  assert.match(intentUrl, /^intent:\/\/open\?url=/);
  assert.match(intentUrl, /#Intent;scheme=localmcp;package=net\.localmcp\.mobile;S\.browser_fallback_url=/);
  assert.match(intentUrl, /lmcp_app_fallback%3D1/);
  assert.doesNotMatch(intentUrl, /secret-key|hashleak/);

  assert.equal(isAndroidInAppBrowser(androidWeChatUa), true);
  assert.equal(isAndroidInAppBrowser(androidChromeUa), false);
  assert.equal(buildOpenInAppLaunchUrl(dirtyUrl, { userAgent: androidChromeUa }), intentUrl);
  assert.equal(buildOpenInAppLaunchUrl(dirtyUrl, { userAgent: androidWeChatUa }), `localmcp://open?url=${encodeURIComponent(cleanUrl)}`);

  const fbRes = consumeAppFallbackFlag(`${cleanUrl}&lmcp_app_fallback=1`);
  assert.equal(fbRes.wasFallback, true);
  assert.equal(fbRes.cleanedUrl, cleanUrl);
  assert.equal(consumeAppFallbackFlag(cleanUrl).wasFallback, false);

  const parsedHttps = parseRemoteChatDeepLink(
    "https://mcp-4060-29bh.localmcp.net/remote/chat/win_e3a6/codex/session/abc-123?token=lmcp_ui_v3.tok"
  );
  assert.deepEqual(parsedHttps, {
    origin: "https://mcp-4060-29bh.localmcp.net",
    deviceId: "win_e3a6",
    engine: "codex",
    sessionId: "abc-123",
    token: "lmcp_ui_v3.tok",
    secretKey: "",
    path: "/remote/chat/win_e3a6/codex/session/abc-123",
    rawUrl: "https://mcp-4060-29bh.localmcp.net/remote/chat/win_e3a6/codex/session/abc-123?token=lmcp_ui_v3.tok",
  });

  const parsedOpen = parseRemoteChatDeepLink(
    `localmcp://open?url=${encodeURIComponent("https://custom.dev.io/remote/chat/dev9/claude/session/s-99")}`
  );
  assert.equal(parsedOpen?.origin, "https://custom.dev.io");
  assert.equal(parsedOpen?.deviceId, "dev9");
  assert.equal(parsedOpen?.engine, "claude");
  assert.equal(parsedOpen?.sessionId, "s-99");
  assert.equal(parsedOpen?.path, "/remote/chat/dev9/claude/session/s-99");

  const parsedSession = parseRemoteChatDeepLink(
    "localmcp://session?origin=https%3A%2F%2Fmcp-a.localmcp.net&deviceId=dev1&engine=antigravity&sessionId=antigravity:uuid-7"
  );
  assert.equal(parsedSession?.origin, "https://mcp-a.localmcp.net");
  assert.equal(parsedSession?.deviceId, "dev1");
  assert.equal(parsedSession?.engine, "antigravity");
  assert.equal(parsedSession?.sessionId, "uuid-7");
  assert.equal(parsedSession?.path, "/remote/chat/dev1/antigravity/session/uuid-7");

  const parsedDeviceOnly = parseRemoteChatDeepLink("https://mcp-a.localmcp.net/remote/chat/dev1");
  assert.equal(parsedDeviceOnly?.deviceId, "dev1");
  assert.equal(parsedDeviceOnly?.engine, "");
  assert.equal(parsedDeviceOnly?.sessionId, "");
  assert.equal(parsedDeviceOnly?.path, "/remote/chat/dev1");

  assert.equal(buildRemoteChatRoutePath({ deviceId: "dev1", engine: "codex", sessionId: "codex:s1" }), "/remote/chat/dev1/codex/session/s1");
});

test("Android install links match release channels, use public mirrors, and never copy session data", () => {
  for (const lang of ["zh", "zh-Hant", "en", "ja", "es", "ko", "fr", "de", "pt"]) {
    const stable = androidDownloadOptions(lang, "0.3.0");
    assert.equal(stable.preview, false);
    assert.deepEqual(stable.sources.map((s) => s.id),
      lang === "zh" ? ["china", "globalSource", "github"] : ["globalSource", "github"]);
    for (const { url } of stable.sources) assert.ok(url.endsWith("/releases/latest/download/LocalMCP-android.apk"));
    for (const args of [["0.2.11"], ["0.3.0-beta.44"], ["0.3.0", "preview"]]) {
      const options = androidDownloadOptions(lang, ...args);
      assert.equal(options.preview, true);
      assert.equal(options.sources.at(-1).url, ANDROID_PREVIEW_APK_URL);
      assert.ok(options.sources.every(({ url }) => url.endsWith("/releases/download/preview/LocalMCP-android-preview.apk")));
    }
  }
});

test("Uninstalled APP launch probe triggers download guidance & clears remembered pref when page stays visible, and cancels on hide/blur/pagehide", () => {
  assert.equal(
    ANDROID_PREVIEW_APK_URL,
    "https://github.com/ssesweb/local-mcp/releases/download/preview/LocalMCP-android-preview.apk"
  );
  assert.equal(NATIVE_APP_PROBE_TIMEOUT_MS, 1500);

  function createFakeEventTarget() {
    const map = new Map();
    return {
      addEventListener(type, fn) {
        if (!map.has(type)) map.set(type, new Set());
        map.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        map.get(type)?.delete(fn);
      },
      emit(type) {
        for (const fn of [...(map.get(type) || [])]) fn();
      },
    };
  }

  // Case 1: Page remains visible until 1500ms timeout -> clears remembered pref and triggers download guidance
  const doc1 = { ...createFakeEventTarget(), hidden: false, visibilityState: "visible" };
  const win1 = createFakeEventTarget();
  const storeMap = new Map([[NATIVE_APP_PREF_STORAGE_KEY, "1"]]);
  const storage1 = {
    getItem: (k) => storeMap.get(k) ?? null,
    removeItem: (k) => storeMap.delete(k),
  };
  let scheduledFn = null;
  let scheduledMs = 0;
  let notInstalledCount = 0;
  let launchedCount = 0;

  startNativeAppLaunchProbe({
    timeoutMs: NATIVE_APP_PROBE_TIMEOUT_MS,
    doc: doc1,
    win: win1,
    storage: storage1,
    onNotInstalled: () => {
      notInstalledCount += 1;
    },
    onLaunched: () => {
      launchedCount += 1;
    },
    schedule: (fn, ms) => {
      scheduledFn = fn;
      scheduledMs = ms;
      return 101;
    },
    clearSchedule: () => {},
  });

  assert.equal(scheduledMs, 1500);
  assert.equal(typeof scheduledFn, "function");
  scheduledFn();
  assert.equal(notInstalledCount, 1);
  assert.equal(launchedCount, 0);
  assert.equal(storage1.getItem(NATIVE_APP_PREF_STORAGE_KEY), null);

  // Case 2: Page hides/blurs before timeout -> cancels probe, preserves pref, no guidance popup
  for (const triggerKind of ["visibilitychange", "pagehide", "blur"]) {
    const doc2 = { ...createFakeEventTarget(), hidden: false, visibilityState: "visible" };
    const win2 = createFakeEventTarget();
    const store2Map = new Map([[NATIVE_APP_PREF_STORAGE_KEY, "1"]]);
    const storage2 = {
      getItem: (k) => store2Map.get(k) ?? null,
      removeItem: (k) => store2Map.delete(k),
    };
    let cleared = false;
    let notInst = 0;
    let launched = 0;
    let pending = null;

    startNativeAppLaunchProbe({
      timeoutMs: NATIVE_APP_PROBE_TIMEOUT_MS,
      doc: doc2,
      win: win2,
      storage: storage2,
      onNotInstalled: () => {
        notInst += 1;
      },
      onLaunched: () => {
        launched += 1;
      },
      schedule: (fn) => {
        pending = fn;
        return 202;
      },
      clearSchedule: () => {
        cleared = true;
      },
    });

    if (triggerKind === "visibilitychange") {
      doc2.hidden = true;
      doc2.visibilityState = "hidden";
      doc2.emit("visibilitychange");
    } else {
      win2.emit(triggerKind);
    }
    if (pending) pending();

    assert.equal(cleared, true, `Expected timer cleared on ${triggerKind}`);
    assert.equal(launched, 1, `Expected onLaunched on ${triggerKind}`);
    assert.equal(notInst, 0, `Expected no onNotInstalled on ${triggerKind}`);
    assert.equal(storage2.getItem(NATIVE_APP_PREF_STORAGE_KEY), "1", `Expected pref preserved on ${triggerKind}`);
  }
});

test("Web UI exposes Open-in-App button, remembered auto-launch preference, download guidance modal, trilingual copy, and window.__lmcpOpenRemoteChatUrl bridge", () => {
  for (const locale of ["zh", "en", "ja"]) {
    assert.ok(UI_LOCALES[locale]?.workbench?.openInApp, `Missing workbench.openInApp for locale ${locale}`);
    assert.ok(UI_LOCALES[locale]?.workbench?.openInAppShort, `Missing workbench.openInAppShort for locale ${locale}`);
    assert.ok(UI_LOCALES[locale]?.workbench?.openInAppContinue, `Missing workbench.openInAppContinue for locale ${locale}`);
    assert.ok(UI_LOCALES[locale]?.workbench?.openInAppAutoLabel, `Missing workbench.openInAppAutoLabel for locale ${locale}`);
    assert.ok(UI_LOCALES[locale]?.workbench?.openInAppFallbackToast, `Missing workbench.openInAppFallbackToast for locale ${locale}`);
    assert.ok(UI_LOCALES[locale]?.workbench?.openInAppInstallTitle, `Missing workbench.openInAppInstallTitle for locale ${locale}`);
    assert.ok(UI_LOCALES[locale]?.workbench?.openInAppInstallDownloadBtn, `Missing workbench.openInAppInstallDownloadBtn for locale ${locale}`);
    assert.ok(UI_LOCALES[locale]?.workbench?.openInAppInstallCopyBtn, `Missing workbench.openInAppInstallCopyBtn for locale ${locale}`);
    assert.ok(UI_LOCALES[locale]?.workbench?.openInAppInstallContinueWeb, `Missing workbench.openInAppInstallContinueWeb for locale ${locale}`);
    assert.ok(UI_LOCALES[locale]?.workbench?.openInAppCopiedDownloadToast, `Missing workbench.openInAppCopiedDownloadToast for locale ${locale}`);
    assert.ok(UI_LOCALES[locale]?.workbench?.openInAppWechatGuide, `Missing workbench.openInAppWechatGuide for locale ${locale}`);
  }
  const appSrc = readFileSync(path.join(REPO_ROOT, "src", "ui", "public", "app.js"), "utf8");
  assert.match(appSrc, /window\.__lmcpOpenRemoteChatUrl\s*=/);
  assert.match(appSrc, /data-action="open-in-app"/);
  assert.match(appSrc, /data-action="toggle-prefer-native-app"/);
  assert.match(appSrc, /data-action="dismiss-native-app-bar"/);
  assert.match(appSrc, /data-action="download-android-apk"/);
  assert.match(appSrc, /data-action="copy-app-session-url"/);
  assert.match(appSrc, /showAppInstallModal/);
  assert.match(appSrc, /androidDownloadOptions/);
  assert.match(appSrc, /startNativeAppLaunchProbe\(/);
  assert.match(appSrc, /isAndroidExternalBrowser\(/);
  assert.match(appSrc, /buildOpenInAppLaunchUrl\(/);
  assert.match(appSrc, /consumeAppFallbackFlag\(/);

  const cssSrc = readFileSync(path.join(REPO_ROOT, "src", "ui", "public", "styles.css"), "utf8");
  assert.match(cssSrc, /\.btn-open-app\b/);
  assert.match(cssSrc, /\.detail-open-app-btn\b/);
  assert.match(cssSrc, /\.mobile-app-handoff-bar\b/);
  assert.match(cssSrc, /\.app-install-modal\b/);
});

test("Mobile deep-link parser & cold-start resolver normalize engine aliases, support ?session= queries, and open uncached sessions directly", () => {
  assert.equal(normalizeDeepLinkEngine("ag"), "antigravity");
  assert.equal(normalizeDeepLinkEngine("AGY"), "antigravity");
  assert.equal(normalizeDeepLinkEngine("antigravity-acp"), "antigravity");
  assert.equal(normalizeDeepLinkEngine("claude-code"), "claude");
  assert.equal(normalizeDeepLinkEngine("claude_code"), "claude");
  assert.equal(normalizeDeepLinkEngine("codex-cli"), "codex");
  assert.equal(normalizeDeepLinkEngine("gemini-cli"), "gemini");
  assert.equal(normalizeDeepLinkEngine("grok-build"), "cursor");

  assert.equal(normalizeSessionLookupId("ag:uuid-1"), "antigravity:uuid-1");
  assert.equal(normalizeSessionLookupId("claude-code:sess-2"), "claude:sess-2");
  assert.equal(normalizeSessionLookupId("codex-cli:sess-3"), "codex:sess-3");
  assert.equal(normalizeSessionLookupId("gemini-cli:sess-4"), "gemini:sess-4");

  const parsedAliasPath = parseRemoteChatDeepLink("/remote/chat/dev1/claude-code/session/claude-code:sess-2");
  assert.equal(parsedAliasPath?.deviceId, "dev1");
  assert.equal(parsedAliasPath?.engine, "claude");
  assert.equal(parsedAliasPath?.sessionId, "sess-2");
  assert.equal(parsedAliasPath?.path, "/remote/chat/dev1/claude/session/sess-2");

  const parsedShortPath = parseRemoteChatDeepLink("/remote/chat/ag/session/uuid-ag-1");
  assert.equal(parsedShortPath?.deviceId, "");
  assert.equal(parsedShortPath?.engine, "antigravity");
  assert.equal(parsedShortPath?.sessionId, "uuid-ag-1");
  assert.equal(parsedShortPath?.path, "/remote/chat/antigravity/session/uuid-ag-1");

  const parsedQueryComposite = parseRemoteChatDeepLink("https://node.localmcp.net/remote/chat?session=ag:uuid-9");
  assert.equal(parsedQueryComposite?.origin, "https://node.localmcp.net");
  assert.equal(parsedQueryComposite?.engine, "antigravity");
  assert.equal(parsedQueryComposite?.sessionId, "uuid-9");
  assert.equal(parsedQueryComposite?.path, "/remote/chat/antigravity/session/uuid-9");

  const parsedQueryEngineAndSession = parseRemoteChatDeepLink("/remote/chat/dev2?engine=claude-code&session=s-77");
  assert.equal(parsedQueryEngineAndSession?.deviceId, "dev2");
  assert.equal(parsedQueryEngineAndSession?.engine, "claude");
  assert.equal(parsedQueryEngineAndSession?.sessionId, "s-77");
  assert.equal(parsedQueryEngineAndSession?.path, "/remote/chat/dev2/claude/session/s-77");

  const parsedQueryBare = parseRemoteChatDeepLink("/remote/chat?session=bare-subagent-42");
  assert.equal(parsedQueryBare?.engine, "");
  assert.equal(parsedQueryBare?.sessionId, "bare-subagent-42");
  assert.equal(parsedQueryBare?.path, "/remote/chat?session=bare-subagent-42");

  const parsedSchemeAlias = parseRemoteChatDeepLink(
    "localmcp://session?deviceId=dev3&engine=ag&session=ag:uuid-scheme-1"
  );
  assert.equal(parsedSchemeAlias?.deviceId, "dev3");
  assert.equal(parsedSchemeAlias?.engine, "antigravity");
  assert.equal(parsedSchemeAlias?.sessionId, "uuid-scheme-1");
  assert.equal(parsedSchemeAlias?.path, "/remote/chat/dev3/antigravity/session/uuid-scheme-1");

  const coldMatchedAlias = resolveColdDeepLinkTarget({
    route: { deviceId: "dev1", engine: "claude-code", sessionId: "sess-2" },
    sessions: [{ id: "claude:sess-2", engine: "claude", sessionId: "sess-2", title: "Claude Chat" }],
  });
  assert.equal(coldMatchedAlias?.targetId, "claude:sess-2");
  assert.equal(coldMatchedAlias?.mobileDetailOpen, true);
  assert.equal(coldMatchedAlias?.matched?.id, "claude:sess-2");

  const coldUncachedSubagent = resolveColdDeepLinkTarget({
    route: { deviceId: "dev1", engine: "ag", sessionId: "subagent-99" },
    sessions: [{ id: "codex:other", engine: "codex", sessionId: "other" }],
  });
  assert.equal(coldUncachedSubagent?.targetId, "antigravity:subagent-99");
  assert.equal(coldUncachedSubagent?.mobileDetailOpen, true);
  assert.equal(coldUncachedSubagent?.needsDirectFetch, true);
  assert.equal(coldUncachedSubagent?.seedSession?._coldDeepLinkPending, true);

  const coldBareSession = resolveColdDeepLinkTarget({
    route: { sessionId: "bare-subagent-42" },
    sessions: [],
  });
  assert.equal(coldBareSession?.targetId, "bare-subagent-42");
  assert.equal(coldBareSession?.mobileDetailOpen, true);
  assert.equal(coldBareSession?.needsDirectFetch, true);
});

test("Auth redirect analysis preserves /remote/chat?session= and Android bridge consumes/saves pending deep-link routes reliably", () => {
  const extractedQueryTarget = extractSessionDeepLinkTarget(
    "Open https://node.localmcp.net/remote/chat?session=codex:s-101 please"
  );
  assert.equal(extractedQueryTarget, "/remote/chat?session=codex%3As-101");
  const parsedExtracted = parseRemoteChatDeepLink(extractedQueryTarget);
  assert.equal(parsedExtracted?.engine, "codex");
  assert.equal(parsedExtracted?.sessionId, "s-101");

  const keylessQuery = analyzeAuthInput("https://node.localmcp.net/remote/chat?session=ag:uuid-55");
  assert.equal(keylessQuery.kind, "session_link_without_key");
  assert.equal(keylessQuery.targetPath, "/remote/chat?session=ag%3Auuid-55");
  const parsedKeyless = parseRemoteChatDeepLink(keylessQuery.targetPath);
  assert.equal(parsedKeyless?.engine, "antigravity");
  assert.equal(parsedKeyless?.sessionId, "uuid-55");

  const authHtml = renderAuthPageHtml({ mode: "ui", lang: "zh" });
  assert.match(authHtml, /session\|sessionId\|session_id/);

  const prevWindow = globalThis.window;
  try {
    let savedRouteJson = "";
    globalThis.window = {
      __lmcpPendingRemoteChatUrl: "",
      __lmcpPendingSessionId: "",
      mcpMobile: {
        consumePendingRouteJson() {
          const out = savedRouteJson;
          savedRouteJson = "";
          return out;
        },
        setPendingRouteJson(val) {
          savedRouteJson = String(val || "");
        },
      },
    };
    assert.equal(
      savePendingMobileRoute({
        origin: "https://node.localmcp.net",
        deviceId: "dev1",
        engine: "antigravity",
        sessionId: "uuid-55",
        path: "/remote/chat/dev1/antigravity/session/uuid-55",
      }),
      true
    );
    const consumedFromBridge = consumePendingMobileRoute();
    assert.match(consumedFromBridge, /uuid-55/);
    assert.equal(consumePendingMobileRoute(), "");

    globalThis.window.__lmcpPendingRemoteChatUrl = JSON.stringify({
      deviceId: "dev2",
      engine: "claude-code",
      sessionId: "s-hot-wake",
    });
    const consumedFromQueuedWindow = consumePendingMobileRoute();
    const parsedQueued = parseRemoteChatDeepLink(consumedFromQueuedWindow);
    assert.equal(parsedQueued?.deviceId, "dev2");
    assert.equal(parsedQueued?.engine, "claude");
    assert.equal(parsedQueued?.sessionId, "s-hot-wake");

    globalThis.window.__lmcpPendingSessionId = "codex:notif-88";
    assert.equal(consumePendingMobileSessionId(), "codex:notif-88");
    assert.equal(consumePendingMobileSessionId(), "");
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }

  const appSrc = readFileSync(path.join(REPO_ROOT, "src", "ui", "public", "app.js"), "utf8");
  assert.match(appSrc, /patchMasterDetailClassesOnly\(\{\s*skipHistorySync:\s*true\s*\}\)/);
  assert.match(appSrc, /consumePendingMobileRoute\(\)/);
  assert.match(appSrc, /savePendingMobileRoute\(/);
  assert.match(appSrc, /function parseRouteFromLocation\(/);

  const mainKt = readFileSync(
    path.join(REPO_ROOT, "android", "app", "src", "main", "java", "net", "localmcp", "mobile", "MainActivity.kt"),
    "utf8"
  );
  assert.match(mainKt, /dispatchPendingRouteToWebView/);
  assert.match(mainKt, /dispatchPendingSessionToWebView/);
  assert.match(mainKt, /__lmcpPendingRemoteChatUrl/);
  assert.match(mainKt, /deviceStore\.getActiveDevice\(\)/);

  const routerKt = readFileSync(
    path.join(REPO_ROOT, "android", "app", "src", "main", "java", "net", "localmcp", "mobile", "DeepLinkRouter.kt"),
    "utf8"
  );
  assert.match(routerKt, /fun normalizeEngine\(/);
  assert.match(routerKt, /uri\.getQueryParameter\("session"\)/);
});
