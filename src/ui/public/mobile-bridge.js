const EMBEDDED_SHELL_HOST = "appassets.androidplatform.net";

function getNativeBridge() {
  if (typeof window === "undefined") return null;
  const bridge = window.mcpMobile;
  return bridge && typeof bridge === "object" ? bridge : null;
}

export function isAndroidMobileShell() {
  return Boolean(getNativeBridge());
}

export function isEmbeddedAndroidShell() {
  if (typeof window === "undefined") return false;
  const host = String(window.location?.hostname || "").toLowerCase();
  return host === EMBEDDED_SHELL_HOST && isAndroidMobileShell();
}

export function readActiveMobileDevice() {
  if (!isAndroidMobileShell()) return null;
  const bridge = getNativeBridge();
  try {
    const raw = typeof bridge.getActiveDeviceJson === "function" ? bridge.getActiveDeviceJson() : "";
    if (raw) {
      const parsed = JSON.parse(String(raw));
      if (parsed && typeof parsed === "object" && parsed.origin) {
        return {
          deviceId: String(parsed.deviceId || ""),
          alias: String(parsed.alias || ""),
          origin: String(parsed.origin || "").replace(/\/+$/, ""),
          publicUrl: String(parsed.publicUrl || "").replace(/\/+$/, ""),
          lanCandidates: Array.isArray(parsed.lanCandidates) ? parsed.lanCandidates : [],
          backupOrigins: Array.isArray(parsed.backupOrigins) ? parsed.backupOrigins : [],
          token: String(parsed.token || ""),
          peerToken: String(parsed.peerToken || ""),
          lastActiveAt: Number(parsed.lastActiveAt || 0),
        };
      }
    }
    const baseUrl = String(
      typeof bridge.getApiBaseUrl === "function" ? bridge.getApiBaseUrl() : bridge.apiBaseUrl || ""
    )
      .trim()
      .replace(/\/+$/, "");
    if (!baseUrl) return null;
    return {
      deviceId: "",
      alias: "",
      origin: baseUrl,
      publicUrl: "",
      lanCandidates: [],
      backupOrigins: [],
      token: String(typeof bridge.getAuthToken === "function" ? bridge.getAuthToken() : bridge.authToken || ""),
      peerToken: "",
      lastActiveAt: Date.now(),
    };
  } catch {
    return null;
  }
}

export function normalizeMobileEndpointOrigin(rawUrl) {
  const raw = String(rawUrl || "").trim();
  if (!raw || !/^https?:\/\/[^/\s]+/i.test(raw)) return "";
  try {
    const parsed = new URL(raw);
    return parsed.origin.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

export function collectMobileEndpointCandidates(device = readActiveMobileDevice()) {
  if (!device || typeof device !== "object") return [];
  const seen = new Set();
  const out = [];
  const pushOrigin = (candidate) => {
    const norm = normalizeMobileEndpointOrigin(candidate);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    out.push(norm);
  };
  pushOrigin(device.origin);
  if (Array.isArray(device.lanCandidates)) {
    for (const lan of device.lanCandidates) {
      pushOrigin(lan);
    }
  }
  pushOrigin(device.publicUrl);
  if (Array.isArray(device.backupOrigins)) {
    for (const backup of device.backupOrigins) {
      pushOrigin(backup);
    }
  }
  return out;
}

export function selectMobileDeviceEndpoint(deviceId, preferredOrigin) {
  const bridge = getNativeBridge();
  if (!bridge) return false;
  const cleanId = String(deviceId || "").trim();
  const cleanOrigin = normalizeMobileEndpointOrigin(preferredOrigin);
  if (!cleanOrigin) return false;
  try {
    if (typeof bridge.selectDevice === "function" && cleanId) {
      return Boolean(bridge.selectDevice(cleanId, cleanOrigin));
    }
    if ("apiBaseUrl" in bridge) {
      bridge.apiBaseUrl = cleanOrigin;
      return true;
    }
  } catch {}
  return false;
}

export function syncMobileTheme(mode, isDark) {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.syncTheme !== "function") return;
  const bgHex = isDark ? "#111110" : "#f5f4f1";
  try {
    bridge.syncTheme(String(mode || "auto"), Boolean(isDark), bgHex);
  } catch {}
}

export function triggerMobileHapticTick() {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.hapticTick !== "function") return;
  try {
    bridge.hapticTick();
  } catch {}
}

export function notifyMobileSystem({ title = "", body = "", sessionId = "", kind = "done" } = {}) {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.notify !== "function") return false;
  const cleanTitle = String(title || "LocalMCP").trim();
  const cleanBody = String(body || "").trim();
  if (!cleanBody) return false;
  try {
    bridge.notify(cleanTitle, cleanBody, String(sessionId || ""), String(kind || "done"));
    return true;
  } catch {
    return false;
  }
}

export function openMobileConnectScreen(reason = "") {
  const bridge = getNativeBridge();
  if (bridge && typeof bridge.openConnectScreen === "function") {
    try {
      bridge.openConnectScreen(String(reason || ""));
      return true;
    } catch {}
  }
  if (isEmbeddedAndroidShell()) {
    window.location.href = "/connect.html";
    return true;
  }
  return false;
}

export function notifyMobileAuthExpired() {
  const bridge = getNativeBridge();
  const dev = readActiveMobileDevice();
  if (bridge && typeof bridge.onAuthExpired === "function") {
    try {
      bridge.onAuthExpired(dev?.deviceId || "");
      return true;
    } catch {}
  }
  return openMobileConnectScreen("auth_expired");
}

export function consumePendingMobileRoute() {
  let raw = "";
  const bridge = getNativeBridge();
  if (bridge && typeof bridge.consumePendingRouteJson === "function") {
    try {
      raw = String(bridge.consumePendingRouteJson() || "").trim();
    } catch {}
  }
  if (!raw && typeof window !== "undefined" && window.__lmcpPendingRemoteChatUrl) {
    const queued = window.__lmcpPendingRemoteChatUrl;
    window.__lmcpPendingRemoteChatUrl = null;
    raw = typeof queued === "string" ? queued.trim() : queued;
  }
  return raw || "";
}

export function consumePendingMobileSessionId() {
  if (typeof window !== "undefined" && window.__lmcpPendingSessionId) {
    const sid = String(window.__lmcpPendingSessionId || "").trim();
    window.__lmcpPendingSessionId = "";
    return sid;
  }
  return "";
}

export function savePendingMobileRoute(route) {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.setPendingRouteJson !== "function") return false;
  if (!route || typeof route !== "object") return false;
  try {
    bridge.setPendingRouteJson(JSON.stringify(route));
    return true;
  } catch {
    return false;
  }
}

export async function exportBlobUrlToNative(
  blobUrl,
  fileName = "download.bin",
  mimeType = "application/octet-stream"
) {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.saveBase64Download !== "function") return false;
  try {
    const res = await fetch(String(blobUrl || ""));
    const blob = await res.blob();
    const resolvedMime = String(mimeType || blob.type || "application/octet-stream");
    const b64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = String(reader.result || "");
        const commaIdx = result.indexOf(",");
        resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
      };
      reader.onerror = () => reject(reader.error || new Error("blob_read_failed"));
      reader.readAsDataURL(blob);
    });
    return Boolean(bridge.saveBase64Download(String(b64 || ""), String(fileName || "download.bin"), resolvedMime));
  } catch {
    return false;
  }
}

export function writeMobileClipboardText(text) {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.writeClipboardText !== "function") return null;
  try {
    return Boolean(bridge.writeClipboardText(String(text ?? "")));
  } catch {
    return false;
  }
}

export function hasMobileClipboardText() {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.hasClipboardText !== "function") return null;
  try {
    return Boolean(bridge.hasClipboardText());
  } catch {
    return false;
  }
}

export function readMobileClipboardText() {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.readClipboardText !== "function") return null;
  try {
    return String(bridge.readClipboardText() || "");
  } catch {
    return "";
  }
}

export function consumePendingNativeDrop() {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.consumePendingNativeDropJson !== "function") return null;
  try {
    const raw = String(bridge.consumePendingNativeDropJson() || "").trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function listSavedMobileDevices() {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.listDevicesJson !== "function") return [];
  try {
    const raw = String(bridge.listDevicesJson() || "[]").trim();
    const parsed = JSON.parse(raw || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((d) => d && typeof d === "object" && d.deviceId)
      .map((d) => ({
        deviceId: String(d.deviceId || "").trim(),
        alias: String(d.alias || d.deviceId || "").trim(),
        origin: String(d.origin || "").trim().replace(/\/+$/, ""),
        publicUrl: String(d.publicUrl || "").trim().replace(/\/+$/, ""),
        lanCandidates: Array.isArray(d.lanCandidates) ? d.lanCandidates : [],
        backupOrigins: Array.isArray(d.backupOrigins) ? d.backupOrigins : [],
        token: String(d.token || "").trim(),
        peerToken: String(d.peerToken || "").trim(),
        lastActiveAt: Number(d.lastActiveAt || 0),
      }));
  } catch {
    return [];
  }
}

export function saveAndConnectMobileDevice(record) {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.saveAndConnectDevice !== "function" || !record || typeof record !== "object") {
    return false;
  }
  try {
    return Boolean(bridge.saveAndConnectDevice(JSON.stringify(record)));
  } catch {
    return false;
  }
}

export function removeSavedMobileDevice(deviceId) {
  const bridge = getNativeBridge();
  const cleanId = String(deviceId || "").trim();
  if (!bridge || typeof bridge.removeDevice !== "function" || !cleanId) return false;
  try {
    return Boolean(bridge.removeDevice(cleanId));
  } catch {
    return false;
  }
}

export function startMobileQrScan() {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.startQrScan !== "function") return false;
  try {
    bridge.startQrScan();
    return true;
  } catch {
    return false;
  }
}

export function startMobileLanDiscovery() {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.startLanDiscovery !== "function") return false;
  try {
    bridge.startLanDiscovery();
    return true;
  } catch {
    return false;
  }
}

export function stopMobileLanDiscovery() {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.stopLanDiscovery !== "function") return false;
  try {
    bridge.stopLanDiscovery();
    return true;
  } catch {
    return false;
  }
}

export function readMobileLanPeers() {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.getLanPeersJson !== "function") return [];
  try {
    const parsed = JSON.parse(String(bridge.getLanPeersJson() || "[]"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function readAndroidNodeCapabilities() {
  const bridge = getNativeBridge();
  if (!bridge) {
    return {
      isAndroid: false,
      keystore: false,
      lanDiscovery: false,
      notifications: false,
      qrScan: false,
      accessibility: false,
    };
  }
  let a11yReady = false;
  try {
    if (typeof bridge.getAccessibilityStatus === "function") {
      const raw = String(bridge.getAccessibilityStatus() || "").trim().toLowerCase();
      a11yReady = raw === "ready" || raw === "enabled" || raw === "true";
    }
  } catch {}
  return {
    isAndroid: true,
    keystore: typeof bridge.listDevicesJson === "function",
    lanDiscovery: typeof bridge.startLanDiscovery === "function",
    notifications: typeof bridge.notify === "function",
    qrScan: typeof bridge.startQrScan === "function",
    accessibility: a11yReady,
  };
}
