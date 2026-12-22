import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createRuntimeConfig } from "../../src/core/config.js";
import {
  buildPublicMcpEndpointCandidates,
  buildRemoteSessionUrl,
  buildRemoteSessionUrls,
  buildRemoteWorkbenchLinks,
  normalizeBackupOrigins,
} from "../../src/core/remote-links.js";
import { buildMcpRuntimeInfo } from "../../src/core/updater-client.js";
import { collectMobileEndpointCandidates } from "../../src/ui/public/mobile-bridge.js";
import {
  collectEndpointOriginCandidates,
  fetchWithOriginFallback,
  parseMobileConnectInput,
} from "../../src/ui/public/mobile-connect-helpers.js";
import { DEFAULT_STUN_SERVERS as PEER_STUN_SERVERS } from "../../src/peers/stun.js";
import { createPeerStore } from "../../src/peers/store.js";
import { PeerTransportManager } from "../../src/peers/transport.js";
import { DEFAULT_BROWSER_ICE_SERVERS } from "../../src/ui/webrtc/peer-session.js";
import { DEFAULT_STUN_SERVERS as WEBRTC_STUN_SERVERS } from "../../src/ui/webrtc/stun-ice.js";

test("normalizeBackupOrigins deduplicates, strips paths, rejects invalid/credentials, and excludes primary", () => {
  const out = normalizeBackupOrigins(
    "https://mcp-cn.quietphoenix.top/mcp, https://mcp.localmcp.net/mcp, https://mcp-cn.quietphoenix.top/, https://user:pass@evil.example.com, ftp://bad.example.com, https://b2.example.com:8443/x",
    { primaryOrigin: "https://mcp.localmcp.net/mcp" }
  );
  assert.deepEqual(out, ["https://mcp-cn.quietphoenix.top", "https://b2.example.com:8443"]);
});

test("runtime config parses and hot-reloads PUBLIC_MCP_BACKUP_URLS", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-backup-cfg-"));
  const envFile = path.join(tmp, ".env");
  try {
    writeFileSync(
      envFile,
      [
        "PORT=8787",
        "PUBLIC_MCP_URL=https://mcp-a.localmcp.net/mcp",
        "PUBLIC_MCP_BACKUP_URLS=https://mcp-a-cn.quietphoenix.top/mcp, https://mcp-a.localmcp.net/mcp",
      ].join("\n"),
      "utf8"
    );
    const cfg = createRuntimeConfig({
      cwd: tmp,
      env: {
        PORT: "8787",
        ENV_FILE_PATH: envFile,
        PUBLIC_MCP_URL: "https://mcp-a.localmcp.net/mcp",
        PUBLIC_MCP_BACKUP_URLS: "https://mcp-a-cn.quietphoenix.top/mcp, https://mcp-a.localmcp.net/mcp",
      },
    });
    cfg.state.envFilePath = envFile;
    assert.deepEqual(cfg.state.publicMcpBackupUrls, ["https://mcp-a-cn.quietphoenix.top"]);

    const info = buildMcpRuntimeInfo({ config: cfg });
    assert.deepEqual(info.publicMcpBackupUrls, ["https://mcp-a-cn.quietphoenix.top"]);

    writeFileSync(
      envFile,
      [
        "PORT=8787",
        "PUBLIC_MCP_URL=https://mcp-a.localmcp.net/mcp",
        "PUBLIC_MCP_BACKUP_URLS=https://mcp-b-cn.quietphoenix.top/mcp",
      ].join("\n"),
      "utf8"
    );
    assert.equal(cfg.reload({ force: true }), true);
    assert.deepEqual(cfg.state.publicMcpBackupUrls, ["https://mcp-b-cn.quietphoenix.top"]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("remote-links generates additive backup URLs while preserving primary compatibility", () => {
  const config = {
    state: {
      port: 8787,
      mcpPath: "/mcp",
      deviceId: "dev-1",
      publicMcpUrl: "https://mcp-1.localmcp.net/mcp",
      publicMcpBackupUrls: ["https://mcp-1-cn.quietphoenix.top", "https://mcp-1-alt.example.com/mcp"],
    },
  };
  const links = buildRemoteWorkbenchLinks({ config });
  assert.equal(links.publicOrigin, "https://mcp-1.localmcp.net");
  assert.equal(links.workbenchUrl, "https://mcp-1.localmcp.net/remote/chat/dev-1");
  assert.deepEqual(links.backupOrigins, ["https://mcp-1-cn.quietphoenix.top", "https://mcp-1-alt.example.com"]);
  assert.deepEqual(links.backupPortalUrls, ["https://mcp-1-cn.quietphoenix.top/", "https://mcp-1-alt.example.com/"]);
  assert.deepEqual(links.backupWorkbenchUrls, [
    "https://mcp-1-cn.quietphoenix.top/remote/chat/dev-1",
    "https://mcp-1-alt.example.com/remote/chat/dev-1",
  ]);

  const endpoints = buildPublicMcpEndpointCandidates({ config });
  assert.equal(endpoints.primaryUrl, "https://mcp-1.localmcp.net/mcp");
  assert.deepEqual(endpoints.candidates, [
    "https://mcp-1.localmcp.net/mcp",
    "https://mcp-1-cn.quietphoenix.top/mcp",
    "https://mcp-1-alt.example.com/mcp",
  ]);

  assert.equal(
    buildRemoteSessionUrl({ config, engine: "codex", sessionId: "abc-123" }),
    "https://mcp-1.localmcp.net/remote/chat/dev-1/codex/session/abc-123"
  );
  const multi = buildRemoteSessionUrls({ config, engine: "codex", sessionId: "abc-123" });
  assert.deepEqual(multi.candidates, [
    "https://mcp-1.localmcp.net/remote/chat/dev-1/codex/session/abc-123",
    "https://mcp-1-cn.quietphoenix.top/remote/chat/dev-1/codex/session/abc-123",
    "https://mcp-1-alt.example.com/remote/chat/dev-1/codex/session/abc-123",
  ]);
});

test("parseMobileConnectInput and collectMobileEndpointCandidates preserve backupOrigins", () => {
  const fromUri = parseMobileConnectInput(
    "localmcp://pair?origin=https%3A%2F%2Fmcp.localmcp.net&backupOrigins=https%3A%2F%2Fmcp-cn.quietphoenix.top%2Chttp%3A%2F%2Fbad.example.com&key=abc"
  );
  assert.equal(fromUri.origin, "https://mcp.localmcp.net");
  assert.deepEqual(fromUri.backupOrigins, ["https://mcp-cn.quietphoenix.top"]);

  const fromHttps = parseMobileConnectInput(
    "https://mcp.localmcp.net/remote/chat?fallback=https://mcp-cn.quietphoenix.top,https://mcp.localmcp.net"
  );
  assert.deepEqual(fromHttps.backupOrigins, ["https://mcp-cn.quietphoenix.top"]);

  const ordered = collectMobileEndpointCandidates({
    origin: "https://mcp.localmcp.net",
    lanCandidates: ["http://192.168.1.10:8787"],
    publicUrl: "https://mcp.localmcp.net",
    backupOrigins: ["https://mcp-cn.quietphoenix.top", "https://mcp.localmcp.net"],
  });
  assert.deepEqual(ordered, [
    "https://mcp.localmcp.net",
    "http://192.168.1.10:8787",
    "https://mcp-cn.quietphoenix.top",
  ]);

  const helperOrdered = collectEndpointOriginCandidates({
    lanCandidates: ["http://192.168.1.10:8787"],
    primaryOrigin: "https://mcp.localmcp.net",
    backupOrigins: ["https://mcp-cn.quietphoenix.top"],
  });
  assert.deepEqual(helperOrdered, [
    "http://192.168.1.10:8787",
    "https://mcp.localmcp.net",
    "https://mcp-cn.quietphoenix.top",
  ]);
});

test("fetchWithOriginFallback fails over on network error and 504, but not on 401", async () => {
  const seen = [];
  const res = await fetchWithOriginFallback(
    ["https://slow.localmcp.net", "https://gw-err.example.com", "https://cn-ok.quietphoenix.top"],
    "/api/ui/session-check",
    { method: "GET" },
    {
      fetchImpl: async (url) => {
        seen.push(url);
        if (url.startsWith("https://slow.localmcp.net")) {
          throw new Error("ETIMEDOUT");
        }
        if (url.startsWith("https://gw-err.example.com")) {
          return { ok: false, status: 504, body: { cancel: async () => {} } };
        }
        return { ok: true, status: 200, json: async () => ({ authenticated: true }) };
      },
    }
  );
  assert.equal(res.origin, "https://cn-ok.quietphoenix.top");
  assert.equal(res.response.status, 200);
  assert.equal(seen.length, 3);
  assert.equal(res.attempts[0].failover, true);
  assert.equal(res.attempts[1].status, 504);
  assert.equal(res.attempts[1].failover, true);

  const authSeen = [];
  const authRes = await fetchWithOriginFallback(
    ["https://primary.localmcp.net", "https://backup.quietphoenix.top"],
    "/api/ui/login",
    { method: "POST" },
    {
      fetchImpl: async (url) => {
        authSeen.push(url);
        return { ok: false, status: 401, json: async () => ({ ok: false }) };
      },
    }
  );
  assert.equal(authRes.origin, "https://primary.localmcp.net");
  assert.equal(authRes.response.status, 401);
  assert.deepEqual(authSeen, ["https://primary.localmcp.net/api/ui/login"]);
});

test("default STUN/ICE servers prioritize live mainland CN endpoints without dead stun.miwifi.com", () => {
  assert.equal(PEER_STUN_SERVERS.includes("stun.chat.bilibili.com:3478"), true);
  assert.equal(PEER_STUN_SERVERS.includes("stun.cdnbye.com:3478"), true);
  assert.equal(PEER_STUN_SERVERS.some((s) => s.includes("miwifi")), false);

  const rtcHosts = WEBRTC_STUN_SERVERS.map((s) => s.host);
  assert.equal(rtcHosts.includes("stun.chat.bilibili.com"), true);
  assert.equal(rtcHosts.includes("stun.cdnbye.com"), true);
  assert.equal(rtcHosts.includes("stun.miwifi.com"), false);

  const browserUrls = DEFAULT_BROWSER_ICE_SERVERS.flatMap((entry) => entry.urls || []);
  assert.equal(browserUrls.includes("stun:stun.chat.bilibili.com:3478"), true);
  assert.equal(browserUrls.includes("stun:stun.cdnbye.com:3478"), true);
});

test("peerStore propagates PUBLIC_MCP_BACKUP_URLS and PeerTransportManager fails over relay and retries P2P on high latency", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-peer-p2p-"));
  try {
    const cfg = createRuntimeConfig({
      cwd: tmp,
      env: {
        PORT: "8787",
        PUBLIC_MCP_URL: "https://mcp-node.localmcp.net/mcp",
        PUBLIC_MCP_BACKUP_URLS: "https://mcp-node-cn.quietphoenix.top/mcp",
      },
    });
    const store = createPeerStore({
      config: cfg,
      filePath: path.join(tmp, "peers.json"),
    });
    const selfInfo = store.getSelfInfo();
    assert.deepEqual(selfInfo.endpoints.backupHttpUrls, ["https://mcp-node-cn.quietphoenix.top"]);
    assert.deepEqual(selfInfo.endpoints.backupWsUrls, ["wss://mcp-node-cn.quietphoenix.top"]);

    const mgr = new PeerTransportManager({
      localDeviceId: "dev_alpha",
      enableDirectListener: false,
      enableLanDiscovery: false,
      enableIpv6: false,
      enableUdpPunch: false,
      highLatencyDirectTriggerMs: 250,
      directUpgradeCooldownMs: 60_000,
    });
    const peer = mgr._ensurePeerEntry(
      {
        deviceId: "dev_beta",
        peerToken: "secret-peer-tok",
        relayUrl: "wss://primary-down.localmcp.net/api/peers/ws",
        backupRelayUrls: ["https://backup-ok.quietphoenix.top"],
      },
      { autoConnect: false }
    );
    assert.deepEqual(peer.config.backupRelayUrls, ["wss://backup-ok.quietphoenix.top/api/peers/ws"]);

    const dialed = [];
    const fakeRelayLink = {
      tier: "relay",
      closed: false,
      rttSamples: [],
      rttMs: null,
      close() {
        this.closed = true;
      },
    };
    mgr._dialPeerWs = async (url) => {
      dialed.push(url);
      if (url.includes("primary-down.localmcp.net")) {
        throw new Error("ETIMEDOUT");
      }
      return fakeRelayLink;
    };
    mgr._onLinkAuthenticated = (p, link) => {
      p.links.set(link.tier, link);
      p.activeLink = link;
    };

    const linked = await mgr._probeRelay(peer);
    assert.equal(linked, fakeRelayLink);
    assert.equal(dialed.length, 2);
    assert.equal(dialed[0].startsWith("wss://primary-down.localmcp.net/api/peers/ws"), true);
    assert.equal(dialed[1].startsWith("wss://backup-ok.quietphoenix.top/api/peers/ws"), true);

    let upgradeCalls = 0;
    mgr._triggerRendezvousUpgrades = async () => {
      upgradeCalls += 1;
    };
    // Low latency relay sample should NOT trigger direct retry.
    mgr._recordRttSample(peer, fakeRelayLink, 80);
    assert.equal(upgradeCalls, 0);

    // High latency relay sample (>= 250ms) resets stale punch signature and triggers direct upgrade once within cooldown.
    peer.punchAttemptedForSig = "stale-sig";
    mgr._recordRttSample(peer, fakeRelayLink, 420);
    mgr._recordRttSample(peer, fakeRelayLink, 480);
    assert.equal(upgradeCalls, 1);
    assert.equal(peer.punchAttemptedForSig, "");

    // Second high-latency sample inside cooldown should NOT spam upgrades.
    mgr._recordRttSample(peer, fakeRelayLink, 600);
    assert.equal(upgradeCalls, 1);
    await mgr.close();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
