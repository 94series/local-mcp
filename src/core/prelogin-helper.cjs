"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile, execFileSync } = require("node:child_process");
const {
  listLiveInstances,
  probeLocalMcpHealth,
  sanitizeProfileSlug,
} = require("./instance-coordination.cjs");

const DESKTOP_PRELOGIN_PROFILE = "desktop-prelogin";
const DESKTOP_PRELOGIN_TASK_NAME = "LocalMCP-CLI-desktop-prelogin";
const WIN_MARKER = "@rem Managed by localmcp-cli";
const DEFAULT_SCM_RESET_SEC = 86400;
const DEFAULT_SCM_ACTIONS = "restart/5000/restart/5000/restart/10000";

const RESERVED_PRELOGIN_NAMES = new Set([
  "stable",
  "cli-latest",
  "4060-stable",
  "localmcp-stable-watchdog",
  "localmcp-cli-latest-watchdog",
  "localmcp-4060-stable",
  "localmcp-cli-stable",
  "localmcp-cli-cli-latest",
  "localmcp-cli-4060-stable",
]);

const RESERVED_HOT_STANDBY_PORTS = new Set([35039, 35040]);
const RESERVED_HOT_STANDBY_DIR_TOKENS = [".local-mcp-stable", ".local-mcp-cli-latest"];
const RESERVED_HOT_STANDBY_NAME_TOKENS = ["stable", "cli-latest", "4060-stable"];

function isReservedHotStandbyDataDir(dataDir) {
  const clean = String(dataDir || "").trim().toLowerCase();
  if (!clean) return false;
  return RESERVED_HOT_STANDBY_DIR_TOKENS.some((token) => clean.includes(token));
}

function isReservedHotStandbyIdentity(value) {
  const clean = String(value || "").trim().toLowerCase();
  if (!clean) return false;
  if (RESERVED_PRELOGIN_NAMES.has(clean)) return true;
  const parts = clean.split(/[:/\\]+/).filter(Boolean);
  if (parts.some((part) => RESERVED_PRELOGIN_NAMES.has(part))) return true;
  return RESERVED_HOT_STANDBY_NAME_TOKENS.some((token) => clean.includes(token));
}

function isReservedHeadlessCandidate(candidate) {
  if (!candidate || typeof candidate !== "object") return false;
  const port = Number(candidate.port);
  if (RESERVED_HOT_STANDBY_PORTS.has(port)) return true;
  if (isReservedHotStandbyDataDir(candidate.dataDir)) return true;
  if (isReservedHotStandbyIdentity(candidate.instanceId)) return true;
  if (isReservedHotStandbyIdentity(candidate.profile)) return true;
  return false;
}

const VALID_PUBLIC_CLI_PROVIDERS = new Set([
  "auto",
  "tunnl_gg",
  "localhost_run",
  "cloudflare_quick",
  "cloudflare_auth",
  "frp_custom",
  "tailscale_funnel",
]);

function assertSafePreloginName(name, kind = "profile") {
  const clean = String(name || "").trim().toLowerCase();
  if (!clean) return;
  if (RESERVED_PRELOGIN_NAMES.has(clean)) {
    throw new Error(`Refusing to manage reserved Windows ${kind}: ${name}`);
  }
}

function resolvePreloginTaskName(profile = DESKTOP_PRELOGIN_PROFILE) {
  const slug = sanitizeProfileSlug(profile);
  if (slug) assertSafePreloginName(slug, "profile");
  const taskName = slug ? `LocalMCP-CLI-${slug}` : "LocalMCP-CLI";
  assertSafePreloginName(taskName, "task");
  return taskName;
}

function resolvePreloginProfileHome(userHome = os.homedir(), profile = DESKTOP_PRELOGIN_PROFILE) {
  const slug = sanitizeProfileSlug(profile);
  const base = path.join(userHome || os.homedir(), ".local-mcp");
  return slug ? path.join(base, "profiles", slug) : base;
}

function isManagedWindowsScript(scriptPath, fsMod = fs) {
  if (!fsMod.existsSync(scriptPath)) return true;
  try {
    const content = fsMod.readFileSync(scriptPath, "utf8");
    return content.includes(WIN_MARKER);
  } catch {
    return false;
  }
}

function encodeUtf16LeBom(text) {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(String(text || ""), "utf16le")]);
}

function buildPreloginCliConfig(settings = {}, opts = {}) {
  const userHome = opts.userHome || os.homedir();
  const existsSyncFn = typeof opts.existsSyncFn === "function" ? opts.existsSyncFn : fs.existsSync;
  const cfToken = String(opts.cfToken || settings.cfAuthToken || "").trim();
  const cfHostname = String(settings.cfAuthHostname || "").trim();

  const frpServer = String(settings.frpServerAddr || "").trim();
  const frpPort = Number(settings.frpServerPort) > 0 ? Number(settings.frpServerPort) : 7000;
  const frpToken = String(settings.frpAuthToken || "").trim();
  const frpDomain = String(settings.frpCustomDomain || "").trim();
  const frpReady = Boolean(frpServer && frpDomain);

  const tsHostname = String(settings.tailscaleHostname || "").trim();
  const tsAuthKey = String(settings.tailscaleAuthKey || "").trim();
  const tsEnabled = Boolean(settings.tailscaleEnabled || tsAuthKey || opts.tsStateReady);

  let tunnel = String(settings.tunnelProvider || "auto").trim().toLowerCase();
  // Never register a local-only empty shell for pre-login unattended startup.
  if (!tunnel || tunnel === "local" || settings.connectionMode === "local" || !VALID_PUBLIC_CLI_PROVIDERS.has(tunnel)) {
    tunnel = "auto";
  }
  if (tunnel === "cloudflare_auth" && (!cfToken || !cfHostname)) {
    tunnel = frpReady ? "frp_custom" : tsEnabled ? "tailscale_funnel" : "auto";
  }
  if (tunnel === "frp_custom" && !frpReady) {
    tunnel = tsEnabled ? "tailscale_funnel" : "auto";
  }
  if (tunnel === "tailscale_funnel" && !tsEnabled) {
    tunnel = frpReady ? "frp_custom" : "auto";
  }

  const perms = settings.permissions && typeof settings.permissions === "object" ? settings.permissions : {};
  let mode = "full";
  if (perms.allowShell === false && perms.allowWrites === true) {
    mode = "write";
  }

  const rawRoots = Array.isArray(settings.allowedRoots) ? settings.allowedRoots : [];
  const validRoots = rawRoots
    .map((r) => String(r || "").trim())
    .filter((r) => r && path.isAbsolute(r) && existsSyncFn(r));
  const root = validRoots.length > 0 ? validRoots.join(path.delimiter) : userHome;

  const preferredPort = Number(settings.preferredLocalPort);
  const port = Number.isInteger(preferredPort) && preferredPort >= 1 && preferredPort <= 65535
    ? preferredPort
    : 8787;

  const secretKey = String(settings.persistedSecretKey || "").trim();
  const cfg = {
    mode,
    root,
    daemon: false,
    port,
    tunnel,
  };
  if (secretKey.length >= 8) cfg.secretKey = secretKey;
  if (cfToken && cfHostname) {
    cfg.cfToken = cfToken;
    cfg.cfHostname = cfHostname;
  }
  if (frpReady) {
    cfg.frpServer = frpServer;
    cfg.frpPort = frpPort;
    if (frpToken) cfg.frpToken = frpToken;
    cfg.frpDomain = frpDomain;
  }
  if (tsEnabled) {
    cfg.tsEnabled = true;
    if (tsHostname) cfg.tsHostname = tsHostname;
    if (tsAuthKey) cfg.tsAuthKey = tsAuthKey;
  }
  return cfg;
}

function resolveCurrentWindowsPrincipal({
  currentUser = "",
  env = process.env,
  userInfoFn = os.userInfo,
} = {}) {
  const explicit = String(currentUser || "").trim();
  if (explicit) return explicit;
  const domain = String(env?.USERDOMAIN || "").trim();
  const user = String(env?.USERNAME || "").trim();
  if (user) {
    return domain ? `${domain}\\${user}` : user;
  }
  try {
    const info = userInfoFn();
    const fallback = String(info?.username || "").trim();
    if (fallback) return fallback;
  } catch {}
  return "";
}

function tightenWindowsFileAcl(
  filePath,
  {
    platform = process.platform,
    execFn = execFileSync,
    env = process.env,
    currentUser = "",
    userInfoFn = os.userInfo,
    warnFn = null,
  } = {}
) {
  if (platform !== "win32") {
    return {
      attempted: false,
      ok: true,
      skipped: true,
      principal: "",
      args: [],
      error: "",
    };
  }
  const principal = resolveCurrentWindowsPrincipal({ currentUser, env, userInfoFn });
  if (!principal) {
    const error = "Unable to resolve current Windows user for icacls ACL tightening";
    if (typeof warnFn === "function") {
      try { warnFn(error); } catch {}
    }
    return {
      attempted: false,
      ok: false,
      skipped: true,
      principal: "",
      args: [],
      error,
    };
  }
  const isSystem = /^(?:nt authority\\)?system$/i.test(principal);
  const args = [
    String(filePath),
    "/inheritance:r",
    "/grant:r",
    "*S-1-5-18:(F)",
  ];
  if (!isSystem) {
    args.push("/grant:r", `${principal}:(F)`);
  }
  const res = runCommandSafe(execFn, "icacls", args);
  if (!res.ok) {
    const error = String(res.error?.stderr || res.error?.message || "icacls failed").trim();
    if (typeof warnFn === "function") {
      try { warnFn(`Failed to tighten NTFS ACL on ${filePath}: ${error}`); } catch {}
    }
    return {
      attempted: true,
      ok: false,
      skipped: false,
      principal,
      args,
      error,
    };
  }
  return {
    attempted: true,
    ok: true,
    skipped: false,
    principal,
    args,
    error: "",
  };
}

function writePreloginCliConfigFile({
  profileHome,
  cliConfig,
  fsMod = fs,
  platform = process.platform,
  execFn = execFileSync,
  env = process.env,
  currentUser = "",
  userInfoFn = os.userInfo,
  onAclResult = null,
  warnFn = null,
}) {
  fsMod.mkdirSync(profileHome, { recursive: true, mode: 0o700 });
  const target = path.join(profileHome, "cli.json");
  const tmp = path.join(profileHome, `cli.${crypto.randomUUID()}.tmp`);
  fsMod.writeFileSync(tmp, JSON.stringify(cliConfig, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  try {
    fsMod.renameSync(tmp, target);
  } finally {
    fsMod.rmSync(tmp, { force: true });
  }
  const acl = tightenWindowsFileAcl(target, {
    platform,
    execFn,
    env,
    currentUser,
    userInfoFn,
    warnFn,
  });
  if (typeof onAclResult === "function") {
    try { onAclResult(acl); } catch {}
  }
  return { path: target, acl };
}

function decodeWindowsBuffer(raw) {
  if (typeof raw === "string") return raw;
  if (!raw) return "";
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buf.length === 0) return "";
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {}
  try {
    return new TextDecoder("gb18030").decode(buf);
  } catch {}
  return buf.toString("utf8");
}

function normalizeCommandError(err, bin, args) {
  if (!err || typeof err !== "object") return err;
  const stdout = decodeWindowsBuffer(err.stdout);
  const stderr = decodeWindowsBuffer(err.stderr);
  const hasRawBytes = Buffer.isBuffer(err.stdout) || Buffer.isBuffer(err.stderr);
  if (!hasRawBytes) return err;
  const msg = stderr.trim() || stdout.trim() || `Command failed: ${bin} ${(args || []).join(" ")}`;
  const normalized = new Error(msg);
  normalized.status = err.status ?? err.code;
  normalized.code = err.code;
  normalized.stdout = stdout;
  normalized.stderr = stderr;
  normalized.signal = err.signal;
  return normalized;
}

function isPreloginSystemSupported(platform = process.platform) {
  return platform === "win32" || platform === "darwin" || platform === "linux";
}

const POSIX_MARKER = "# Managed by localmcp-cli";
const MAC_LAUNCHD_PREFIX = "com.localmcp.prelogin.";
const LINUX_SYSTEMD_PREFIX = "localmcp-prelogin-";

function isAccessDeniedError(err) {
  if (err?.code === "EACCES" || err?.code === "EPERM" || Number(err?.status) === 5) return true;
  const text = `${decodeWindowsBuffer(err?.stderr)}\n${decodeWindowsBuffer(err?.stdout)}\n${err?.message || ""}`;
  return /access is denied|permission denied|not authorized|authorization failed|must be root|requires root|拒绝访问|拒絕存取|アクセスが拒否|acceso denegado|액세스가 거부|accès refusé|zugriff verweigert|acesso negado|elevation|requires administrator|error 5\b|0x80070005/i.test(text);
}

function isElevationCanceledError(err) {
  const text = `${decodeWindowsBuffer(err?.stderr)}\n${decodeWindowsBuffer(err?.stdout)}\n${err?.message || ""}`;
  const status = Number(err?.status);
  return (
    status === 1223 ||
    status === 126 ||
    /\(-128\)|user cancel(?:ed|led)|request dismissed|authentication.*dismissed|canceled by the user|cancelled by the user|操作已被用户取消|操作已由使用者取消|用户已取消|使用者已取消|ユーザーによって取り消されました|ユーザーによってキャンセル|1223/i.test(text)
  );
}

function isNotFoundError(err) {
  if (isAccessDeniedError(err)) return false;
  if (Number(err?.status) === 1060) return true;
  const text = `${decodeWindowsBuffer(err?.stderr)}\n${decodeWindowsBuffer(err?.stdout)}\n${err?.message || ""}`;
  return /cannot find|not found|does not exist|找不到|見つかりません|no se encuentra|찾을 수 없|introuvable|nicht gefunden|não encontrado|1060/i.test(text);
}

function detectWindowsElevation({ execFn = execFileSync, platform = process.platform } = {}) {
  if (platform !== "win32") return null;
  try {
    const out = execFn("whoami", ["/groups"], {
      encoding: "buffer",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      timeout: 5000,
    });
    const text = decodeWindowsBuffer(out);
    if (/S-1-16-12288\b|S-1-16-16384\b/i.test(text)) return true;
    if (/S-1-16-(?:4096|8192|0)\b/i.test(text)) return false;
    return null;
  } catch {
    return null;
  }
}

function runCommandSafe(execFn, bin, args, opts = {}) {
  const useBuffer = process.platform === "win32" && execFn === execFileSync && opts.encoding === undefined;
  try {
    const out = execFn(bin, args, {
      encoding: useBuffer ? "buffer" : "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      timeout: 15000,
      ...opts,
    });
    return { ok: true, stdout: decodeWindowsBuffer(out), error: null };
  } catch (error) {
    const normErr = useBuffer ? normalizeCommandError(error, bin, args) : error;
    return { ok: false, stdout: decodeWindowsBuffer(normErr?.stdout), error: normErr };
  }
}

function runCommandSafeAsync(bin, args, opts = {}) {
  return new Promise((resolve) => {
    const useBuffer = process.platform === "win32" && opts.encoding === undefined;
    execFile(
      bin,
      args,
      {
        encoding: useBuffer ? "buffer" : "utf8",
        windowsHide: true,
        timeout: 15000,
        maxBuffer: 4 * 1024 * 1024,
        ...opts,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ ok: true, stdout: decodeWindowsBuffer(stdout), error: null });
          return;
        }
        const status = typeof error.code === "number" ? error.code : error.status;
        const wrapped = Object.assign(new Error(error.message || "Command failed"), {
          status,
          code: error.code,
          signal: error.signal,
          stdout: decodeWindowsBuffer(stdout),
          stderr: decodeWindowsBuffer(stderr),
        });
        const normErr = useBuffer ? normalizeCommandError(wrapped, bin, args) : wrapped;
        resolve({ ok: false, stdout: decodeWindowsBuffer(normErr?.stdout), error: normErr });
      }
    );
  });
}

function buildElevatedPowerShellScript(commands = []) {
  const lines = ["$ErrorActionPreference = 'Stop'"];
  for (const [bin, args] of commands) {
    const escapedBin = String(bin).replace(/'/g, "''");
    const escapedArgs = args.map((a) => `'${String(a).replace(/'/g, "''")}'`).join(", ");
    lines.push(`& '${escapedBin}' @(${escapedArgs})`);
    lines.push("if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }");
  }
  lines.push("exit 0");
  return lines.join("\r\n");
}

function buildElevatedLauncherCommand(psPath) {
  const escapedPs = String(psPath).replace(/'/g, "''");
  // Wrap -File path in double quotes so Start-Process -ArgumentList preserves spaces on PowerShell 5.1.
  return [
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "try {",
    `  $p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','"${escapedPs}"') -Verb RunAs -Wait -PassThru -WindowStyle Hidden`,
    "  if ($null -eq $p) { exit 1223 }",
    "  exit $p.ExitCode",
    "} catch {",
    "  $ex = $_.Exception",
    "  $nativeCode = if ($ex -and $null -ne $ex.NativeErrorCode) { $ex.NativeErrorCode } elseif ($ex -and $ex.InnerException -and $null -ne $ex.InnerException.NativeErrorCode) { $ex.InnerException.NativeErrorCode } else { 0 }",
    "  [Console]::Error.WriteLine($ex.Message)",
    "  if ($nativeCode -eq 1223 -or $ex.Message -match 'canceled|cancelled|取消|1223') { exit 1223 }",
    "  exit 1",
    "}",
  ].join("; ");
}

function runElevatedCommands(execFn, commands, { tmpDir = os.tmpdir(), fsMod = fs } = {}) {
  const psPath = path.join(tmpDir, `localmcp-elevate-${crypto.randomUUID()}.ps1`);
  const script = buildElevatedPowerShellScript(commands);
  fsMod.mkdirSync(tmpDir, { recursive: true });
  fsMod.writeFileSync(psPath, "\ufeff" + script, "utf8");
  try {
    const launcher = buildElevatedLauncherCommand(psPath);
    return runCommandSafe(
      execFn,
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", launcher],
      { timeout: 120000 }
    );
  } finally {
    try {
      fsMod.rmSync(psPath, { force: true });
    } catch {}
  }
}

async function runElevatedCommandsAsync(commands, { tmpDir = os.tmpdir(), fsMod = fs } = {}) {
  const psPath = path.join(tmpDir, `localmcp-elevate-${crypto.randomUUID()}.ps1`);
  const script = buildElevatedPowerShellScript(commands);
  fsMod.mkdirSync(tmpDir, { recursive: true });
  fsMod.writeFileSync(psPath, "\ufeff" + script, "utf8");
  try {
    const launcher = buildElevatedLauncherCommand(psPath);
    return await runCommandSafeAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", launcher],
      { timeout: 120000 }
    );
  } finally {
    try {
      fsMod.rmSync(psPath, { force: true });
    } catch {}
  }
}

function findServiceWrapperBinary({ binDir = "", profileHome = "", fsMod = fs } = {}) {
  const dirs = [binDir, profileHome ? path.join(profileHome, "bin") : ""].filter(Boolean);
  const candidates = ["winsw.exe", "nssm.exe"];
  for (const dir of dirs) {
    for (const name of candidates) {
      const full = path.join(dir, name);
      if (fsMod.existsSync(full)) return { bin: full, kind: name.replace(/\.exe$/i, "").toLowerCase() };
    }
  }
  return null;
}

function queryWindowsPreloginStatus({
  profile = DESKTOP_PRELOGIN_PROFILE,
  serviceName = "",
  taskName = "",
  launchAtStartup = false,
  execFn = execFileSync,
  platform = process.platform,
} = {}) {
  const resolvedTask = taskName || resolvePreloginTaskName(profile);
  const resolvedSvc = serviceName || resolvedTask;
  const base = {
    supported: platform === "win32",
    profile: sanitizeProfileSlug(profile),
    taskName: resolvedTask,
    serviceName: resolvedSvc,
    backend: "none",
    state: launchAtStartup ? "login-only" : "idle",
    needsElevation: Boolean(platform === "win32" && launchAtStartup),
    lastError: "",
  };
  if (platform !== "win32") {
    return { ...base, needsElevation: false };
  }
  assertSafePreloginName(resolvedTask, "task");
  assertSafePreloginName(resolvedSvc, "service");

  const svcRes = runCommandSafe(execFn, "sc.exe", ["query", resolvedSvc]);
  if (svcRes.ok && /SERVICE_NAME|STATE/i.test(svcRes.stdout || "SERVICE_NAME")) {
    return { ...base, backend: "service", state: "ready", needsElevation: false };
  }
  const taskRes = runCommandSafe(execFn, "schtasks", ["/Query", "/TN", resolvedTask]);
  if (taskRes.ok || isAccessDeniedError(taskRes.error)) {
    return { ...base, backend: "task", state: "ready", needsElevation: false };
  }
  return base;
}

async function loadServiceBuilders(serviceMod) {
  if (serviceMod) return serviceMod;
  return await import("../cli/service.js");
}

async function installWindowsPreloginTunnel({
  profile = DESKTOP_PRELOGIN_PROFILE,
  profileHome = "",
  cliConfig = null,
  nodePath = process.execPath,
  entryPath = "",
  userHome = os.homedir(),
  lang = "zh",
  binDir = "",
  electronAsNode = false,
  elevate = false,
  serviceName = "",
  execFn = execFileSync,
  fsMod = fs,
  platform = process.platform,
  env = process.env,
  currentUser = "",
  userInfoFn = os.userInfo,
  warnFn = null,
  serviceMod = null,
  isElevated = undefined,
} = {}) {
  const taskName = resolvePreloginTaskName(profile);
  const svcName = serviceName || taskName;
  assertSafePreloginName(taskName, "task");
  assertSafePreloginName(svcName, "service");

  const resolvedProfileHome = profileHome || resolvePreloginProfileHome(userHome, profile);
  if (platform !== "win32") {
    return {
      ok: false,
      supported: false,
      profile: sanitizeProfileSlug(profile),
      taskName,
      serviceName: svcName,
      backend: "none",
      state: "login-only",
      needsElevation: false,
      canceled: false,
      error: "Pre-login Windows service is only supported on win32",
    };
  }

  const effectiveCliConfig = cliConfig || buildPreloginCliConfig({}, { userHome });
  const cfgWrite = writePreloginCliConfigFile({
    profileHome: resolvedProfileHome,
    cliConfig: effectiveCliConfig,
    fsMod,
    platform,
    execFn,
    env,
    currentUser,
    userInfoFn,
    warnFn,
  });
  const cliConfigAcl = cfgWrite.acl;

  const builders = await loadServiceBuilders(serviceMod);
  const scriptPath = path.join(resolvedProfileHome, "run-service.cmd");
  const xmlPath = path.join(resolvedProfileHome, "localmcp-service-task.xml");
  const logPath = path.join(resolvedProfileHome, "service.log");
  if (!isManagedWindowsScript(scriptPath, fsMod)) {
    return {
      ok: false,
      supported: true,
      profile: sanitizeProfileSlug(profile),
      taskName,
      serviceName: svcName,
      backend: "none",
      state: "login-only",
      needsElevation: false,
      canceled: false,
      error: `Refusing to overwrite unmanaged script: ${scriptPath}`,
    };
  }

  const resolvedEntry = entryPath || path.resolve(__dirname, "..", "..", "bin", "cli.js");
  const scriptContent = builders.buildWindowsLauncherScript({
    nodePath,
    entryPath: resolvedEntry,
    userHome,
    profileHome: resolvedProfileHome,
    profile: sanitizeProfileSlug(profile),
    lang,
    logPath,
    electronAsNode,
  });
  const xmlContent = builders.buildWindowsTaskXml({
    taskName,
    scriptPath,
    workingDir: resolvedProfileHome,
  });
  fsMod.mkdirSync(resolvedProfileHome, { recursive: true, mode: 0o700 });
  fsMod.writeFileSync(scriptPath, scriptContent, "utf8");
  fsMod.writeFileSync(xmlPath, encodeUtf16LeBom(xmlContent));

  const useAsyncRealExec = execFn === execFileSync;
  const resolvedElevated = typeof isElevated === "boolean"
    ? isElevated
    : useAsyncRealExec
      ? detectWindowsElevation({ execFn, platform })
      : null;
  const execElevated = async (cmds) => {
    if (useAsyncRealExec) {
      return await runElevatedCommandsAsync(cmds, { tmpDir: resolvedProfileHome, fsMod });
    }
    return runElevatedCommands(execFn, cmds, { tmpDir: resolvedProfileHome, fsMod });
  };

  // Step 1: prefer Windows Service when service already exists or a wrapper binary (winsw/nssm) is bundled.
  const existingSvc = runCommandSafe(execFn, "sc.exe", ["query", svcName]);
  const wrapper = findServiceWrapperBinary({ binDir, profileHome: resolvedProfileHome, fsMod });
  if (existingSvc.ok || wrapper) {
    const svcCommands = [];
    if (!existingSvc.ok && wrapper?.kind === "nssm") {
      svcCommands.push([wrapper.bin, ["install", svcName, "cmd.exe", "/d", "/c", scriptPath]]);
      svcCommands.push([wrapper.bin, ["set", svcName, "AppDirectory", resolvedProfileHome]]);
      svcCommands.push([wrapper.bin, ["set", svcName, "Start", "SERVICE_AUTO_START"]]);
    }
    svcCommands.push(["sc.exe", ["failure", svcName, "reset=", String(DEFAULT_SCM_RESET_SEC), "actions=", DEFAULT_SCM_ACTIONS]]);
    svcCommands.push(["sc.exe", ["failureflag", svcName, "1"]]);
    svcCommands.push(["sc.exe", ["start", svcName]]);

    if (existingSvc.ok || (wrapper?.kind === "nssm")) {
      if (elevate && resolvedElevated === false) {
        const elevSvcRes = await execElevated(svcCommands);
        if (elevSvcRes.ok) {
          return {
            ok: true,
            supported: true,
            profile: sanitizeProfileSlug(profile),
            taskName,
            serviceName: svcName,
            backend: "service",
            state: "ready",
            needsElevation: false,
            canceled: false,
            lastError: "",
            cliConfig: effectiveCliConfig,
            cliConfigAcl,
          };
        }
        const canceled = isElevationCanceledError(elevSvcRes.error);
        if (canceled) {
          return {
            ok: false,
            supported: true,
            profile: sanitizeProfileSlug(profile),
            taskName,
            serviceName: svcName,
            backend: "none",
            state: "login-only",
            needsElevation: true,
            canceled: true,
            error: "Elevation canceled",
            cliConfig: effectiveCliConfig,
            cliConfigAcl,
          };
        }
      } else {
        let ok = true;
        let lastRes = null;
        for (const [bin, args] of svcCommands) {
          const res = runCommandSafe(execFn, bin, args);
          if (!res.ok && !(bin === "sc.exe" && args[0] === "start" && /already running|1056/i.test(String(res.error?.message || res.error?.stderr || "")))) {
            ok = false;
            lastRes = res;
            break;
          }
        }
        if (ok) {
          return {
            ok: true,
            supported: true,
            profile: sanitizeProfileSlug(profile),
            taskName,
            serviceName: svcName,
            backend: "service",
            state: "ready",
            needsElevation: false,
            canceled: false,
            lastError: "",
            cliConfig: effectiveCliConfig,
            cliConfigAcl,
          };
        }
        if (elevate && (isAccessDeniedError(lastRes?.error) || resolvedElevated === false)) {
          const elevSvcRes = await execElevated(svcCommands);
          if (elevSvcRes.ok) {
            return {
              ok: true,
              supported: true,
              profile: sanitizeProfileSlug(profile),
              taskName,
              serviceName: svcName,
              backend: "service",
              state: "ready",
              needsElevation: false,
              canceled: false,
              lastError: "",
              cliConfig: effectiveCliConfig,
              cliConfigAcl,
            };
          }
          if (isElevationCanceledError(elevSvcRes.error)) {
            return {
              ok: false,
              supported: true,
              profile: sanitizeProfileSlug(profile),
              taskName,
              serviceName: svcName,
              backend: "none",
              state: "login-only",
              needsElevation: true,
              canceled: true,
              error: "Elevation canceled",
              cliConfig: effectiveCliConfig,
              cliConfigAcl,
            };
          }
        }
      }
    }
  }

  // Step 2: fallback to SYSTEM-level ONSTART (BootTrigger PT5S, S-1-5-18) scheduled task.
  const createArgs = ["/Create", "/TN", taskName, "/XML", xmlPath, "/F"];
  if (elevate && resolvedElevated === false) {
    const elevRes = await execElevated([["schtasks", createArgs]]);
    if (elevRes.ok) {
      return {
        ok: true,
        supported: true,
        profile: sanitizeProfileSlug(profile),
        taskName,
        serviceName: svcName,
        backend: "task",
        state: "ready",
        needsElevation: false,
        canceled: false,
        lastError: "",
        cliConfig: effectiveCliConfig,
        cliConfigAcl,
      };
    }
    const canceled = isElevationCanceledError(elevRes.error);
    return {
      ok: false,
      supported: true,
      profile: sanitizeProfileSlug(profile),
      taskName,
      serviceName: svcName,
      backend: "none",
      state: "login-only",
      needsElevation: true,
      canceled,
      error: canceled ? "Elevation canceled" : String(elevRes.error?.message || "Elevation failed"),
      cliConfig: effectiveCliConfig,
      cliConfigAcl,
    };
  }

  const directRes = runCommandSafe(execFn, "schtasks", createArgs);
  if (directRes.ok) {
    return {
      ok: true,
      supported: true,
      profile: sanitizeProfileSlug(profile),
      taskName,
      serviceName: svcName,
      backend: "task",
      state: "ready",
      needsElevation: false,
      canceled: false,
      lastError: "",
      cliConfig: effectiveCliConfig,
      cliConfigAcl,
    };
  }

  if (elevate && (isAccessDeniedError(directRes.error) || resolvedElevated === false)) {
    const elevRes = await execElevated([["schtasks", createArgs]]);
    if (elevRes.ok) {
      return {
        ok: true,
        supported: true,
        profile: sanitizeProfileSlug(profile),
        taskName,
        serviceName: svcName,
        backend: "task",
        state: "ready",
        needsElevation: false,
        canceled: false,
        lastError: "",
        cliConfig: effectiveCliConfig,
        cliConfigAcl,
      };
    }
    const canceled = isElevationCanceledError(elevRes.error);
    return {
      ok: false,
      supported: true,
      profile: sanitizeProfileSlug(profile),
      taskName,
      serviceName: svcName,
      backend: "none",
      state: "login-only",
      needsElevation: true,
      canceled,
      error: canceled ? "Elevation canceled" : String(elevRes.error?.message || "Elevation failed"),
      cliConfig: effectiveCliConfig,
      cliConfigAcl,
    };
  }

  const needsElevation = isAccessDeniedError(directRes.error) || resolvedElevated === false;
  return {
    ok: false,
    supported: true,
    profile: sanitizeProfileSlug(profile),
    taskName,
    serviceName: svcName,
    backend: "none",
    state: "login-only",
    needsElevation,
    canceled: isElevationCanceledError(directRes.error),
    error: String(directRes.error?.message || "Failed to register pre-login task"),
    cliConfig: effectiveCliConfig,
    cliConfigAcl,
  };
}

function collectUninstallCommands({
  taskName,
  svcName,
  profile,
  execFn,
  isElevated,
}) {
  const elevCmds = [];
  let activeBackend = "none";
  const svcQuery = runCommandSafe(execFn, "sc.exe", ["query", svcName]);
  if (svcQuery.ok) {
    activeBackend = "service";
    if (isElevated === false) {
      elevCmds.push(["sc.exe", ["stop", svcName]]);
      elevCmds.push(["sc.exe", ["delete", svcName]]);
    } else {
      const stopRes = runCommandSafe(execFn, "sc.exe", ["stop", svcName]);
      const delRes = runCommandSafe(execFn, "sc.exe", ["delete", svcName]);
      if ((!stopRes.ok && isAccessDeniedError(stopRes.error)) || (!delRes.ok && isAccessDeniedError(delRes.error))) {
        elevCmds.push(["sc.exe", ["stop", svcName]]);
        elevCmds.push(["sc.exe", ["delete", svcName]]);
      }
    }
  }
  const shouldProbeTaskFirst = isElevated === false;
  if (shouldProbeTaskFirst) {
    const taskQuery = runCommandSafe(execFn, "schtasks", ["/Query", "/TN", taskName]);
    if (taskQuery.ok || isAccessDeniedError(taskQuery.error)) {
      if (activeBackend === "none") activeBackend = "task";
      elevCmds.push(["schtasks", ["/Delete", "/TN", taskName, "/F"]]);
    } else if (!isNotFoundError(taskQuery.error)) {
      return {
        elevCmds,
        activeBackend,
        fatalResult: {
          ok: false,
          supported: true,
          profile: sanitizeProfileSlug(profile),
          taskName,
          serviceName: svcName,
          backend: activeBackend,
          state: activeBackend === "none" ? "idle" : "ready",
          needsElevation: false,
          canceled: false,
          error: String(taskQuery.error?.message || "Failed to query pre-login task"),
        },
      };
    }
  } else {
    const taskDel = runCommandSafe(execFn, "schtasks", ["/Delete", "/TN", taskName, "/F"]);
    if (!taskDel.ok) {
      if (isAccessDeniedError(taskDel.error)) {
        if (activeBackend === "none") activeBackend = "task";
        elevCmds.push(["schtasks", ["/Delete", "/TN", taskName, "/F"]]);
      } else if (!isNotFoundError(taskDel.error)) {
        return {
          elevCmds,
          activeBackend,
          fatalResult: {
            ok: false,
            supported: true,
            profile: sanitizeProfileSlug(profile),
            taskName,
            serviceName: svcName,
            backend: activeBackend,
            state: activeBackend === "none" ? "idle" : "ready",
            needsElevation: false,
            canceled: false,
            error: String(taskDel.error?.message || "Failed to uninstall task"),
          },
        };
      }
    }
  }
  return { elevCmds, activeBackend, fatalResult: null };
}

function finalizeUninstallFiles({ scriptPath, xmlPath, profile, taskName, svcName, platform, fsMod }) {
  try {
    if (fsMod.existsSync(scriptPath)) fsMod.unlinkSync(scriptPath);
  } catch {}
  try {
    if (fsMod.existsSync(xmlPath)) fsMod.unlinkSync(xmlPath);
  } catch {}

  return {
    ok: true,
    supported: platform === "win32",
    profile: sanitizeProfileSlug(profile),
    taskName,
    serviceName: svcName,
    backend: "none",
    state: "idle",
    needsElevation: false,
    canceled: false,
    lastError: "",
  };
}

function uninstallWindowsPreloginTunnel({
  profile = DESKTOP_PRELOGIN_PROFILE,
  profileHome = "",
  userHome = os.homedir(),
  serviceName = "",
  elevate = false,
  execFn = execFileSync,
  fsMod = fs,
  platform = process.platform,
  isElevated = undefined,
} = {}) {
  const taskName = resolvePreloginTaskName(profile);
  const svcName = serviceName || taskName;
  assertSafePreloginName(taskName, "task");
  assertSafePreloginName(svcName, "service");
  const resolvedProfileHome = profileHome || resolvePreloginProfileHome(userHome, profile);
  const scriptPath = path.join(resolvedProfileHome, "run-service.cmd");
  const xmlPath = path.join(resolvedProfileHome, "localmcp-service-task.xml");

  if (!isManagedWindowsScript(scriptPath, fsMod)) {
    return {
      ok: false,
      supported: platform === "win32",
      profile: sanitizeProfileSlug(profile),
      taskName,
      serviceName: svcName,
      backend: "none",
      state: "idle",
      needsElevation: false,
      canceled: false,
      error: `Refusing to remove unmanaged script: ${scriptPath}`,
    };
  }

  if (platform === "win32") {
    const resolvedElevated = typeof isElevated === "boolean"
      ? isElevated
      : execFn === execFileSync
        ? detectWindowsElevation({ execFn, platform })
        : null;
    const plan = collectUninstallCommands({
      taskName,
      svcName,
      profile,
      execFn,
      isElevated: resolvedElevated,
    });
    if (plan.fatalResult) return plan.fatalResult;
    if (plan.elevCmds.length > 0) {
      if (!elevate) {
        return {
          ok: false,
          supported: true,
          profile: sanitizeProfileSlug(profile),
          taskName,
          serviceName: svcName,
          backend: plan.activeBackend,
          state: "ready",
          needsElevation: true,
          canceled: false,
          error: "Administrator privileges required to uninstall pre-login task",
        };
      }
      const elevRes = runElevatedCommands(execFn, plan.elevCmds, { tmpDir: resolvedProfileHome, fsMod });
      if (!elevRes.ok) {
        const canceled = isElevationCanceledError(elevRes.error);
        return {
          ok: false,
          supported: true,
          profile: sanitizeProfileSlug(profile),
          taskName,
          serviceName: svcName,
          backend: plan.activeBackend,
          state: "ready",
          needsElevation: true,
          canceled,
          error: canceled ? "Elevation canceled" : String(elevRes.error?.message || "Elevation failed"),
        };
      }
    }
  }

  return finalizeUninstallFiles({ scriptPath, xmlPath, profile, taskName, svcName, platform, fsMod });
}

async function uninstallWindowsPreloginTunnelAsync({
  profile = DESKTOP_PRELOGIN_PROFILE,
  profileHome = "",
  userHome = os.homedir(),
  serviceName = "",
  elevate = false,
  execFn = execFileSync,
  fsMod = fs,
  platform = process.platform,
  isElevated = undefined,
} = {}) {
  const taskName = resolvePreloginTaskName(profile);
  const svcName = serviceName || taskName;
  assertSafePreloginName(taskName, "task");
  assertSafePreloginName(svcName, "service");
  const resolvedProfileHome = profileHome || resolvePreloginProfileHome(userHome, profile);
  const scriptPath = path.join(resolvedProfileHome, "run-service.cmd");
  const xmlPath = path.join(resolvedProfileHome, "localmcp-service-task.xml");

  if (!isManagedWindowsScript(scriptPath, fsMod)) {
    return {
      ok: false,
      supported: platform === "win32",
      profile: sanitizeProfileSlug(profile),
      taskName,
      serviceName: svcName,
      backend: "none",
      state: "idle",
      needsElevation: false,
      canceled: false,
      error: `Refusing to remove unmanaged script: ${scriptPath}`,
    };
  }

  if (platform === "win32") {
    const useAsyncRealExec = execFn === execFileSync;
    const resolvedElevated = typeof isElevated === "boolean"
      ? isElevated
      : useAsyncRealExec
        ? detectWindowsElevation({ execFn, platform })
        : null;
    const plan = collectUninstallCommands({
      taskName,
      svcName,
      profile,
      execFn,
      isElevated: resolvedElevated,
    });
    if (plan.fatalResult) return plan.fatalResult;
    if (plan.elevCmds.length > 0) {
      if (!elevate) {
        return {
          ok: false,
          supported: true,
          profile: sanitizeProfileSlug(profile),
          taskName,
          serviceName: svcName,
          backend: plan.activeBackend,
          state: "ready",
          needsElevation: true,
          canceled: false,
          error: "Administrator privileges required to uninstall pre-login task",
        };
      }
      const elevRes = useAsyncRealExec
        ? await runElevatedCommandsAsync(plan.elevCmds, { tmpDir: resolvedProfileHome, fsMod })
        : runElevatedCommands(execFn, plan.elevCmds, { tmpDir: resolvedProfileHome, fsMod });
      if (!elevRes.ok) {
        const canceled = isElevationCanceledError(elevRes.error);
        return {
          ok: false,
          supported: true,
          profile: sanitizeProfileSlug(profile),
          taskName,
          serviceName: svcName,
          backend: plan.activeBackend,
          state: "ready",
          needsElevation: true,
          canceled,
          error: canceled ? "Elevation canceled" : String(elevRes.error?.message || "Elevation failed"),
        };
      }
    }
  }

  return finalizeUninstallFiles({ scriptPath, xmlPath, profile, taskName, svcName, platform, fsMod });
}

function resolveMacLaunchDaemonLabel(profile = DESKTOP_PRELOGIN_PROFILE) {
  const slug = sanitizeProfileSlug(profile || DESKTOP_PRELOGIN_PROFILE) || DESKTOP_PRELOGIN_PROFILE;
  const label = `${MAC_LAUNCHD_PREFIX}${slug}`;
  assertSafePreloginName(label, "launchd label");
  return label;
}

function resolveMacLaunchDaemonPlistPath(profile = DESKTOP_PRELOGIN_PROFILE) {
  return path.posix.join("/Library/LaunchDaemons", `${resolveMacLaunchDaemonLabel(profile)}.plist`);
}

function resolveLinuxSystemdUnitName(profile = DESKTOP_PRELOGIN_PROFILE) {
  const slug = sanitizeProfileSlug(profile || DESKTOP_PRELOGIN_PROFILE) || DESKTOP_PRELOGIN_PROFILE;
  const unit = `${LINUX_SYSTEMD_PREFIX}${slug}.service`;
  assertSafePreloginName(unit, "systemd unit");
  return unit;
}

function resolveLinuxSystemdUnitPath(profile = DESKTOP_PRELOGIN_PROFILE) {
  return path.posix.join("/etc/systemd/system", resolveLinuxSystemdUnitName(profile));
}

function escapePosixShellSingle(value) {
  return `'${String(value ?? "").replace(/'/g, "'\\''")}'`;
}

function escapeAppleScriptString(value) {
  return String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function escapeXmlValue(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeSystemdValue(value) {
  return `"${String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$")}"`;
}

function sanitizePosixUserName(rawUser) {
  const cleaned = String(rawUser || "").trim();
  if (!cleaned || cleaned === "root") return "";
  if (!/^[A-Za-z0-9._-]+$/.test(cleaned)) return "";
  return cleaned;
}

function isManagedPosixFile(filePath, { fsMod = fs, marker = POSIX_MARKER, labelPrefix = "" } = {}) {
  if (!fsMod.existsSync(filePath)) return true;
  try {
    const content = fsMod.readFileSync(filePath, "utf8");
    if (content.includes(marker)) return true;
    if (labelPrefix && content.includes(labelPrefix)) return true;
    return false;
  } catch {
    return false;
  }
}

function detectPosixElevation({ platform = process.platform, getuidFn = process.getuid } = {}) {
  if (platform !== "darwin" && platform !== "linux") return null;
  if (typeof getuidFn === "function") {
    try {
      return getuidFn() === 0;
    } catch {
      return null;
    }
  }
  return null;
}

function buildPosixLauncherScript({
  nodePath = process.execPath,
  entryPath = "",
  userHome = os.homedir(),
  profileHome = "",
  profile = DESKTOP_PRELOGIN_PROFILE,
  lang = "en",
  logPath = "",
  electronAsNode = false,
} = {}) {
  const resolvedProfile = sanitizeProfileSlug(profile || DESKTOP_PRELOGIN_PROFILE) || DESKTOP_PRELOGIN_PROFILE;
  const resolvedLog = logPath || path.posix.join(profileHome, "service.log");
  const lines = [
    "#!/bin/sh",
    POSIX_MARKER,
    "set -eu",
    `HOME=${escapePosixShellSingle(userHome)}`,
    `export HOME`,
    `LOCALMCP_RUNTIME_DIR=${escapePosixShellSingle(profileHome)}`,
    `export LOCALMCP_RUNTIME_DIR`,
    `NODE_BIN=${escapePosixShellSingle(nodePath)}`,
    `ENTRY_SCRIPT=${escapePosixShellSingle(entryPath)}`,
    `LOG_FILE=${escapePosixShellSingle(resolvedLog)}`,
    `LOCALMCP_PRELOGIN_HEADLESS=1`,
    `export LOCALMCP_PRELOGIN_HEADLESS`,
    `ALLOW_GUI=0`,
    `ALLOW_SCREENSHOT=0`,
    `ALLOW_OPEN=0`,
    `export ALLOW_GUI ALLOW_SCREENSHOT ALLOW_OPEN`,
  ];
  if (electronAsNode) {
    lines.push("ELECTRON_RUN_AS_NODE=1");
    lines.push("export ELECTRON_RUN_AS_NODE");
  }
  lines.push(
    'cd "$LOCALMCP_RUNTIME_DIR"',
    'if [ -f "$LOG_FILE" ]; then',
    '  LOG_SIZE=$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)',
    '  if [ "$LOG_SIZE" -gt 5242880 ] 2>/dev/null; then',
    '    mv -f "$LOG_FILE" "${LOG_FILE}.1" 2>/dev/null || true',
    "  fi",
    "fi",
    `exec "$NODE_BIN" --optimize-for-size "$ENTRY_SCRIPT" --resume --foreground --profile ${escapePosixShellSingle(resolvedProfile)} --lang ${escapePosixShellSingle(lang || "en")} >> "$LOG_FILE" 2>&1`
  );
  return `${lines.join("\n")}\n`;
}

function buildMacLaunchDaemonPlist({
  label,
  scriptPath,
  workingDir,
  logPath,
  userHome,
  userName = "",
  electronAsNode = false,
} = {}) {
  const safeUser = sanitizePosixUserName(userName);
  const envEntries = [
    ["HOME", userHome],
    ["LOCALMCP_PRELOGIN_HEADLESS", "1"],
    ["ALLOW_GUI", "0"],
    ["ALLOW_SCREENSHOT", "0"],
    ["ALLOW_OPEN", "0"],
  ];
  if (electronAsNode) envEntries.push(["ELECTRON_RUN_AS_NODE", "1"]);
  if (safeUser) {
    envEntries.push(["USER", safeUser]);
    envEntries.push(["LOGNAME", safeUser]);
  }
  const envXml = envEntries
    .map(([k, v]) => `    <key>${escapeXmlValue(k)}</key>\n    <string>${escapeXmlValue(v)}</string>`)
    .join("\n");
  const userXml = safeUser
    ? `  <key>UserName</key>\n  <string>${escapeXmlValue(safeUser)}</string>\n`
    : "";
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<!-- ${POSIX_MARKER} -->`,
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${escapeXmlValue(label)}</string>`,
    userXml.trimEnd(),
    "  <key>ProgramArguments</key>",
    "  <array>",
    "    <string>/bin/sh</string>",
    `    <string>${escapeXmlValue(scriptPath)}</string>`,
    "  </array>",
    "  <key>WorkingDirectory</key>",
    `  <string>${escapeXmlValue(workingDir)}</string>`,
    "  <key>StandardOutPath</key>",
    `  <string>${escapeXmlValue(logPath)}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${escapeXmlValue(logPath)}</string>`,
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <true/>",
    "  <key>ThrottleInterval</key>",
    "  <integer>5</integer>",
    "  <key>ProcessType</key>",
    "  <string>Background</string>",
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    envXml,
    "  </dict>",
    "</dict>",
    "</plist>",
    "",
  ]
    .filter((line) => line !== "")
    .join("\n") + "\n";
}

function buildLinuxSystemdUnit({
  profile = DESKTOP_PRELOGIN_PROFILE,
  scriptPath,
  workingDir,
  userHome,
  userName = "",
  electronAsNode = false,
} = {}) {
  const safeUser = sanitizePosixUserName(userName);
  const envLines = [
    `Environment=${escapeSystemdValue(`HOME=${userHome}`)}`,
    'Environment="LOCALMCP_PRELOGIN_HEADLESS=1"',
    'Environment="ALLOW_GUI=0"',
    'Environment="ALLOW_SCREENSHOT=0"',
    'Environment="ALLOW_OPEN=0"',
  ];
  if (electronAsNode) envLines.push('Environment="ELECTRON_RUN_AS_NODE=1"');
  const lines = [
    POSIX_MARKER,
    "[Unit]",
    `Description=LocalMCP Pre-Login Headless Tunnel (${sanitizeProfileSlug(profile || DESKTOP_PRELOGIN_PROFILE)})`,
    "After=network-online.target",
    "Wants=network-online.target",
    "",
    "[Service]",
    "Type=simple",
  ];
  if (safeUser) lines.push(`User=${safeUser}`);
  lines.push(
    ...envLines,
    `WorkingDirectory=${workingDir}`,
    `ExecStart=/bin/sh ${escapeSystemdValue(scriptPath)}`,
    "Restart=always",
    "RestartSec=5",
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    ""
  );
  return lines.join("\n");
}

function buildMacOsascriptElevationCommand(shPath) {
  const shellCmd = `/bin/sh ${escapePosixShellSingle(shPath)}`;
  return `do shell script "${escapeAppleScriptString(shellCmd)}" with administrator privileges`;
}

function buildPosixElevationInvocation(platform, shPath) {
  if (platform === "darwin") {
    return ["osascript", ["-e", buildMacOsascriptElevationCommand(shPath)]];
  }
  return ["pkexec", ["/bin/sh", shPath]];
}

async function runPosixScriptWithOptionalElevation({
  scriptContent,
  platform,
  tmpDir,
  elevate = false,
  isElevated = false,
  execFn = execFileSync,
  fsMod = fs,
}) {
  const shPath = path.join(tmpDir, `localmcp-elevate-${crypto.randomUUID()}.sh`);
  fsMod.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
  fsMod.writeFileSync(shPath, scriptContent, { encoding: "utf8", mode: 0o700 });
  try {
    const [bin, args] = isElevated
      ? ["/bin/sh", [shPath]]
      : buildPosixElevationInvocation(platform, shPath);
    if (!isElevated && !elevate) {
      return {
        ok: false,
        stdout: "",
        error: Object.assign(new Error("Administrator privileges required"), { code: "EACCES", status: 5 }),
      };
    }
    if (execFn === execFileSync) {
      return await runCommandSafeAsync(bin, args, { timeout: 120000 });
    }
    return runCommandSafe(execFn, bin, args, { timeout: 120000 });
  } finally {
    try {
      fsMod.rmSync(shPath, { force: true });
    } catch {}
  }
}

function queryMacPreloginStatus({
  profile = DESKTOP_PRELOGIN_PROFILE,
  launchAtStartup = false,
  plistPath = "",
  fsMod = fs,
  execFn = execFileSync,
} = {}) {
  const label = resolveMacLaunchDaemonLabel(profile);
  const resolvedPlist = plistPath || resolveMacLaunchDaemonPlistPath(profile);
  const base = {
    supported: true,
    profile: sanitizeProfileSlug(profile),
    taskName: label,
    serviceName: label,
    backend: "none",
    state: launchAtStartup ? "login-only" : "idle",
    needsElevation: Boolean(launchAtStartup),
    lastError: "",
  };
  if (fsMod.existsSync(resolvedPlist) && isManagedPosixFile(resolvedPlist, { fsMod, labelPrefix: label })) {
    return { ...base, backend: "launchd", state: "ready", needsElevation: false };
  }
  const probe = runCommandSafe(execFn, "launchctl", ["print", `system/${label}`]);
  if (probe.ok) {
    return { ...base, backend: "launchd", state: "ready", needsElevation: false };
  }
  return base;
}

function queryLinuxPreloginStatus({
  profile = DESKTOP_PRELOGIN_PROFILE,
  launchAtStartup = false,
  unitPath = "",
  fsMod = fs,
  execFn = execFileSync,
} = {}) {
  const unitName = resolveLinuxSystemdUnitName(profile);
  const resolvedUnit = unitPath || resolveLinuxSystemdUnitPath(profile);
  const base = {
    supported: true,
    profile: sanitizeProfileSlug(profile),
    taskName: unitName,
    serviceName: unitName,
    backend: "none",
    state: launchAtStartup ? "login-only" : "idle",
    needsElevation: Boolean(launchAtStartup),
    lastError: "",
  };
  if (fsMod.existsSync(resolvedUnit) && isManagedPosixFile(resolvedUnit, { fsMod })) {
    return { ...base, backend: "systemd", state: "ready", needsElevation: false };
  }
  const enabled = runCommandSafe(execFn, "systemctl", ["is-enabled", unitName]);
  if (enabled.ok && /enabled/i.test(enabled.stdout || "")) {
    return { ...base, backend: "systemd", state: "ready", needsElevation: false };
  }
  return base;
}

async function installMacPreloginTunnel({
  profile = DESKTOP_PRELOGIN_PROFILE,
  profileHome = "",
  cliConfig = null,
  nodePath = process.execPath,
  entryPath = "",
  userHome = os.homedir(),
  userName = "",
  lang = "en",
  electronAsNode = false,
  elevate = false,
  plistPath = "",
  execFn = execFileSync,
  fsMod = fs,
  env = process.env,
  userInfoFn = os.userInfo,
  warnFn = null,
  isElevated = undefined,
  getuidFn = process.getuid,
} = {}) {
  const label = resolveMacLaunchDaemonLabel(profile);
  const resolvedPlist = plistPath || resolveMacLaunchDaemonPlistPath(profile);
  const resolvedProfileHome = profileHome || resolvePreloginProfileHome(userHome, profile);
  const scriptPath = path.join(resolvedProfileHome, "run-service.sh");
  const stagedPlistPath = path.join(resolvedProfileHome, `${label}.plist`);
  const logPath = path.join(resolvedProfileHome, "service.log");
  const effectiveCliConfig = cliConfig && typeof cliConfig === "object"
    ? cliConfig
    : { mode: "full", root: userHome, daemon: false, port: 8787, tunnel: "auto" };

  if (!isManagedPosixFile(scriptPath, { fsMod })) {
    return {
      ok: false, supported: true, profile: sanitizeProfileSlug(profile), taskName: label, serviceName: label,
      backend: "none", state: "login-only", needsElevation: false, canceled: false,
      error: `Refusing to overwrite unmanaged script: ${scriptPath}`, cliConfig: effectiveCliConfig,
    };
  }
  if (!isManagedPosixFile(resolvedPlist, { fsMod, labelPrefix: label })) {
    return {
      ok: false, supported: true, profile: sanitizeProfileSlug(profile), taskName: label, serviceName: label,
      backend: "none", state: "login-only", needsElevation: false, canceled: false,
      error: `Refusing to overwrite unmanaged LaunchDaemon plist: ${resolvedPlist}`, cliConfig: effectiveCliConfig,
    };
  }

  let resolvedUser = userName;
  if (!resolvedUser) {
    try { resolvedUser = userInfoFn()?.username || ""; } catch {}
  }
  const { acl: cliConfigAcl } = writePreloginCliConfigFile({
    profileHome: resolvedProfileHome,
    cliConfig: effectiveCliConfig,
    fsMod, platform: "darwin", execFn, env, userInfoFn, warnFn,
  });
  const scriptContent = buildPosixLauncherScript({
    nodePath, entryPath, userHome, profileHome: resolvedProfileHome, profile, lang, logPath, electronAsNode,
  });
  const plistContent = buildMacLaunchDaemonPlist({
    label, scriptPath, workingDir: resolvedProfileHome, logPath, userHome, userName: resolvedUser, electronAsNode,
  });
  fsMod.mkdirSync(resolvedProfileHome, { recursive: true, mode: 0o700 });
  fsMod.writeFileSync(scriptPath, scriptContent, { encoding: "utf8", mode: 0o700 });
  fsMod.writeFileSync(stagedPlistPath, plistContent, { encoding: "utf8", mode: 0o644 });

  const resolvedElevated = typeof isElevated === "boolean"
    ? isElevated
    : detectPosixElevation({ platform: "darwin", getuidFn });
  const installSh = [
    "#!/bin/sh",
    "set -eu",
    `cp -f ${escapePosixShellSingle(stagedPlistPath)} ${escapePosixShellSingle(resolvedPlist)}`,
    `chown root:wheel ${escapePosixShellSingle(resolvedPlist)}`,
    `chmod 644 ${escapePosixShellSingle(resolvedPlist)}`,
    `launchctl bootout ${escapePosixShellSingle(`system/${label}`)} >/dev/null 2>&1 || true`,
    `launchctl bootstrap system ${escapePosixShellSingle(resolvedPlist)}`,
    `launchctl enable ${escapePosixShellSingle(`system/${label}`)} >/dev/null 2>&1 || true`,
    "",
  ].join("\n");

  const res = await runPosixScriptWithOptionalElevation({
    scriptContent: installSh,
    platform: "darwin",
    tmpDir: resolvedProfileHome,
    elevate,
    isElevated: resolvedElevated === true,
    execFn,
    fsMod,
  });
  if (res.ok) {
    return {
      ok: true, supported: true, profile: sanitizeProfileSlug(profile), taskName: label, serviceName: label,
      backend: "launchd", state: "ready", needsElevation: false, canceled: false, lastError: "",
      cliConfig: effectiveCliConfig, cliConfigAcl,
    };
  }
  const canceled = isElevationCanceledError(res.error);
  return {
    ok: false, supported: true, profile: sanitizeProfileSlug(profile), taskName: label, serviceName: label,
    backend: "none", state: "login-only", needsElevation: true, canceled,
    error: canceled ? "Elevation canceled" : String(res.error?.message || "Elevation failed"),
    cliConfig: effectiveCliConfig, cliConfigAcl,
  };
}

async function uninstallMacPreloginTunnelAsync({
  profile = DESKTOP_PRELOGIN_PROFILE,
  profileHome = "",
  userHome = os.homedir(),
  elevate = false,
  plistPath = "",
  execFn = execFileSync,
  fsMod = fs,
  isElevated = undefined,
  getuidFn = process.getuid,
} = {}) {
  const label = resolveMacLaunchDaemonLabel(profile);
  const resolvedPlist = plistPath || resolveMacLaunchDaemonPlistPath(profile);
  const resolvedProfileHome = profileHome || resolvePreloginProfileHome(userHome, profile);
  const scriptPath = path.join(resolvedProfileHome, "run-service.sh");
  const stagedPlistPath = path.join(resolvedProfileHome, `${label}.plist`);

  if (!isManagedPosixFile(scriptPath, { fsMod }) || !isManagedPosixFile(resolvedPlist, { fsMod, labelPrefix: label })) {
    return {
      ok: false, supported: true, profile: sanitizeProfileSlug(profile), taskName: label, serviceName: label,
      backend: "launchd", state: "ready", needsElevation: false, canceled: false,
      error: "Refusing to remove unmanaged LaunchDaemon files",
    };
  }

  if (fsMod.existsSync(resolvedPlist)) {
    const resolvedElevated = typeof isElevated === "boolean"
      ? isElevated
      : detectPosixElevation({ platform: "darwin", getuidFn });
    const uninstallSh = [
      "#!/bin/sh",
      "set -eu",
      `launchctl bootout ${escapePosixShellSingle(`system/${label}`)} >/dev/null 2>&1 || true`,
      `rm -f ${escapePosixShellSingle(resolvedPlist)}`,
      "",
    ].join("\n");
    const res = await runPosixScriptWithOptionalElevation({
      scriptContent: uninstallSh,
      platform: "darwin",
      tmpDir: resolvedProfileHome,
      elevate,
      isElevated: resolvedElevated === true,
      execFn,
      fsMod,
    });
    if (!res.ok) {
      const canceled = isElevationCanceledError(res.error);
      return {
        ok: false, supported: true, profile: sanitizeProfileSlug(profile), taskName: label, serviceName: label,
        backend: "launchd", state: "ready", needsElevation: true, canceled,
        error: canceled ? "Elevation canceled" : String(res.error?.message || "Elevation failed"),
      };
    }
  }
  try { if (fsMod.existsSync(scriptPath)) fsMod.unlinkSync(scriptPath); } catch {}
  try { if (fsMod.existsSync(stagedPlistPath)) fsMod.unlinkSync(stagedPlistPath); } catch {}
  return {
    ok: true, supported: true, profile: sanitizeProfileSlug(profile), taskName: label, serviceName: label,
    backend: "none", state: "idle", needsElevation: false, canceled: false, lastError: "",
  };
}

async function installLinuxPreloginTunnel({
  profile = DESKTOP_PRELOGIN_PROFILE,
  profileHome = "",
  cliConfig = null,
  nodePath = process.execPath,
  entryPath = "",
  userHome = os.homedir(),
  userName = "",
  lang = "en",
  electronAsNode = false,
  elevate = false,
  unitPath = "",
  execFn = execFileSync,
  fsMod = fs,
  env = process.env,
  userInfoFn = os.userInfo,
  warnFn = null,
  isElevated = undefined,
  getuidFn = process.getuid,
} = {}) {
  const unitName = resolveLinuxSystemdUnitName(profile);
  const resolvedUnit = unitPath || resolveLinuxSystemdUnitPath(profile);
  const resolvedProfileHome = profileHome || resolvePreloginProfileHome(userHome, profile);
  const scriptPath = path.join(resolvedProfileHome, "run-service.sh");
  const stagedUnitPath = path.join(resolvedProfileHome, unitName);
  const logPath = path.join(resolvedProfileHome, "service.log");
  const effectiveNodePath = env?.APPIMAGE ? String(env.APPIMAGE) : nodePath;
  const effectiveCliConfig = cliConfig && typeof cliConfig === "object"
    ? cliConfig
    : { mode: "full", root: userHome, daemon: false, port: 8787, tunnel: "auto" };

  if (!isManagedPosixFile(scriptPath, { fsMod }) || !isManagedPosixFile(resolvedUnit, { fsMod })) {
    return {
      ok: false, supported: true, profile: sanitizeProfileSlug(profile), taskName: unitName, serviceName: unitName,
      backend: "none", state: "login-only", needsElevation: false, canceled: false,
      error: "Refusing to overwrite unmanaged systemd service files", cliConfig: effectiveCliConfig,
    };
  }

  let resolvedUser = userName;
  if (!resolvedUser) {
    try { resolvedUser = userInfoFn()?.username || ""; } catch {}
  }
  const { acl: cliConfigAcl } = writePreloginCliConfigFile({
    profileHome: resolvedProfileHome,
    cliConfig: effectiveCliConfig,
    fsMod, platform: "linux", execFn, env, userInfoFn, warnFn,
  });
  const scriptContent = buildPosixLauncherScript({
    nodePath: effectiveNodePath, entryPath, userHome, profileHome: resolvedProfileHome, profile, lang, logPath, electronAsNode,
  });
  const unitContent = buildLinuxSystemdUnit({
    profile, scriptPath, workingDir: resolvedProfileHome, userHome, userName: resolvedUser, electronAsNode,
  });
  fsMod.mkdirSync(resolvedProfileHome, { recursive: true, mode: 0o700 });
  fsMod.writeFileSync(scriptPath, scriptContent, { encoding: "utf8", mode: 0o700 });
  fsMod.writeFileSync(stagedUnitPath, unitContent, { encoding: "utf8", mode: 0o644 });

  const resolvedElevated = typeof isElevated === "boolean"
    ? isElevated
    : detectPosixElevation({ platform: "linux", getuidFn });
  const installSh = [
    "#!/bin/sh",
    "set -eu",
    `cp -f ${escapePosixShellSingle(stagedUnitPath)} ${escapePosixShellSingle(resolvedUnit)}`,
    `chmod 644 ${escapePosixShellSingle(resolvedUnit)}`,
    "systemctl daemon-reload",
    `systemctl enable --now ${escapePosixShellSingle(unitName)}`,
    "",
  ].join("\n");

  const res = await runPosixScriptWithOptionalElevation({
    scriptContent: installSh,
    platform: "linux",
    tmpDir: resolvedProfileHome,
    elevate,
    isElevated: resolvedElevated === true,
    execFn,
    fsMod,
  });
  if (res.ok) {
    return {
      ok: true, supported: true, profile: sanitizeProfileSlug(profile), taskName: unitName, serviceName: unitName,
      backend: "systemd", state: "ready", needsElevation: false, canceled: false, lastError: "",
      cliConfig: effectiveCliConfig, cliConfigAcl,
    };
  }
  const canceled = isElevationCanceledError(res.error);
  return {
    ok: false, supported: true, profile: sanitizeProfileSlug(profile), taskName: unitName, serviceName: unitName,
    backend: "none", state: "login-only", needsElevation: true, canceled,
    error: canceled ? "Elevation canceled" : String(res.error?.message || "Elevation failed"),
    cliConfig: effectiveCliConfig, cliConfigAcl,
  };
}

async function uninstallLinuxPreloginTunnelAsync({
  profile = DESKTOP_PRELOGIN_PROFILE,
  profileHome = "",
  userHome = os.homedir(),
  elevate = false,
  unitPath = "",
  execFn = execFileSync,
  fsMod = fs,
  isElevated = undefined,
  getuidFn = process.getuid,
} = {}) {
  const unitName = resolveLinuxSystemdUnitName(profile);
  const resolvedUnit = unitPath || resolveLinuxSystemdUnitPath(profile);
  const resolvedProfileHome = profileHome || resolvePreloginProfileHome(userHome, profile);
  const scriptPath = path.join(resolvedProfileHome, "run-service.sh");
  const stagedUnitPath = path.join(resolvedProfileHome, unitName);

  if (!isManagedPosixFile(scriptPath, { fsMod }) || !isManagedPosixFile(resolvedUnit, { fsMod })) {
    return {
      ok: false, supported: true, profile: sanitizeProfileSlug(profile), taskName: unitName, serviceName: unitName,
      backend: "systemd", state: "ready", needsElevation: false, canceled: false,
      error: "Refusing to remove unmanaged systemd service files",
    };
  }

  if (fsMod.existsSync(resolvedUnit)) {
    const resolvedElevated = typeof isElevated === "boolean"
      ? isElevated
      : detectPosixElevation({ platform: "linux", getuidFn });
    const uninstallSh = [
      "#!/bin/sh",
      "set -eu",
      `systemctl disable --now ${escapePosixShellSingle(unitName)} >/dev/null 2>&1 || true`,
      `rm -f ${escapePosixShellSingle(resolvedUnit)}`,
      "systemctl daemon-reload",
      "",
    ].join("\n");
    const res = await runPosixScriptWithOptionalElevation({
      scriptContent: uninstallSh,
      platform: "linux",
      tmpDir: resolvedProfileHome,
      elevate,
      isElevated: resolvedElevated === true,
      execFn,
      fsMod,
    });
    if (!res.ok) {
      const canceled = isElevationCanceledError(res.error);
      return {
        ok: false, supported: true, profile: sanitizeProfileSlug(profile), taskName: unitName, serviceName: unitName,
        backend: "systemd", state: "ready", needsElevation: true, canceled,
        error: canceled ? "Elevation canceled" : String(res.error?.message || "Elevation failed"),
      };
    }
  }
  try { if (fsMod.existsSync(scriptPath)) fsMod.unlinkSync(scriptPath); } catch {}
  try { if (fsMod.existsSync(stagedUnitPath)) fsMod.unlinkSync(stagedUnitPath); } catch {}
  return {
    ok: true, supported: true, profile: sanitizeProfileSlug(profile), taskName: unitName, serviceName: unitName,
    backend: "none", state: "idle", needsElevation: false, canceled: false, lastError: "",
  };
}

function queryPreloginStatus(opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform === "win32") return queryWindowsPreloginStatus(opts);
  if (platform === "darwin") return queryMacPreloginStatus(opts);
  if (platform === "linux") return queryLinuxPreloginStatus(opts);
  return {
    supported: false,
    profile: sanitizeProfileSlug(opts.profile || DESKTOP_PRELOGIN_PROFILE),
    taskName: "",
    serviceName: "",
    backend: "none",
    state: "idle",
    needsElevation: false,
    lastError: "",
  };
}

async function installPreloginTunnel(opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform === "win32") return await installWindowsPreloginTunnel(opts);
  if (platform === "darwin") return await installMacPreloginTunnel(opts);
  if (platform === "linux") return await installLinuxPreloginTunnel(opts);
  return {
    ok: false,
    supported: false,
    profile: sanitizeProfileSlug(opts.profile || DESKTOP_PRELOGIN_PROFILE),
    taskName: "",
    serviceName: "",
    backend: "none",
    state: "idle",
    needsElevation: false,
    canceled: false,
    error: `Unsupported pre-login platform: ${platform}`,
  };
}

async function uninstallPreloginTunnelAsync(opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform === "win32") return await uninstallWindowsPreloginTunnelAsync(opts);
  if (platform === "darwin") return await uninstallMacPreloginTunnelAsync(opts);
  if (platform === "linux") return await uninstallLinuxPreloginTunnelAsync(opts);
  return {
    ok: true,
    supported: false,
    profile: sanitizeProfileSlug(opts.profile || DESKTOP_PRELOGIN_PROFILE),
    taskName: "",
    serviceName: "",
    backend: "none",
    state: "idle",
    needsElevation: false,
    canceled: false,
    lastError: "",
  };
}

async function defaultProbeAdminState(port, secret) {
  if (!port || !secret) return { ok: false };
  try {
    const res = await fetch(`http://127.0.0.1:${port}/__local_admin/state`, {
      headers: { "x-secret-key": secret },
      redirect: "error",
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return { ok: false };
    const data = await res.json().catch(() => null);
    return { ok: Boolean(data), data };
  } catch {
    return { ok: false };
  }
}

async function findAttachableHeadlessCandidate({
  coordDir = "",
  selfPid = process.pid,
  selfDataDir = "",
  preferredDataDirs = [],
  fallbackSecret = "",
  fsMod = fs,
  listLiveFn = listLiveInstances,
  probeHealthFn = probeLocalMcpHealth,
  probeAdminStateFn = defaultProbeAdminState,
} = {}) {
  if (!coordDir) return null;
  let live = [];
  try {
    live = listLiveFn({ coordDir, excludePid: selfPid, excludeDataDir: selfDataDir }) || [];
  } catch {
    return null;
  }

  const normDir = (d) => (d ? path.resolve(String(d)).toLowerCase() : "");
  const safePreferredDirs = preferredDataDirs.filter((d) => !isReservedHotStandbyDataDir(d));
  const prefOrder = new Map(safePreferredDirs.map((d, idx) => [normDir(d), idx]));

  const candidates = live
    .filter((item) => {
      if (!item || item.mode !== "cli") return false;
      if (isReservedHeadlessCandidate(item)) return false;
      const port = Number(item.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
      const hasPublic = Boolean(String(item.publicOrigin || "").trim());
      const hasRemoteProvider = Boolean(item.provider && item.provider !== "local");
      return hasPublic || hasRemoteProvider;
    })
    .sort((a, b) => {
      const aNorm = normDir(a.dataDir);
      const bNorm = normDir(b.dataDir);
      const aPref = prefOrder.has(aNorm) ? prefOrder.get(aNorm) : 999;
      const bPref = prefOrder.has(bNorm) ? prefOrder.get(bNorm) : 999;
      if (aPref !== bPref) return aPref - bPref;
      const aPrelogin = /desktop-prelogin|prelogin/i.test(String(a.instanceId || "")) ? 0 : 1;
      const bPrelogin = /desktop-prelogin|prelogin/i.test(String(b.instanceId || "")) ? 0 : 1;
      return aPrelogin - bPrelogin;
    });

  for (const cand of candidates) {
    const port = Number(cand.port);
    const health = await probeHealthFn(port, { timeoutMs: 800 }).catch(() => ({ isLocalMcp: false }));
    if (!health?.isLocalMcp) continue;

    let secret = "";
    let pidUrl = "";
    let provider = String(cand.provider || "auto");
    let pidRecordReserved = false;
    if (cand.dataDir) {
      try {
        const pidFile = path.join(cand.dataDir, "cli.pid.json");
        if (fsMod.existsSync(pidFile)) {
          const rec = JSON.parse(fsMod.readFileSync(pidFile, "utf8"));
          if (
            rec &&
            isReservedHeadlessCandidate({
              port: rec.port,
              dataDir: rec.dataDir || cand.dataDir,
              instanceId: rec.instanceId || cand.instanceId,
              profile: rec.profile || cand.profile,
            })
          ) {
            pidRecordReserved = true;
          } else if (Number(rec?.port) === port && rec?.key) {
            secret = String(rec.key);
            pidUrl = String(rec.url || "");
            if (rec.provider) provider = String(rec.provider);
          }
        }
      } catch {}
    }
    if (pidRecordReserved) continue;
    if (!secret && fallbackSecret) {
      secret = String(fallbackSecret);
    }
    if (!secret) continue;

    const admin = await probeAdminStateFn(port, secret);
    if (!admin?.ok) continue;

    let publicOrigin = String(cand.publicOrigin || "").trim();
    if (!publicOrigin && pidUrl) {
      try {
        publicOrigin = new URL(pidUrl).origin;
      } catch {}
    }
    if (!publicOrigin) {
      publicOrigin = `http://127.0.0.1:${port}`;
    }

    return {
      pid: Number(cand.pid) || 0,
      port,
      secret,
      dataDir: String(cand.dataDir || ""),
      instanceId: String(cand.instanceId || "cli"),
      profile: String(cand.profile || ""),
      provider: provider || "auto",
      publicOrigin,
      deviceId: String(admin?.data?.deviceId || health.deviceId || cand.deviceId || ""),
    };
  }
  return null;
}

module.exports = {
  DESKTOP_PRELOGIN_PROFILE,
  DESKTOP_PRELOGIN_TASK_NAME,
  LINUX_SYSTEMD_PREFIX,
  MAC_LAUNCHD_PREFIX,
  POSIX_MARKER,
  RESERVED_HOT_STANDBY_PORTS,
  RESERVED_PRELOGIN_NAMES,
  assertSafePreloginName,
  buildElevatedLauncherCommand,
  buildElevatedPowerShellScript,
  buildLinuxSystemdUnit,
  buildMacLaunchDaemonPlist,
  buildMacOsascriptElevationCommand,
  buildPosixElevationInvocation,
  buildPosixLauncherScript,
  buildPreloginCliConfig,
  decodeWindowsBuffer,
  detectPosixElevation,
  detectWindowsElevation,
  findAttachableHeadlessCandidate,
  installLinuxPreloginTunnel,
  installMacPreloginTunnel,
  installPreloginTunnel,
  installWindowsPreloginTunnel,
  isAccessDeniedError,
  isElevationCanceledError,
  isNotFoundError,
  isPreloginSystemSupported,
  isReservedHeadlessCandidate,
  isReservedHotStandbyDataDir,
  isReservedHotStandbyIdentity,
  queryLinuxPreloginStatus,
  queryMacPreloginStatus,
  queryPreloginStatus,
  queryWindowsPreloginStatus,
  resolveCurrentWindowsPrincipal,
  resolveLinuxSystemdUnitName,
  resolveLinuxSystemdUnitPath,
  resolveMacLaunchDaemonLabel,
  resolveMacLaunchDaemonPlistPath,
  resolvePreloginProfileHome,
  resolvePreloginTaskName,
  tightenWindowsFileAcl,
  uninstallLinuxPreloginTunnelAsync,
  uninstallMacPreloginTunnelAsync,
  uninstallPreloginTunnelAsync,
  uninstallWindowsPreloginTunnel,
  uninstallWindowsPreloginTunnelAsync,
  writePreloginCliConfigFile,
};
