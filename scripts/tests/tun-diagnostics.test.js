import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  detectActiveTunAdapter,
  hasActiveTunInterface,
  getClashConfigCandidates,
  inspectRulesText,
  inspectClashBypassConfig,
  getRecommendedCloudflaredRules,
  diagnoseTunProxyEnvironment,
} from "../../src/core/tun-diagnostics.cjs";
import { RuntimeManager, normalizeTunnelProxyMode } from "../../desktop/runtime-manager.cjs";

async function makeTempDir(t, prefix = "localmcp-tun-diag-") {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("detectActiveTunAdapter detects Clash/Mihomo/sing-box across Windows, macOS, and Linux without false positives", () => {
  // Windows Mihomo TUN with Fake-IP
  const winMihomo = detectActiveTunAdapter({
    WLAN: [{ address: "192.168.18.4", family: "IPv4", internal: false }],
    Mihomo: [{ address: "198.18.0.1", family: "IPv4", internal: false }],
  });
  assert.equal(winMihomo.active, true);
  assert.equal(winMihomo.adapterName, "Mihomo");
  assert.equal(winMihomo.fakeIp, true);

  // macOS utun with Fake-IP
  const macUtunFake = detectActiveTunAdapter({
    en0: [{ address: "192.168.1.20", family: "IPv4", internal: false }],
    utun4: [{ address: "198.18.0.1", family: "IPv4", internal: false }],
  });
  assert.equal(macUtunFake.active, true);
  assert.equal(macUtunFake.adapterName, "utun4");
  assert.equal(macUtunFake.fakeIp, true);

  // macOS normal VPN utun without Fake-IP must NOT trigger
  const macNormalUtun = detectActiveTunAdapter({
    en0: [{ address: "192.168.1.20", family: "IPv4", internal: false }],
    utun3: [{ address: "10.8.0.2", family: "IPv4", internal: false }],
  });
  assert.equal(macNormalUtun.active, false);

  // Linux tun0 with 198.19.x.x Fake-IP
  const linuxTunFake = detectActiveTunAdapter({
    eth0: [{ address: "172.16.0.10", family: "IPv4", internal: false }],
    tun0: [{ address: "198.19.0.1", family: "IPv4", internal: false }],
  });
  assert.equal(linuxTunFake.active, true);
  assert.equal(linuxTunFake.adapterName, "tun0");

  // Docker / WSL / normal Ethernet must NOT trigger
  assert.equal(
    hasActiveTunInterface({
      eth0: [{ address: "192.168.1.10", family: "IPv4", internal: false }],
      docker0: [{ address: "172.17.0.1", family: "IPv4", internal: false }],
      lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
    }),
    false
  );
});

test("getClashConfigCandidates returns expected config roots for win32, darwin, and linux", () => {
  const winDirs = getClashConfigCandidates({
    platform: "win32",
    env: { APPDATA: "C:\\Users\\demo\\AppData\\Roaming" },
    homeDir: "C:\\Users\\demo",
  });
  assert.ok(winDirs.some((d) => d.includes("io.github.clash-verge-rev.clash-verge-rev")));
  assert.ok(winDirs.some((d) => d.includes("mihomo")));

  const macDirs = getClashConfigCandidates({
    platform: "darwin",
    env: {},
    homeDir: "/Users/demo",
  });
  assert.ok(macDirs.some((d) => d.includes("Library") && d.includes("clash-verge-rev")));
  assert.ok(macDirs.some((d) => d.endsWith(path.join(".config", "mihomo"))));

  const linuxDirs = getClashConfigCandidates({
    platform: "linux",
    env: { XDG_CONFIG_HOME: "/home/demo/.config", XDG_DATA_HOME: "/home/demo/.local/share" },
    homeDir: "/home/demo",
  });
  assert.ok(linuxDirs.some((d) => d.includes("io.github.clash-verge-rev.clash-verge-rev")));
  assert.ok(linuxDirs.some((d) => d.endsWith(path.join(".config", "clash"))));
});

test("inspectClashBypassConfig detects missing vs present DIRECT rules and ignores proxy-routed argotunnel rules", async (t) => {
  // 1. Proxied argotunnel rule (NOT DIRECT!) must still flag needsBypassRule = true
  const proxiedParse = inspectRulesText(`
dns:
  enhanced-mode: fake-ip
rules:
  - DOMAIN-SUFFIX,argotunnel.com,HK-Auto
  - MATCH,Proxy
`);
  assert.equal(proxiedParse.hasFakeIpEnabled, true);
  assert.equal(proxiedParse.hasDirectRule, false);
  assert.equal(proxiedParse.hasFakeIpFilter, false);

  // 2. Missing rules in temp Clash Verge dir -> needsBypassRule = true when TUN active
  const dirMissing = await makeTempDir(t, "localmcp-clash-missing-");
  await writeFile(
    path.join(dirMissing, "clash-verge.yaml"),
    [
      "dns:",
      "  enhanced-mode: fake-ip",
      "  fake-ip-filter:",
      "    - '*.lan'",
      "rules:",
      "  - DOMAIN-SUFFIX,google.com,Proxy",
      "  - MATCH,Proxy",
    ].join("\n"),
    "utf8"
  );
  const missingDiag = diagnoseTunProxyEnvironment({
    platform: "win32",
    interfaces: { Mihomo: [{ address: "198.18.0.1", family: "IPv4", internal: false }] },
    configDirs: [dirMissing],
  });
  assert.equal(missingDiag.tunActive, true);
  assert.equal(missingDiag.proxyDetected, true);
  assert.equal(missingDiag.hasDirectRule, false);
  assert.equal(missingDiag.needsBypassRule, true);
  assert.deepEqual(missingDiag.recommendedRules, getRecommendedCloudflaredRules("win32"));

  // 3. Direct rules present -> needsBypassRule = false
  const dirDirect = await makeTempDir(t, "localmcp-clash-direct-");
  await writeFile(
    path.join(dirDirect, "clash-verge.yaml"),
    [
      "dns:",
      "  enhanced-mode: fake-ip",
      "  fake-ip-filter:",
      "    - '*.lan'",
      "    - '+.argotunnel.com'",
      "rules:",
      "  - PROCESS-NAME,cloudflared.exe,DIRECT",
      "  - DOMAIN-SUFFIX,argotunnel.com,DIRECT",
      "  - MATCH,Proxy",
    ].join("\n"),
    "utf8"
  );
  const directDiag = diagnoseTunProxyEnvironment({
    platform: "win32",
    interfaces: { Mihomo: [{ address: "198.18.0.1", family: "IPv4", internal: false }] },
    configDirs: [dirDirect],
  });
  assert.equal(directDiag.hasDirectRule, true);
  assert.equal(directDiag.hasFakeIpFilter, true);
  assert.equal(directDiag.needsBypassRule, false);

  // 4. Same Clash config without active TUN -> needsBypassRule = false
  const noTunDiag = diagnoseTunProxyEnvironment({
    platform: "linux",
    interfaces: { eth0: [{ address: "192.168.1.50", family: "IPv4", internal: false }] },
    configDirs: [dirMissing],
  });
  assert.equal(noTunDiag.tunActive, false);
  assert.equal(noTunDiag.needsBypassRule, false);

  // 5. No Clash config anywhere -> clean negative result
  const emptyInspect = inspectClashBypassConfig({ configDirs: [path.join(dirMissing, "does-not-exist")] });
  assert.equal(emptyInspect.detected, false);
  assert.equal(emptyInspect.needsBypassRule, false);

  // 6. darwin/linux recommended process rule omits .exe
  assert.equal(getRecommendedCloudflaredRules("darwin")[0], "PROCESS-NAME,cloudflared,DIRECT");
  assert.equal(getRecommendedCloudflaredRules("linux")[0], "PROCESS-NAME,cloudflared,DIRECT");
});

test("RuntimeManager logs TUN/Clash bypass hint once when rules are missing and stays silent when present", async (t) => {
  const dataDir = await makeTempDir(t, "localmcp-rm-tun-");
  const missingDir = await makeTempDir(t, "localmcp-rm-clash-miss-");
  await writeFile(
    path.join(missingDir, "clash-verge.yaml"),
    "dns:\n  enhanced-mode: fake-ip\nrules:\n  - MATCH,Proxy\n",
    "utf8"
  );
  const mgr = new RuntimeManager(path.resolve("."), { dataDir });
  t.after(() => mgr.dispose());

  const warnings = [];
  mgr.writeTunnelDiagnosticLine = (level, msg) => warnings.push({ level, msg });

  // Healthy proxy (no failure trigger) MUST stay silent even when rules are missing
  const healthyCheck = mgr.maybeWarnMissingTunBypassRule({
    interfaces: { Mihomo: [{ address: "198.18.0.1", family: "IPv4", internal: false }] },
    configDirs: [missingDir],
    platform: "win32",
  });
  assert.equal(healthyCheck.needsBypassRule, true);
  assert.equal(warnings.length, 0, "Healthy tunnel without failure trigger must stay silent");

  // Once an actual tunnel failure occurs, warn exactly once
  const first = mgr.maybeWarnMissingTunBypassRule({
    interfaces: { Mihomo: [{ address: "198.18.0.1", family: "IPv4", internal: false }] },
    configDirs: [missingDir],
    platform: "win32",
    trigger: "ready_connections_zero",
  });
  const second = mgr.maybeWarnMissingTunBypassRule({
    interfaces: { Mihomo: [{ address: "198.18.0.1", family: "IPv4", internal: false }] },
    configDirs: [missingDir],
    platform: "win32",
    trigger: "http2_timeout",
  });
  assert.equal(first.needsBypassRule, true);
  assert.equal(second.needsBypassRule, true);
  assert.equal(warnings.length, 1, "Must warn only once per session");
  assert.match(warnings[0].msg, /ready_connections_zero/);
  assert.match(warnings[0].msg, /Mihomo/);
  assert.match(warnings[0].msg, /argotunnel\.com/);
});

test("normalizeTunnelProxyMode and RuntimeManager persist auto/proxy/direct proxy policies", async (t) => {
  assert.equal(normalizeTunnelProxyMode(undefined), "auto");
  assert.equal(normalizeTunnelProxyMode("auto"), "auto");
  assert.equal(normalizeTunnelProxyMode("proxy"), "proxy");
  assert.equal(normalizeTunnelProxyMode("include"), "proxy");
  assert.equal(normalizeTunnelProxyMode("direct"), "direct");
  assert.equal(normalizeTunnelProxyMode("exclude"), "direct");
  assert.equal(normalizeTunnelProxyMode("unknown"), "auto");

  const dataDir = await makeTempDir(t, "localmcp-rm-proxymode-");
  const mgr = new RuntimeManager(path.resolve("."), { dataDir });
  t.after(() => mgr.dispose());
  assert.equal(mgr.getSnapshot().settings.tunnelProxyMode, "auto");
  mgr.saveSettings({ tunnelProxyMode: "direct" });
  assert.equal(mgr.getSnapshot().settings.tunnelProxyMode, "direct");
  mgr.saveSettings({ tunnelProxyMode: "proxy" });
  assert.equal(mgr.getSnapshot().settings.tunnelProxyMode, "proxy");
  mgr.saveSettings({ tunnelProxyMode: "invalid" });
  assert.equal(mgr.getSnapshot().settings.tunnelProxyMode, "auto");
});
