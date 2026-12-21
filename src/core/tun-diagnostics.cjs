"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const EXPLICIT_TUN_ADAPTER_RE = /(?:^|[^a-z0-9])(mihomo|clash|meta|sing-?box|wintun)(?:$|[^a-z0-9])/i;
const GENERIC_TUN_ADAPTER_RE = /(?:^|[^a-z0-9])(utun\d*|tun\d*)(?:$|[^a-z0-9])/i;
const MAX_CONFIG_READ_BYTES = 512 * 1024;
const DIRECT_RULE_ARGOTUNNEL_RE =
  /(?:^|[\s,'"-])(?:DOMAIN-SUFFIX|DOMAIN-KEYWORD)\s*,\s*(?:\+?\.)?argotunnel\.com\s*,\s*DIRECT(?:\s*,\s*no-resolve)?(?=$|[\s,'"])/i;
const DIRECT_RULE_CLOUDFLARED_RE =
  /(?:^|[\s,'"-])PROCESS-NAME\s*,\s*cloudflared(?:\.exe)?\s*,\s*DIRECT(?=$|[\s,'"])/i;
const FAKE_IP_MODE_RE = /\benhanced-mode\s*:\s*['"]?fake-ip['"]?(?=$|\s|#)/i;
const FAKE_IP_FILTER_ARGOTUNNEL_RE = /['"]?(?:\+|\*)\.argotunnel\.com['"]?/i;

function isFakeIpAddress(address) {
  const addr = String(address || "").trim();
  return addr.startsWith("198.18.") || addr.startsWith("198.19.");
}

function detectActiveTunAdapter(interfaces = os.networkInterfaces()) {
  for (const [name, entries] of Object.entries(interfaces || {})) {
    if (!Array.isArray(entries) || entries.length === 0) continue;
    const nonInternal = entries.filter((item) => item && !item.internal && String(item.address || "").trim());
    if (nonInternal.length === 0) continue;
    const hasFakeIp = nonInternal.some((item) => isFakeIpAddress(item.address));
    if (EXPLICIT_TUN_ADAPTER_RE.test(name)) {
      return {
        active: true,
        adapterName: name,
        fakeIp: hasFakeIp,
        reason: "explicit_tun_adapter",
      };
    }
    if (GENERIC_TUN_ADAPTER_RE.test(name) && hasFakeIp) {
      return {
        active: true,
        adapterName: name,
        fakeIp: true,
        reason: "generic_tun_fake_ip",
      };
    }
  }
  return {
    active: false,
    adapterName: "",
    fakeIp: false,
    reason: "",
  };
}

function hasActiveTunInterface(interfaces = os.networkInterfaces()) {
  return detectActiveTunAdapter(interfaces).active;
}

function getClashConfigCandidates({ platform = process.platform, env = process.env, homeDir = os.homedir() } = {}) {
  const list = [];
  if (platform === "win32") {
    const appData = String(env?.APPDATA || "").trim() || (homeDir ? path.join(homeDir, "AppData", "Roaming") : "");
    if (appData) {
      list.push(
        path.join(appData, "io.github.clash-verge-rev.clash-verge-rev"),
        path.join(appData, "clash-verge"),
        path.join(appData, "mihomo-party"),
        path.join(appData, "clash-nyanpasu")
      );
    }
    if (homeDir) {
      list.push(path.join(homeDir, ".config", "mihomo"), path.join(homeDir, ".config", "clash"));
    }
    return list;
  }
  if (platform === "darwin") {
    if (homeDir) {
      list.push(
        path.join(homeDir, "Library", "Application Support", "io.github.clash-verge-rev.clash-verge-rev"),
        path.join(homeDir, "Library", "Application Support", "mihomo-party"),
        path.join(homeDir, ".config", "mihomo"),
        path.join(homeDir, ".config", "clash")
      );
    }
    return list;
  }
  const xdgConfig = String(env?.XDG_CONFIG_HOME || "").trim() || (homeDir ? path.join(homeDir, ".config") : "");
  const xdgData = String(env?.XDG_DATA_HOME || "").trim() || (homeDir ? path.join(homeDir, ".local", "share") : "");
  if (xdgData) {
    list.push(path.join(xdgData, "io.github.clash-verge-rev.clash-verge-rev"));
  }
  if (xdgConfig) {
    list.push(
      path.join(xdgConfig, "clash-verge"),
      path.join(xdgConfig, "mihomo-party"),
      path.join(xdgConfig, "mihomo"),
      path.join(xdgConfig, "clash")
    );
  }
  return list;
}

function readTextHeadSafe(filePath, maxBytes = MAX_CONFIG_READ_BYTES) {
  let fd = -1;
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0) return "";
    const len = Math.min(st.size, maxBytes);
    const buf = Buffer.allocUnsafe(len);
    fd = fs.openSync(filePath, "r");
    const bytesRead = fs.readSync(fd, buf, 0, len, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd >= 0) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function getActiveConfigFilesInDir(dir) {
  const candidates = [];
  for (const name of ["clash-verge.yaml", "config.yaml", "mihomo.yaml"]) {
    const p = path.join(dir, name);
    if (fs.existsSync(p)) candidates.push(p);
  }
  return candidates;
}

function inspectRulesText(text) {
  const raw = String(text || "");
  if (!raw) {
    return {
      hasFakeIpEnabled: false,
      hasDirectRule: false,
      hasFakeIpFilter: false,
    };
  }
  const hasFakeIpEnabled = FAKE_IP_MODE_RE.test(raw);
  const hasArgotunnelDirect = DIRECT_RULE_ARGOTUNNEL_RE.test(raw);
  const hasCloudflaredDirect = DIRECT_RULE_CLOUDFLARED_RE.test(raw);
  const hasFakeIpFilter = FAKE_IP_FILTER_ARGOTUNNEL_RE.test(raw);
  return {
    hasFakeIpEnabled,
    hasDirectRule: hasArgotunnelDirect || hasCloudflaredDirect,
    hasFakeIpFilter,
  };
}

function inspectClashBypassConfig({
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir(),
  configDirs = null,
} = {}) {
  const dirs = Array.isArray(configDirs)
    ? configDirs
    : getClashConfigCandidates({ platform, env, homeDir });

  for (const dir of dirs) {
    if (!dir) continue;
    let exists = false;
    try {
      exists = fs.existsSync(dir) && fs.statSync(dir).isDirectory();
    } catch {
      exists = false;
    }
    if (!exists) continue;
    const files = getActiveConfigFilesInDir(dir);
    if (files.length === 0) continue;

    let hasFakeIpEnabled = false;
    let hasDirectRule = false;
    let hasFakeIpFilter = false;
    const inspectedFiles = [];
    for (const file of files) {
      const content = readTextHeadSafe(file);
      if (!content) continue;
      inspectedFiles.push(file);
      const parsed = inspectRulesText(content);
      if (parsed.hasFakeIpEnabled) hasFakeIpEnabled = true;
      if (parsed.hasDirectRule) hasDirectRule = true;
      if (parsed.hasFakeIpFilter) hasFakeIpFilter = true;
    }
    if (inspectedFiles.length === 0) continue;

    return {
      detected: true,
      configDir: dir,
      configFile: inspectedFiles[0],
      hasFakeIpEnabled,
      hasDirectRule,
      hasFakeIpFilter,
      needsBypassRule: !hasDirectRule,
    };
  }

  return {
    detected: false,
    configDir: "",
    configFile: "",
    hasFakeIpEnabled: false,
    hasDirectRule: false,
    hasFakeIpFilter: false,
    needsBypassRule: false,
  };
}

function getRecommendedCloudflaredRules(platform = process.platform) {
  const procName = platform === "win32" ? "cloudflared.exe" : "cloudflared";
  return [
    `PROCESS-NAME,${procName},DIRECT`,
    "DOMAIN-SUFFIX,argotunnel.com,DIRECT",
    "DOMAIN-SUFFIX,cftunnel.com,DIRECT",
  ];
}

function diagnoseTunProxyEnvironment({
  interfaces,
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir(),
  configDirs = null,
  fakeIpDetected = false,
} = {}) {
  const tun = detectActiveTunAdapter(interfaces);
  const proxy = inspectClashBypassConfig({ platform, env, homeDir, configDirs });
  const effectiveFakeIp = Boolean(tun.fakeIp || fakeIpDetected || proxy.hasFakeIpEnabled);
  const needsBypassRule = Boolean(tun.active && proxy.detected && !proxy.hasDirectRule);
  return {
    tunActive: tun.active,
    adapterName: tun.adapterName,
    fakeIp: tun.fakeIp,
    fakeIpDetected: effectiveFakeIp,
    proxyDetected: proxy.detected,
    proxyConfigDir: proxy.configDir,
    proxyConfigFile: proxy.configFile,
    hasDirectRule: proxy.hasDirectRule,
    hasFakeIpFilter: proxy.hasFakeIpFilter,
    needsBypassRule,
    recommendedRules: getRecommendedCloudflaredRules(platform),
    recommendedFakeIpFilters: ["+.argotunnel.com", "+.cftunnel.com"],
  };
}

module.exports = {
  EXPLICIT_TUN_ADAPTER_RE,
  GENERIC_TUN_ADAPTER_RE,
  isFakeIpAddress,
  detectActiveTunAdapter,
  hasActiveTunInterface,
  getClashConfigCandidates,
  inspectRulesText,
  inspectClashBypassConfig,
  getRecommendedCloudflaredRules,
  diagnoseTunProxyEnvironment,
};
