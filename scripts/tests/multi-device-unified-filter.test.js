import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";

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

import { computeProjectGroupScore as dbComputeProjectGroupScore } from "../../src/ui/ui-db.js";

const {
  compareProjectGroups,
  computeProjectGroupScore,
  fetchAggregatedPeerSessions,
  makeDeviceProjectKey,
  makeDeviceSessionKey,
  mergeAggregatedDevicePayloads,
  parseDeviceProjectKey,
  resolveDeviceDisplayMeta,
  shouldShowMultiDeviceIndicators,
  toDeviceUiUrl,
} = await import("../../src/ui/public/multi-device-aggregator.js");

const { renderPairedDevicesSectionMarkup } = await import("../../src/ui/public/mobile-tabs-module.js");

test("toDeviceUiUrl routes remote peer endpoints and protects Hub-only prefixes", () => {
  const bypass = [
    "/api/ui/login",
    "/api/ui/session",
    "/api/ui/peers",
    "/api/ui/bots",
    "/api/ui/rooms",
    "/api/ui/policy",
    "/api/ui/file-shares",
  ];

  // Local host URLs remain unchanged
  assert.equal(
    toDeviceUiUrl("win_host_1", "/api/ui/sessions?detail=s1", { hostDeviceId: "win_host_1", bypassPrefixes: bypass }),
    "/api/ui/sessions?detail=s1"
  );
  assert.equal(
    toDeviceUiUrl("local", "/api/ui/workspace/files?cwd=C:/repo", { hostDeviceId: "win_host_1", bypassPrefixes: bypass }),
    "/api/ui/workspace/files?cwd=C:/repo"
  );
  // Before hostDeviceId is initialized on cold boot, never rewrite to /api/peers/<self>
  assert.equal(
    toDeviceUiUrl("win_host_1", "/api/ui/skills", { hostDeviceId: "", bypassPrefixes: bypass }),
    "/api/ui/skills"
  );

  // Remote peer session, workspace, shell, attachment, and WS URLs are rewritten to /api/peers/<id>/ui/*
  assert.equal(
    toDeviceUiUrl("mac_peer_2", "/api/ui/sessions?detail=s1", { hostDeviceId: "win_host_1", bypassPrefixes: bypass }),
    "/api/peers/mac_peer_2/ui/sessions?detail=s1"
  );
  assert.equal(
    toDeviceUiUrl("mac_peer_2", "/api/ui/sessions/send", { hostDeviceId: "win_host_1", bypassPrefixes: bypass }),
    "/api/peers/mac_peer_2/ui/sessions/send"
  );
  assert.equal(
    toDeviceUiUrl("mac_peer_2", "/api/ui/workspace/files?cwd=/Users/dev/repo", { hostDeviceId: "win_host_1", bypassPrefixes: bypass }),
    "/api/peers/mac_peer_2/ui/workspace/files?cwd=/Users/dev/repo"
  );
  assert.equal(
    toDeviceUiUrl("mac_peer_2", "/api/ui/shell/list", { hostDeviceId: "win_host_1", bypassPrefixes: bypass }),
    "/api/peers/mac_peer_2/ui/shell/list"
  );
  assert.equal(
    toDeviceUiUrl("mac_peer_2", "wss://hub.example/api/ui/ws?sessionId=s1", { hostDeviceId: "win_host_1", bypassPrefixes: bypass }),
    "wss://hub.example/api/peers/mac_peer_2/ui/ws?sessionId=s1"
  );

  // Hub-only endpoints and their sub-paths stay on Hub even when targeting a peer
  assert.equal(
    toDeviceUiUrl("mac_peer_2", "/api/ui/bots/bot_1/session", { hostDeviceId: "win_host_1", bypassPrefixes: bypass }),
    "/api/ui/bots/bot_1/session"
  );
  assert.equal(
    toDeviceUiUrl("mac_peer_2", "/api/ui/rooms/r1/messages", { hostDeviceId: "win_host_1", bypassPrefixes: bypass }),
    "/api/ui/rooms/r1/messages"
  );
  assert.equal(
    toDeviceUiUrl("mac_peer_2", "/api/ui/policy", { hostDeviceId: "win_host_1", bypassPrefixes: bypass }),
    "/api/ui/policy"
  );
  // /api/ui/session bypass MUST NOT swallow /api/ui/sessions
  assert.equal(
    toDeviceUiUrl("mac_peer_2", "/api/ui/session", { hostDeviceId: "win_host_1", bypassPrefixes: bypass }),
    "/api/ui/session"
  );
});

test("project and session keys prevent cross-device collisions for same-name projects and identical raw session IDs", () => {
  const winKey = makeDeviceProjectKey("win_host_1", "C:\\Users\\dev\\local-mcp\\");
  const macKey = makeDeviceProjectKey("mac_peer_2", "/Users/dev/local-mcp/");
  const samePathWin = makeDeviceProjectKey("win_host_1", "/repo/local-mcp");
  const samePathMac = makeDeviceProjectKey("mac_peer_2", "/repo/local-mcp");

  assert.equal(winKey, "win_host_1::c:/users/dev/local-mcp");
  assert.equal(macKey, "mac_peer_2::/users/dev/local-mcp");
  assert.notEqual(samePathWin, samePathMac);
  assert.deepEqual(parseDeviceProjectKey(samePathMac), {
    deviceId: "mac_peer_2",
    rawKey: "/repo/local-mcp",
  });
  assert.equal(makeDeviceProjectKey("win_host_1", "__ungrouped__"), "__ungrouped__");

  const nowMs = Date.parse("2026-12-22T02:00:00.000Z");
  const hostMeta = resolveDeviceDisplayMeta({ deviceId: "win_host_1", alias: "Office-Win", isSelf: true, online: true });
  const macMeta = resolveDeviceDisplayMeta({ deviceId: "mac_peer_2", alias: "Studio-Mac", platform: "darwin", online: true });

  const merged = mergeAggregatedDevicePayloads(
    [
      {
        deviceMeta: hostMeta,
        ok: true,
        payload: {
          sessions: [
            {
              id: "antigravity:same-uuid",
              engine: "antigravity",
              title: "Host same-id session",
              projectKey: "/repo/local-mcp",
              projectPath: "/repo/local-mcp",
              projectName: "local-mcp",
              updatedAt: "2026-12-22T01:55:00.000Z",
            },
          ],
          projects: [{ path: "/repo/local-mcp", name: "local-mcp", sessionCount: 4 }],
          stats: {
            totalCount: 4,
            filteredTotal: 4,
            projectGroups: [
              {
                key: "/repo/local-mcp",
                path: "/repo/local-mcp",
                name: "local-mcp",
                totalCount: 4,
                lastActiveMs: nowMs - 2 * 24 * 60 * 60 * 1000,
                activeCount: 0,
              },
            ],
          },
        },
      },
      {
        deviceMeta: macMeta,
        ok: true,
        payload: {
          sessions: [
            {
              id: "antigravity:same-uuid",
              engine: "antigravity",
              title: "Mac same-id session",
              projectKey: "/repo/local-mcp",
              projectPath: "/repo/local-mcp",
              projectName: "local-mcp",
              updatedAt: "2026-12-22T01:58:00.000Z",
            },
          ],
          projects: [{ path: "/repo/local-mcp", name: "local-mcp", sessionCount: 12 }],
          stats: {
            totalCount: 12,
            filteredTotal: 12,
            projectGroups: [
              {
                key: "/repo/local-mcp",
                path: "/repo/local-mcp",
                name: "local-mcp",
                totalCount: 12,
                lastActiveMs: nowMs - 10 * 60 * 1000,
                activeCount: 0,
              },
            ],
          },
        },
      },
    ],
    { nowMs, hostDeviceId: "win_host_1" }
  );

  // Both sessions with identical raw ID survive without overwriting each other
  assert.equal(merged.sessions.length, 2);
  assert.deepEqual(
    merged.sessions.map((s) => s.compositeId),
    [
      makeDeviceSessionKey("mac_peer_2", "antigravity:same-uuid"),
      makeDeviceSessionKey("win_host_1", "antigravity:same-uuid"),
    ]
  );
  assert.equal(merged.sessions[0].sourceDeviceName, "Studio-Mac");
  assert.equal(merged.sessions[1].sourceDeviceName, "Office-Win");

  // Both same-name projects stay distinct via deviceId::canonicalPath and follow weighted decay sorting
  assert.equal(merged.stats.projectGroups.length, 2);
  assert.equal(merged.stats.projectGroups[0].key, "mac_peer_2::/repo/local-mcp");
  assert.equal(merged.stats.projectGroups[1].key, "win_host_1::/repo/local-mcp");
  assert.equal(merged.projects.length, 2);
  assert.equal(merged.stats.totalCount, 16);

  // Filtering to a single device isolates sessions, projects, and counts cleanly
  const macOnly = mergeAggregatedDevicePayloads(
    [
      {
        deviceMeta: hostMeta,
        ok: true,
        payload: { sessions: [{ id: "codex:host-1", engine: "codex", updatedAt: "2026-12-22T01:00:00.000Z" }] },
      },
      {
        deviceMeta: macMeta,
        ok: true,
        payload: { sessions: [{ id: "codex:mac-1", engine: "codex", updatedAt: "2026-12-22T01:10:00.000Z" }] },
      },
    ],
    { nowMs, hostDeviceId: "win_host_1", deviceFilterIds: ["mac_peer_2"] }
  );
  assert.equal(macOnly.sessions.length, 1);
  assert.equal(macOnly.sessions[0].sourceDeviceId, "mac_peer_2");
});

test("cross-device project group weighted sort matches ui-db.js 3-day per-session decay and fallback", () => {
  const nowMs = Date.parse("2026-12-22T02:00:00.000Z");
  const dayMs = 24 * 60 * 60 * 1000;
  const recentHigh = { key: "mac::a", totalCount: 15, lastActiveMs: nowMs - 0.5 * dayMs, activeCount: 0, isUngrouped: false };
  const oldHigh = { key: "win::b", totalCount: 31, lastActiveMs: nowMs - 21 * dayMs, activeCount: 0, isUngrouped: false };
  const activeSmall = { key: "win::c", totalCount: 1, lastActiveMs: nowMs - 5 * dayMs, activeCount: 1, isUngrouped: false };
  const ungrouped = { key: "__ungrouped__", totalCount: 99, lastActiveMs: nowMs, activeCount: 2, isUngrouped: true };

  // Legacy fallback parity (without decayedCount)
  assert.ok(Math.abs(computeProjectGroupScore(recentHigh, nowMs) - dbComputeProjectGroupScore(recentHigh, nowMs)) < 1e-12);
  assert.ok(Math.abs(computeProjectGroupScore(oldHigh, nowMs) - dbComputeProjectGroupScore(oldHigh, nowMs)) < 1e-12);

  const sorted = [ungrouped, oldHigh, recentHigh, activeSmall].sort((a, b) => compareProjectGroups(a, b, nowMs));
  assert.deepEqual(
    sorted.map((g) => g.key),
    ["win::c", "mac::a", "win::b", "__ungrouped__"]
  );

  // Per-session decayedCount parity across devices (active 107-session repo beats 608-session mostly-stale dump)
  const staleDump = {
    key: "win::quietphoenix",
    totalCount: 608,
    decayedCount: 9.11,
    lastActiveMs: nowMs - 0.5 * dayMs,
    activeCount: 0,
    isUngrouped: false,
  };
  const activeRepo = {
    key: "mac::chen_amz",
    totalCount: 107,
    decayedCount: 62.8,
    lastActiveMs: nowMs - 0.2 * dayMs,
    activeCount: 0,
    isUngrouped: false,
  };
  assert.ok(Math.abs(computeProjectGroupScore(staleDump, nowMs) - dbComputeProjectGroupScore(staleDump, nowMs)) < 1e-12);
  assert.ok(Math.abs(computeProjectGroupScore(activeRepo, nowMs) - dbComputeProjectGroupScore(activeRepo, nowMs)) < 1e-12);
  assert.ok(computeProjectGroupScore(activeRepo, nowMs) > computeProjectGroupScore(staleDump, nowMs));

  const decayedSorted = [ungrouped, staleDump, activeRepo].sort((a, b) => compareProjectGroups(a, b, nowMs));
  assert.deepEqual(
    decayedSorted.map((g) => g.key),
    ["mac::chen_amz", "win::quietphoenix", "__ungrouped__"]
  );

  // mergeAggregatedDevicePayloads preserves per-group decayedCount and sums ungrouped decayedCount across devices
  const merged = mergeAggregatedDevicePayloads(
    [
      {
        deviceMeta: { sourceDeviceId: "win_1", sourceDeviceName: "Win", sourceDeviceType: "monitor", isSelf: true },
        ok: true,
        payload: {
          sessions: [],
          stats: {
            projectGroups: [
              { key: "c:/quietphoenix", name: "quietphoenix", path: "C:\\quietphoenix", totalCount: 608, decayedCount: 9.11, lastActiveMs: nowMs - 0.5 * dayMs, isUngrouped: false },
              { key: "__ungrouped__", name: "", path: "", totalCount: 10, decayedCount: 3.25, lastActiveMs: nowMs - 0.5 * dayMs, isUngrouped: true },
            ],
          },
        },
      },
      {
        deviceMeta: { sourceDeviceId: "mac_2", sourceDeviceName: "Mac", sourceDeviceType: "laptop", isSelf: false },
        ok: true,
        payload: {
          sessions: [],
          stats: {
            projectGroups: [
              { key: "/Users/dev/chen_amz", name: "chen_amz", path: "/Users/dev/chen_amz", totalCount: 107, decayedCount: 62.8, lastActiveMs: nowMs - 0.2 * dayMs, isUngrouped: false },
              { key: "__ungrouped__", name: "", path: "", totalCount: 5, decayedCount: 1.5, lastActiveMs: nowMs - 0.1 * dayMs, isUngrouped: true },
            ],
          },
        },
      },
    ],
    { nowMs, hostDeviceId: "win_1" }
  );
  assert.deepEqual(
    merged.stats.projectGroups.map((g) => g.key),
    ["mac_2::/users/dev/chen_amz", "win_1::c:/quietphoenix", "__ungrouped__"]
  );
  assert.equal(merged.stats.projectGroups[0].decayedCount, 62.8);
  assert.equal(merged.stats.projectGroups[1].decayedCount, 9.11);
  assert.equal(merged.stats.projectGroups[2].decayedCount, 4.75);
});

test("fetchAggregatedPeerSessions isolates slow/timed-out and failed peers while healthy peers merge incrementally", async () => {
  const settledOrder = [];
  const results = await fetchAggregatedPeerSessions({
    timeoutMs: 300,
    peers: [
      { deviceId: "mac_fast", alias: "Studio-Mac" },
      { deviceId: "linux_hang", alias: "Lab-Server" },
      { deviceId: "win_err", alias: "Down-Win" },
    ],
    fetchPeerSessions: async (peer, { signal }) => {
      if (peer.deviceId === "mac_fast") {
        await new Promise((r) => setTimeout(r, 20));
        return { ok: true, status: 200, data: { sessions: [{ id: "codex:mac-ok", engine: "codex" }] } };
      }
      if (peer.deviceId === "win_err") {
        return { ok: false, status: 503, data: { code: "PEER_OFFLINE", error: "Offline" } };
      }
      // Hang until aborted by timeout
      return new Promise((_, reject) => {
        signal?.addEventListener("abort", () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    },
    onPeerSettled: (res) => {
      settledOrder.push(`${res.peerId}:${res.ok ? "ok" : res.code}`);
    },
  });

  assert.equal(results.length, 3);
  const byId = new Map(results.map((r) => [r.peerId, r]));
  assert.equal(byId.get("mac_fast").ok, true);
  assert.equal(byId.get("mac_fast").payload.sessions.length, 1);
  assert.equal(byId.get("win_err").ok, false);
  assert.equal(byId.get("win_err").code, "PEER_OFFLINE");
  assert.equal(byId.get("linux_hang").ok, false);
  assert.equal(byId.get("linux_hang").timedOut, true);
  assert.equal(byId.get("linux_hang").code, "PEER_TIMEOUT");
  // Fast healthy peer settles before slow timeout
  assert.ok(settledOrder.indexOf("mac_fast:ok") < settledOrder.indexOf("linux_hang:PEER_TIMEOUT"));
});

test("shouldShowMultiDeviceIndicators keeps single-device zero-noise and ignores external contacts", () => {
  assert.equal(shouldShowMultiDeviceIndicators([]), false);
  assert.equal(shouldShowMultiDeviceIndicators([{ deviceId: "win_1", isSelf: true }]), false);
  assert.equal(
    shouldShowMultiDeviceIndicators([
      { deviceId: "win_1", isSelf: true },
      { deviceId: "ext_alice", contactType: "contact" },
    ]),
    false
  );
  assert.equal(
    shouldShowMultiDeviceIndicators([
      { deviceId: "win_1", isSelf: true },
      { deviceId: "mac_2", online: true },
    ]),
    true
  );
});

test("renderPairedDevicesSectionMarkup houses low-frequency ops and protects active native hub from removal", () => {
  const html = renderPairedDevicesSectionMarkup({
    isAndroid: true,
    activeDeviceId: "mac_2",
    nativeMobileDeviceId: "win_hub",
    devices: [
      { deviceId: "win_hub", savedDeviceId: "win_hub", alias: "Hub-A", isSelf: true, online: true, savedMobile: true, peerMerged: true },
      { deviceId: "mac_2", alias: "Mac-B", platform: "darwin", online: true, transportMode: "direct", rttMs: 14, ownerAccess: true },
      { deviceId: "lnx_3", alias: "Readonly-Linux", platform: "linux", online: false, permission: "readonly" },
      { deviceId: "saved_old", savedDeviceId: "saved_old", alias: "Old-Laptop", savedMobile: true, online: true },
    ],
    peersCopy: {
      pairedDevicesSettingsRow: "Paired Devices",
      addDeviceBtn: "Add Device",
      linkDirect: "Direct",
      linkRelay: "Relay",
      currentDeviceTag: "Active",
      readonlyTag: "Read-only",
      statusReconnecting: "Waiting",
    },
  });

  assert.match(html, /data-me-paired-devices="1"/);
  assert.match(html, /data-action="peer-toggle-owner-access" data-device-id="mac_2" data-enabled="1"/);
  assert.match(html, /data-action="connect-remove-saved-device" data-device-id="saved_old"/);
  assert.doesNotMatch(html, /data-action="connect-remove-saved-device" data-device-id="win_hub"/);
  assert.match(html, /Read-only/);
  assert.match(html, /14 ms/);
  assert.match(html, /data-action="open-peers-modal"/);
});

test("filter-device-option active checkbox applies gold fill and border for dark/light contrast", () => {
  const css = readFileSync(new URL("../../src/ui/public/styles.css", import.meta.url), "utf8");
  const ruleRe = /\.filter-device-option\.is-active\s+\.combo-check\s*\{([^}]*)\}/;
  const match = css.match(ruleRe);
  assert.ok(match, "missing .filter-device-option.is-active .combo-check rule in styles.css");
  assert.match(match[1], /background\s*:\s*var\(--gold\)/);
  assert.match(match[1], /border-color\s*:\s*var\(--gold\)/);
});
