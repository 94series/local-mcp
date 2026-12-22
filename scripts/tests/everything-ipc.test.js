import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  closeEverythingIpcWorker,
  probeSystemEverythingIpc,
  pruneStaleEverythingIpcHelpers,
  querySystemEverythingIpc,
} from "../../src/core/everything-ipc.js";
import { fastSearchCandidateFiles, warmFastSearchIndex } from "../../src/core/fast-search.js";

test("everything-ipc respects disable/test env guards and cleans up stale helper binaries", async () => {
  const prevDisable = process.env.LOCAL_MCP_DISABLE_EVERYTHING_IPC;
  const prevForce = process.env.LOCAL_MCP_FORCE_IPC_SEARCH;
  try {
    process.env.LOCAL_MCP_DISABLE_EVERYTHING_IPC = "1";
    assert.equal(await probeSystemEverythingIpc("", { force: true }), false);
    assert.equal(await querySystemEverythingIpc({ query: "readme", maxResults: 5 }), null);
    closeEverythingIpcWorker();
  } finally {
    if (prevDisable === undefined) delete process.env.LOCAL_MCP_DISABLE_EVERYTHING_IPC;
    else process.env.LOCAL_MCP_DISABLE_EVERYTHING_IPC = prevDisable;
    if (prevForce === undefined) delete process.env.LOCAL_MCP_FORCE_IPC_SEARCH;
    else process.env.LOCAL_MCP_FORCE_IPC_SEARCH = prevForce;
  }

  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-ipc-prune-"));
  try {
    const dir = path.join(tmpRoot, "everything");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "everything-ipc-deadbeef0001.exe"), "old");
    writeFileSync(path.join(dir, "everything-ipc-deadbeef0001.cs"), "old");
    writeFileSync(path.join(dir, "everything-ipc-deadbeef0001.pdb"), "old");
    writeFileSync(path.join(dir, "everything-ipc-keephash0002.exe"), "cur");
    writeFileSync(path.join(dir, "everything-ipc-keephash0002.cs"), "cur");
    writeFileSync(path.join(dir, "unrelated.txt"), "keep");

    const removed = pruneStaleEverythingIpcHelpers(dir, "keephash0002");
    assert.equal(removed.length, 3);
    assert.equal(existsSync(path.join(dir, "everything-ipc-keephash0002.exe")), true);
    assert.equal(existsSync(path.join(dir, "everything-ipc-keephash0002.cs")), true);
    assert.equal(existsSync(path.join(dir, "unrelated.txt")), true);
    assert.equal(existsSync(path.join(dir, "everything-ipc-deadbeef0001.exe")), false);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("fastSearchCandidateFiles falls back cleanly without spawning embedded LocalMCPIndex by default", async () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-no-embedded-"));
  const prevAllow = process.env.LOCAL_MCP_ALLOW_EMBEDDED_EVERYTHING;
  const prevForce = process.env.LOCAL_MCP_FORCE_FAST_SEARCH;
  const prevDisableIpc = process.env.LOCAL_MCP_DISABLE_EVERYTHING_IPC;
  const prevHttp = process.env.EVERYTHING_HTTP_URL;
  try {
    delete process.env.LOCAL_MCP_ALLOW_EMBEDDED_EVERYTHING;
    process.env.LOCAL_MCP_FORCE_FAST_SEARCH = "1";
    process.env.LOCAL_MCP_DISABLE_EVERYTHING_IPC = "1";
    process.env.EVERYTHING_HTTP_URL = "http://127.0.0.1:1/";

    const res = await fastSearchCandidateFiles({
      rootDir: tmpRoot,
      pattern: "*.js",
      maxResults: 10,
      artifactDir: tmpRoot,
      allowedRoots: [tmpRoot],
      assertPublicPath: () => {},
    });
    if (process.platform === "win32") {
      assert.equal(res, null);
    } else if (process.platform === "darwin") {
      assert.ok(res === null || res?.engine === "mdfind", `unexpected macOS fast-search engine: ${res?.engine}`);
    } else {
      assert.ok(res === null || res?.engine !== "everything", `unexpected fast-search engine: ${res?.engine}`);
    }
    assert.notEqual(res?.engine, "everything");
    assert.equal(existsSync(path.join(tmpRoot, "everything", "Everything-LocalMCPIndex.db")), false);
    assert.equal(existsSync(path.join(tmpRoot, "everything", "Everything-LocalMCPIndex.ini")), false);

    // Calling warmFastSearchIndex in test context is a safe no-op
    assert.doesNotThrow(() => warmFastSearchIndex({ artifactDir: tmpRoot, allowedRoots: [tmpRoot] }));
  } finally {
    if (prevAllow === undefined) delete process.env.LOCAL_MCP_ALLOW_EMBEDDED_EVERYTHING;
    else process.env.LOCAL_MCP_ALLOW_EMBEDDED_EVERYTHING = prevAllow;
    if (prevForce === undefined) delete process.env.LOCAL_MCP_FORCE_FAST_SEARCH;
    else process.env.LOCAL_MCP_FORCE_FAST_SEARCH = prevForce;
    if (prevDisableIpc === undefined) delete process.env.LOCAL_MCP_DISABLE_EVERYTHING_IPC;
    else process.env.LOCAL_MCP_DISABLE_EVERYTHING_IPC = prevDisableIpc;
    if (prevHttp === undefined) delete process.env.EVERYTHING_HTTP_URL;
    else process.env.EVERYTHING_HTTP_URL = prevHttp;
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});
