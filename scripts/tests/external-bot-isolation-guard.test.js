import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { assertTestIsolation } from "./fixtures/external-bot-isolation-guard.mjs";

test("external Bot service fixture rejects paths outside its isolated test root", () => {
  const parent = path.join(path.parse(process.cwd()).root, "isolated-test-parent");
  const root = path.join(parent, "localmcp-external-server-abc123");
  const environment = Object.fromEntries(["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "CODEX_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "TEMP", "TMP", "TMPDIR", "LOCAL_MCP_DATA_DIR", "LOCAL_CONTROL_ROOTS", "LOCALMCP_RUNTIME_DIR"].map((key) => [key, root]));
  Object.assign(environment, { PATH: process.platform === "win32" ? path.join("C:\\Windows", "System32") : "/usr/bin:/bin", LOCALMCP_TEST_TEMP_PARENT: parent, LOCALMCP_UI_DB_PATH: path.join(root, "ui-cache.sqlite"), LOCALMCP_TEST_BOT_NAMESPACE: "a".repeat(32), ALLOW_AGENTS: "1", PUBLIC_MCP_URL: "https://localmcp.example/mcp", HOST: "127.0.0.1", PORT: "45001", LOCAL_MCP_PEER_DISABLE_UDP_PUNCH: "1", LOCAL_MCP_PEER_DISABLE_DIRECT: "1", LOCAL_MCP_PEER_DISABLE_DISCOVERY: "1" });
  const fake = { homeDir: root, realpath: (value) => path.resolve(value), lstat: () => ({ isSymbolicLink: () => false, isFile: () => true }), exists: () => false };
  assert.deepEqual(assertTestIsolation(environment, fake), { root, port: 45001 });
  const reject = (change, options = fake) => assert.throws(() => assertTestIsolation({ ...environment, ...change }, options), /isolation is invalid/);
  reject({ LOCALMCP_UI_DB_PATH: path.join(parent, "ui-cache.sqlite") });
  reject({ USERPROFILE: parent });
  reject({ HOME: parent });
  reject({ CODEX_HOME: parent });
  reject({ NODE_OPTIONS: "--require=unexpected" });
  reject({ LOCAL_MCP_PEER_DISABLE_DIRECT: "0" });
  reject({ PORT: "35039" });
  reject({ PORT: "35040" });
  reject({ LOCALMCP_TEST_BOT_NAMESPACE: "bad" });
  reject({}, { ...fake, homeDir: parent });
  reject({}, { ...fake, lstat: () => ({ isSymbolicLink: () => true, isFile: () => true }) });
  reject({}, { ...fake, exists: (value) => path.basename(value) === "ui-cache.sqlite", lstat: (value) => ({ isSymbolicLink: () => path.basename(value) === "ui-cache.sqlite", isFile: () => true }) });
  reject({}, { ...fake, exists: (value) => path.basename(value) === ".local-mcp", lstat: (value) => ({ isSymbolicLink: () => path.basename(value) === ".local-mcp", isDirectory: () => true }) });
});
