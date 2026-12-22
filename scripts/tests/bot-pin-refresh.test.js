import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readBootSnapshotSync, writeBootSnapshotSync } from "../../src/ui/public/boot-snapshot.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test("boot snapshot persists safe botList and botFolders without leaking secrets", () => {
  const storage = createMemoryStorage();
  const hints = { hostDeviceId: "host_1", activeDeviceId: "host_1", origin: "https://example.test" };
  const ok = writeBootSnapshotSync(storage, hints, {
    hostDeviceId: "host_1",
    activeDeviceId: "host_1",
    deviceId: "host_1",
    serverName: "Local",
    botList: [
      {
        botId: "bot_1",
        name: "Standup",
        description: "Daily notes",
        defaultEngine: "antigravity",
        defaultCwd: "C:/work/TONGLi",
        folderId: "f_1",
        sortOrder: 0,
        enabled: true,
        avatarState: "waiting",
        lastActiveAt: 1700000000000,
        secretToken: "must-not-leak",
        runtime: { deviceId: "host_1", engine: "antigravity", sessionId: "s_1", lastInteraction: 1700000000000, token: "nope" },
      },
    ],
    botFolders: [{ id: "f_1", name: "Work", collapsed: false, sortOrder: 1, extra: "drop" }],
  });
  assert.equal(ok, true);
  const snap = readBootSnapshotSync(storage, hints);
  assert.ok(snap);
  assert.equal(snap.botList.length, 1);
  assert.equal(snap.botList[0].botId, "bot_1");
  assert.equal(snap.botList[0].defaultCwd, "C:/work/TONGLi");
  assert.equal(snap.botList[0].secretToken, undefined);
  assert.equal(snap.botList[0].runtime.token, undefined);
  assert.deepEqual(snap.botFolders, [{ id: "f_1", name: "Work", collapsed: false, sortOrder: 1 }]);
});

test("app.js keeps all bots pinned at top, preserves bots on refresh errors, and enables pad/desktop manual refresh", () => {
  const appJs = readFileSync(path.join(repoRoot, "src/ui/public/app.js"), "utf8");
  const stylesCss = readFileSync(path.join(repoRoot, "src/ui/public/styles.css"), "utf8");

  assert.equal(appJs.includes("renderPinnedBotsSectionMarkup({ onlyUnassigned: true })"), false);
  assert.match(appJs, /const pinnedBotsHtml = renderPinnedBotsSectionMarkup\(\{\s*restrictToProjectFilters: !isAllProjectsSelected\(\),?\s*\}\);/);

  assert.match(stylesCss, /\.session-avatar\.is-oba\s*\{[^}]*display:\s*inline-flex;/s);

  assert.equal(appJs.includes("const blocked = () => window.innerWidth > 639"), false);
  assert.match(appJs, /data-action="refresh-session-list"/);
  assert.match(appJs, /if \(action === "refresh-session-list"\)/);
  assert.match(appJs, /await manualRefreshSessionList\(\);/);
  assert.match(appJs, /class="btn btn-icon session-pane-refresh-btn"/);

  assert.match(appJs, /if \(!res\.ok \|\| !Array\.isArray\(res\.data\?\.bots\)\)\s*\{[^}]*return;\s*\}/s);
  assert.match(appJs, /listEl\.querySelector\("\.pinned-bots-section"\)/);
  assert.match(appJs, /listEl\.querySelectorAll\("\[data-bot-pin-row\]"\)/);
});
