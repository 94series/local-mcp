import { existsSync, lstatSync, realpathSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export function assertTestIsolation(env = process.env, { homeDir = os.homedir(), realUserHome = os.userInfo().homedir, realpath = realpathSync, lstat = lstatSync, exists = existsSync } = {}) {
  const fail = (reason = "") => { throw new Error(reason ? `External Bot test isolation is invalid: ${reason}` : "External Bot test isolation is invalid"); };
  const same = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  const isInsideOrEqual = (parentDir, candidate) => {
    const rel = path.relative(parentDir, candidate);
    return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  };
  let root;
  let parent;
  try {
    const allowed = new Set(["SystemRoot", "SYSTEMROOT", "WINDIR", "ComSpec", "PATHEXT", "PATH", "LANG", "LC_ALL", "LC_CTYPE", "__CF_USER_TEXT_ENCODING", "SYSTEMDRIVE", "HOMEDRIVE", "HOMEPATH", "USERDOMAIN", "USERDOMAIN_ROAMINGPROFILE", "USERNAME", "LOGONSERVER", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "CODEX_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "TEMP", "TMP", "TMPDIR", "LOCALMCP_TEST_TEMP_PARENT", "LOCALMCP_UI_DB_PATH", "LOCALMCP_TEST_BOT_NAMESPACE", "LOCALMCP_TEST_ALLOWED_PORT", "LOCALMCP_RUNTIME_DIR", "LOCAL_MCP_DATA_DIR", "LOCALMCP_INSTANCE_ID", "CONNECTION_MODE", "HOST", "PORT", "MCP_PATH", "SECRET_KEY", "PUBLIC_MCP_URL", "LOCAL_CONTROL_ROOTS", "ALLOW_AGENTS", "LOCAL_MCP_PEER_DISABLE_UDP_PUNCH", "LOCAL_MCP_PEER_DISABLE_DIRECT", "LOCAL_MCP_PEER_DISABLE_DISCOVERY"]);
    const unexpectedKey = Object.keys(env).find((key) => !allowed.has(key));
    if (unexpectedKey) fail(`unexpected env key ${unexpectedKey}`);
    const systemRoot = env.SystemRoot || env.SYSTEMROOT || "C:\\Windows";
    const expectedPath = process.platform === "win32" ? path.join(systemRoot, "System32") : "/usr/bin:/bin";
    if (env.PATH !== expectedPath) fail("unexpected PATH");
    if (!path.isAbsolute(env.LOCALMCP_RUNTIME_DIR || "") || !path.isAbsolute(env.LOCALMCP_TEST_TEMP_PARENT || "")) fail();
    if (lstat(env.LOCALMCP_RUNTIME_DIR).isSymbolicLink()) fail();
    root = realpath(env.LOCALMCP_RUNTIME_DIR);
    parent = realpath(env.LOCALMCP_TEST_TEMP_PARENT);
    if (!same(path.dirname(root), parent) || !/^(?:localmcp-external-server|lmcp-external-ui|localmcp-real-ui|localmcp-bot-race)-[a-zA-Z0-9_-]+$/.test(path.basename(root))) fail();
    const realProfile = realpath(realUserHome);
    if (same(root, realProfile) || same(root, path.join(realProfile, "AppData", "Local")) || same(path.dirname(root), path.join(realProfile, "AppData", "Local")) || isInsideOrEqual(path.join(realProfile, ".local-mcp"), root)) fail();
    if (!same(realpath(homeDir), root)) fail();
    for (const key of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "CODEX_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "TEMP", "TMP", "TMPDIR", "LOCAL_MCP_DATA_DIR", "LOCAL_CONTROL_ROOTS"]) {
      if (!env[key] || !path.isAbsolute(env[key]) || !same(realpath(env[key]), root)) fail();
    }
    if (!env.LOCALMCP_UI_DB_PATH || !path.isAbsolute(env.LOCALMCP_UI_DB_PATH) || !same(realpath(path.dirname(env.LOCALMCP_UI_DB_PATH)), root) || path.basename(env.LOCALMCP_UI_DB_PATH) !== "ui-cache.sqlite") fail();
    if (isInsideOrEqual(path.join(realProfile, ".local-mcp"), realpath(path.dirname(env.LOCALMCP_UI_DB_PATH)))) fail();
    for (const name of ["ui-cache.sqlite", "ui-cache.sqlite-wal", "ui-cache.sqlite-shm", "ui-cache.sqlite-journal", "bots.sqlite", "bots.sqlite-wal", "bots.sqlite-shm"]) {
      const target = path.join(root, name);
      if (exists(target) && (lstat(target).isSymbolicLink() || !lstat(target).isFile())) fail();
    }
    for (const name of [".local-mcp", ".mcp-artifacts", ".mcp-audit", "bots", "bot-pending"]) {
      const target = path.join(root, name);
      if (exists(target) && (lstat(target).isSymbolicLink() || !lstat(target).isDirectory())) fail();
    }
    if (env.NODE_OPTIONS || env.DOTENV_CONFIG_PATH || env.LOCAL_MCP_BUNDLED_APP_DIR || env.LOCAL_MCP_HOT_OVERRIDE_ACTIVE || env.LOCALMCP_BOT_MAIL_URL || env.LOCALMCP_BOT_MAIL_TOKEN) fail();
    if (env.LOCAL_MCP_PEER_DISABLE_UDP_PUNCH !== "1" || env.LOCAL_MCP_PEER_DISABLE_DIRECT !== "1" || env.LOCAL_MCP_PEER_DISABLE_DISCOVERY !== "1") fail();
    if (env.ALLOW_AGENTS === "1" ? !/^[a-f0-9]{32}$/.test(String(env.LOCALMCP_TEST_BOT_NAMESPACE || "")) : env.ALLOW_AGENTS !== "0" || Boolean(env.LOCALMCP_TEST_BOT_NAMESPACE)) fail();
    if (env.ALLOW_AGENTS === "1" && env.PUBLIC_MCP_URL !== "https://localmcp.example/mcp") fail();
    const port = Number(env.PORT);
    if (!Number.isInteger(port) || port < 40000 || port > 59999 || env.HOST !== "127.0.0.1") fail();
    if (env.LOCALMCP_TEST_ALLOWED_PORT !== undefined && Number(env.LOCALMCP_TEST_ALLOWED_PORT) !== port) fail();
    return { root, port };
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("External Bot test isolation is invalid")) throw err;
    return fail("guard check threw");
  }
}

export function restrictTestNetwork(port) {
  const original = net.Socket.prototype.connect;
  const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"]);
  net.Socket.prototype.connect = function (...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const options = first && typeof first === "object" ? first : { port: first, host: typeof args[1] === "string" ? args[1] : "localhost" };
    if (options.path || Number(options.port) !== port || !loopback.has(String(options.host || options.hostname || "localhost").toLowerCase())) {
      process.nextTick(() => this.emit("error", new Error("Network outside isolated test is disabled")));
      return this;
    }
    return original.apply(this, args);
  };
}
