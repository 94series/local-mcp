"use strict";

const BROWSER_VIEW_PARTITION = "persist:localmcp-browser";
const MAX_BROWSER_VIEWS = 6;

function isAllowedBrowserNavigationUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    return (u.protocol === "http:" || u.protocol === "https:") && Boolean(u.hostname);
  } catch {
    return false;
  }
}

function sanitizeBounds(rect) {
  if (!rect || typeof rect !== "object") return null;
  const x = Math.round(Number(rect.x));
  const y = Math.round(Number(rect.y));
  const width = Math.round(Number(rect.width));
  const height = Math.round(Number(rect.height));
  if (![x, y, width, height].every(Number.isFinite)) return null;
  if (width < 20 || height < 20) return null;
  return { x: Math.max(0, x), y: Math.max(0, y), width, height };
}

function createDesktopBrowserViewHost({
  WebContentsView,
  session = null,
  getWindow = () => null,
  onState = () => {},
  maxViews = MAX_BROWSER_VIEWS,
} = {}) {
  const views = new Map();
  let activeTabId = "";
  let attachedTabId = "";
  let sessionConfigured = false;

  function ensureIsolatedSession() {
    if (sessionConfigured || !session || typeof session.fromPartition !== "function") return;
    sessionConfigured = true;
    try {
      const iso = session.fromPartition(BROWSER_VIEW_PARTITION);
      if (iso && typeof iso.setPermissionRequestHandler === "function") {
        iso.setPermissionRequestHandler((_wc, _permission, callback) => {
          callback(false);
        });
      }
      if (iso && typeof iso.setPermissionCheckHandler === "function") {
        iso.setPermissionCheckHandler(() => false);
      }
    } catch {}
  }

  function detachActive() {
    if (!attachedTabId) return;
    const win = getWindow();
    const rec = views.get(attachedTabId);
    attachedTabId = "";
    if (!win || win.isDestroyed?.() || !rec?.view) return;
    try {
      win.contentView?.removeChildView?.(rec.view);
    } catch {}
  }

  function emitState(tabId, rec, extra = {}) {
    if (!rec?.view?.webContents || rec.view.webContents.isDestroyed?.()) return;
    const wc = rec.view.webContents;
    let url = rec.lastUrl || "";
    let title = rec.lastTitle || "";
    let canGoBack = false;
    let canGoForward = false;
    try {
      const liveUrl = typeof wc.getURL === "function" ? wc.getURL() : "";
      if (isAllowedBrowserNavigationUrl(liveUrl)) url = liveUrl;
      if (typeof wc.getTitle === "function") title = wc.getTitle() || title;
      canGoBack = Boolean(wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack?.());
      canGoForward = Boolean(wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward?.());
    } catch {}
    rec.lastUrl = url;
    rec.lastTitle = title;
    onState({
      tabId,
      url,
      title,
      canGoBack,
      canGoForward,
      ...extra,
    });
  }

  function destroyTab(tabId) {
    const rec = views.get(tabId);
    if (!rec) return false;
    if (attachedTabId === tabId) detachActive();
    if (activeTabId === tabId) activeTabId = "";
    views.delete(tabId);
    try {
      const wc = rec.view?.webContents;
      if (wc && !wc.isDestroyed?.()) {
        if (typeof wc.destroy === "function") wc.destroy();
        else if (typeof wc.close === "function") wc.close({ waitForBeforeUnload: false });
      }
    } catch {}
    return true;
  }

  function ensureView(tabId) {
    const existing = views.get(tabId);
    if (existing && !existing.view?.webContents?.isDestroyed?.()) return existing;
    if (existing) views.delete(tabId);
    if (typeof WebContentsView !== "function") return null;

    ensureIsolatedSession();
    if (views.size >= maxViews) {
      const victim = Array.from(views.keys()).find((k) => k !== activeTabId && k !== tabId);
      if (victim) destroyTab(victim);
    }

    const view = new WebContentsView({
      webPreferences: {
        partition: BROWSER_VIEW_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        safeDialogs: true,
        webviewTag: false,
      },
    });
    const rec = { view, lastUrl: "", lastTitle: "" };
    views.set(tabId, rec);

    const wc = view.webContents;
    if (wc && typeof wc.on === "function") {
      wc.on("will-navigate", (event, targetUrl) => {
        if (!isAllowedBrowserNavigationUrl(targetUrl)) {
          event?.preventDefault?.();
          emitState(tabId, rec, { error: "Blocked non-http(s) navigation" });
        }
      });
      wc.on("will-redirect", (event, targetUrl) => {
        if (!isAllowedBrowserNavigationUrl(targetUrl)) {
          event?.preventDefault?.();
          emitState(tabId, rec, { error: "Blocked non-http(s) redirect" });
        }
      });
      wc.on("did-navigate", (_event, navUrl) => {
        if (isAllowedBrowserNavigationUrl(navUrl)) {
          rec.lastUrl = navUrl;
          emitState(tabId, rec, { error: "" });
        }
      });
      wc.on("did-navigate-in-page", (_event, navUrl) => {
        if (isAllowedBrowserNavigationUrl(navUrl)) {
          rec.lastUrl = navUrl;
          emitState(tabId, rec, { error: "" });
        }
      });
      wc.on("page-title-updated", (_event, title) => {
        rec.lastTitle = String(title || "").trim();
        emitState(tabId, rec);
      });
      wc.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame || errorCode === -3) return;
        emitState(tabId, rec, {
          url: isAllowedBrowserNavigationUrl(validatedURL) ? validatedURL : rec.lastUrl,
          error: String(errorDescription || `Load failed (${errorCode})`),
        });
      });
    }
    if (wc && typeof wc.setWindowOpenHandler === "function") {
      wc.setWindowOpenHandler(({ url }) => {
        if (isAllowedBrowserNavigationUrl(url)) {
          void wc.loadURL?.(url)?.catch?.(() => {});
        }
        return { action: "deny" };
      });
    }
    return rec;
  }

  function handleAction(payload = {}) {
    const action = String(payload?.action || "").trim().toLowerCase();
    const tabId = String(payload?.tabId || "").trim();

    if (action === "hide") {
      detachActive();
      return { ok: true, visible: false };
    }
    if (action === "dispose") {
      dispose();
      return { ok: true, disposed: true };
    }
    if (action === "close") {
      return { ok: true, closed: Boolean(tabId && destroyTab(tabId)) };
    }
    if (action === "navigate") {
      const targetUrl = String(payload?.url || "").trim();
      if (!tabId || !isAllowedBrowserNavigationUrl(targetUrl)) {
        return { ok: false, error: "Only http/https URLs are allowed" };
      }
      const rec = ensureView(tabId);
      if (!rec) return { ok: false, error: "WebContentsView unavailable" };
      activeTabId = tabId;
      rec.lastUrl = targetUrl;
      void rec.view.webContents.loadURL?.(targetUrl)?.catch?.((err) => {
        emitState(tabId, rec, { error: String(err?.message || "Load failed") });
      });
      return { ok: true, tabId, url: targetUrl };
    }
    if (action === "sync") {
      const visible = Boolean(payload?.visible);
      if (!visible || !tabId) {
        detachActive();
        return { ok: true, visible: false };
      }
      const bounds = sanitizeBounds(payload?.rect);
      if (!bounds) {
        detachActive();
        return { ok: true, visible: false };
      }
      const win = getWindow();
      if (!win || win.isDestroyed?.() || (win.isMinimized?.() || win.isVisible?.() === false)) {
        detachActive();
        return { ok: true, visible: false };
      }
      const rec = ensureView(tabId);
      if (!rec) return { ok: false, error: "WebContentsView unavailable" };
      const targetUrl = String(payload?.url || "").trim();
      if (!rec.lastUrl && isAllowedBrowserNavigationUrl(targetUrl)) {
        rec.lastUrl = targetUrl;
        void rec.view.webContents.loadURL?.(targetUrl)?.catch?.((err) => {
          emitState(tabId, rec, { error: String(err?.message || "Load failed") });
        });
      }
      if (attachedTabId !== tabId) {
        detachActive();
        try {
          win.contentView?.addChildView?.(rec.view);
          attachedTabId = tabId;
        } catch {}
      }
      activeTabId = tabId;
      try {
        rec.view.setBounds?.(bounds);
      } catch {}
      return { ok: true, visible: true, tabId, bounds };
    }
    if (action === "back" || action === "forward" || action === "reload") {
      const rec = views.get(tabId || activeTabId);
      const wc = rec?.view?.webContents;
      if (!rec || !wc || wc.isDestroyed?.()) return { ok: false, error: "Tab not found" };
      if (action === "back") {
        if (wc.navigationHistory?.canGoBack?.()) wc.navigationHistory.goBack();
        else if (wc.canGoBack?.()) wc.goBack();
      } else if (action === "forward") {
        if (wc.navigationHistory?.canGoForward?.()) wc.navigationHistory.goForward();
        else if (wc.canGoForward?.()) wc.goForward();
      } else {
        wc.reload?.();
      }
      return { ok: true, action, tabId: tabId || activeTabId };
    }
    return { ok: false, error: `Unsupported browserView action: ${action}` };
  }

  function hide() {
    detachActive();
  }

  function dispose() {
    detachActive();
    for (const tabId of Array.from(views.keys())) {
      destroyTab(tabId);
    }
  }

  return {
    handleAction,
    hide,
    dispose,
    getViewCount: () => views.size,
    getAttachedTabId: () => attachedTabId,
  };
}

module.exports = {
  BROWSER_VIEW_PARTITION,
  MAX_BROWSER_VIEWS,
  isAllowedBrowserNavigationUrl,
  sanitizeBounds,
  createDesktopBrowserViewHost,
};
