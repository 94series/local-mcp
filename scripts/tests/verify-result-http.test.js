import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Run only after the coordinator approves OS-level process and network isolation.
test("verification HTTP route enforces owner and peer capability boundaries", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-http-"));
  try {
    const env = {
      ...process.env, HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
      TEMP: root, TMP: root, LOCALMCP_UI_DB_PATH: path.join(root, "ui", "test.sqlite"),
      LOCAL_MCP_TASK_LOGS_DIR: path.join(root, "logs"),
    };
    for (const key of ["LOCAL_MCP_BUNDLED_APP_DIR", "LOCAL_MCP_HOT_OVERRIDE_ACTIVE", "LOCAL_MCP_DATA_DIR", "LOCALMCP_URL", "NODE_OPTIONS"]) delete env[key];
    const fixture = fileURLToPath(new URL("./fixtures/verify-result-http.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [fixture, root], { cwd: root, env, encoding: "utf8", timeout: 45_000 });
    assert.equal(result.status, 0, `isolated HTTP permission fixture failed: ${String(result.stderr || result.error?.message || "").trim()}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
