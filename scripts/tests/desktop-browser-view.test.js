import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  BROWSER_VIEW_PARTITION,
  isAllowedBrowserNavigationUrl,
  sanitizeBounds,
  createDesktopBrowserViewHost,
} = require("../../desktop/browser-view.cjs");

function createFakeEnv() {
  const createdViews = [];
  const childViews = new Set();
  const permissionHandlers = [];

  class FakeWebContents extends EventEmitter {
    constructor() {
      super();
      this.destroyed = false;
      this.url = "";
      this.title = "";
      this.loadedUrls = [];
      this.windowOpenHandler = null;
      this.navigationHistory = {
        canGoBack: () => true,
        canGoForward: () => false,
        goBack: () => { this.wentBack = true; },
        goForward: () => { this.wentForward = true; },
      };
    }
    loadURL(u) { this.url = u; this.loadedUrls.push(u); return Promise.resolve(); }
    getURL() { return this.url; }
    getTitle() { return this.title; }
    reload() { this.reloaded = true; }
    setWindowOpenHandler(fn) { this.windowOpenHandler = fn; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  }

  class FakeWebContentsView {
    constructor(opts) {
      this.opts = opts;
      this.bounds = null;
      this.webContents = new FakeWebContents();
      createdViews.push(this);
    }
    setBounds(b) { this.bounds = b; }
  }

  const fakeSession = {
    fromPartition(name) {
      assert.equal(name, BROWSER_VIEW_PARTITION);
      return {
        setPermissionRequestHandler(fn) { permissionHandlers.push(fn); },
        setPermissionCheckHandler() {},
      };
    },
  };

  let minimized = false;
  let visible = true;
  const fakeWindow = {
    isDestroyed: () => false,
    isMinimized: () => minimized,
    isVisible: () => visible,
    contentView: {
      addChildView: (v) => childViews.add(v),
      removeChildView: (v) => childViews.delete(v),
    },
  };

  return {
    WebContentsView: FakeWebContentsView,
    session: fakeSession,
    getWindow: () => fakeWindow,
    createdViews,
    childViews,
    permissionHandlers,
    setMinimized: (v) => { minimized = v; },
    setVisible: (v) => { visible = v; },
  };
}

test("isAllowedBrowserNavigationUrl and sanitizeBounds enforce strict safety", () => {
  assert.equal(isAllowedBrowserNavigationUrl("https://x.com/home"), true);
  assert.equal(isAllowedBrowserNavigationUrl("http://localhost:3000/test"), true);
  for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "chrome://settings", "about:blank"]) {
    assert.equal(isAllowedBrowserNavigationUrl(bad), false, `must block ${bad}`);
  }
  assert.deepEqual(sanitizeBounds({ x: 100.4, y: -5, width: 420.2, height: 600.8 }), { x: 0 >= 100 ? 0 : 100, y: 0, width: 420, height: 601 });
  assert.equal(sanitizeBounds({ x: 0, y: 0, width: 10, height: 500 }), null);
});

test("createDesktopBrowserViewHost enforces isolated partition, sandbox, protocol guard, z-order hide, and destroy", () => {
  const env = createFakeEnv();
  const states = [];
  const host = createDesktopBrowserViewHost({
    WebContentsView: env.WebContentsView,
    session: env.session,
    getWindow: env.getWindow,
    onState: (s) => states.push(s),
  });

  // Navigate creates isolated sandboxed view with no preload
  assert.equal(host.handleAction({ action: "navigate", tabId: "b:1", url: "file:///etc/passwd" }).ok, false);
  assert.equal(host.handleAction({ action: "navigate", tabId: "b:1", url: "https://x.com/home" }).ok, true);
  assert.equal(env.createdViews.length, 1);

  const prefs = env.createdViews[0].opts.webPreferences;
  assert.equal(prefs.partition, BROWSER_VIEW_PARTITION);
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.webviewTag, false);
  assert.equal(prefs.preload, undefined);

  // Sync attaches view and sets bounds
  const syncRes = host.handleAction({
    action: "sync",
    visible: true,
    tabId: "b:1",
    url: "https://x.com/home",
    rect: { x: 320, y: 80, width: 500, height: 620 },
  });
  assert.equal(syncRes.ok, true);
  assert.equal(env.childViews.size, 1);
  assert.deepEqual(env.createdViews[0].bounds, { x: 320, y: 80, width: 500, height: 620 });

  // Navigation event guard blocks javascript:/file:
  let prevented = false;
  env.createdViews[0].webContents.emit("will-navigate", { preventDefault: () => { prevented = true; } }, "javascript:alert(1)");
  assert.equal(prevented, true);

  // setWindowOpenHandler denies popup windows and blocks unsafe schemes
  const popupRes = env.createdViews[0].webContents.windowOpenHandler({ url: "file:///etc/passwd" });
  assert.deepEqual(popupRes, { action: "deny" });
  assert.equal(env.createdViews[0].webContents.loadedUrls.includes("file:///etc/passwd"), false);

  const safePopup = env.createdViews[0].webContents.windowOpenHandler({ url: "https://github.com" });
  assert.deepEqual(safePopup, { action: "deny" });
  assert.equal(env.createdViews[0].webContents.loadedUrls.includes("https://github.com"), true);

  // Minimized window forces hide
  env.setMinimized(true);
  host.handleAction({ action: "sync", visible: true, tabId: "b:1", rect: { x: 0, y: 0, width: 400, height: 400 } });
  assert.equal(env.childViews.size, 0);
  env.setMinimized(false);

  // Explicit permission denial on isolated session
  let permAllowed = true;
  env.permissionHandlers[0](null, "geolocation", (ok) => { permAllowed = ok; });
  assert.equal(permAllowed, false);

  // Close destroys webContents and detaches
  host.handleAction({ action: "sync", visible: true, tabId: "b:1", rect: { x: 0, y: 0, width: 400, height: 400 } });
  assert.equal(env.childViews.size, 1);
  host.handleAction({ action: "close", tabId: "b:1" });
  assert.equal(env.childViews.size, 0);
  assert.equal(env.createdViews[0].webContents.isDestroyed(), true);
  assert.equal(host.getViewCount(), 0);
  assert.ok(states.length >= 1);
});
