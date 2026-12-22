import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { entry, home, resolveCliHome } from "./runtime.js";

const require = createRequire(import.meta.url);
const { sanitizeProfileSlug } = require("../core/instance-coordination.cjs");
const {
  buildMacLaunchDaemonPlist,
  buildPosixLauncherScript,
  resolveMacLaunchDaemonLabel,
  resolveMacLaunchDaemonPlistPath,
} = require("../core/prelogin-helper.cjs");

const LINUX_MARKER = "# Managed by localmcp-cli\n";
const WIN_MARKER = "@rem Managed by localmcp-cli";
const RESERVED_WINDOWS_PROFILE_SLUGS = new Set([
  "stable",
  "cli-latest",
  "4060-stable",
  "localmcp-stable-watchdog",
  "localmcp-cli-latest-watchdog",
  "localmcp-4060-stable",
]);
const RESERVED_WINDOWS_TASK_NAMES = new Set([
  "localmcp-stable-watchdog",
  "localmcp-cli-latest-watchdog",
  "localmcp-4060-stable",
  "localmcp-cli-stable",
  "localmcp-cli-cli-latest",
  "localmcp-cli-4060-stable",
]);
const SYSTEM_SID = "S-1-5-18";

export const DEFAULT_RECOVERY_POLICY = Object.freeze({
  bootDelaySec: 5,
  backoffMs: Object.freeze([2000, 4000, 8000, 15000]),
  healthyResetMs: 30000,
  maxLogBytes: 5 * 1024 * 1024,
  taskRestartInterval: "PT1M",
  taskRestartCount: 999,
  scmResetSec: 86400,
  scmActions: "restart/5000/restart/5000/restart/10000",
});

export function isWindowsPreloginTaskSupported(platform = process.platform) {
  return platform === "win32";
}

export function computeRecoveryBackoffMs(consecutiveFailures = 1, policy = DEFAULT_RECOVERY_POLICY) {
  const steps = Array.isArray(policy?.backoffMs) && policy.backoffMs.length
    ? policy.backoffMs
    : DEFAULT_RECOVERY_POLICY.backoffMs;
  const idx = Math.max(0, Math.min(steps.length - 1, Math.floor(Number(consecutiveFailures) || 1) - 1));
  return steps[idx];
}

export function buildWindowsScmFailureCommands(serviceName, policy = DEFAULT_RECOVERY_POLICY) {
  const cleanName = String(serviceName || "").trim();
  if (!cleanName || /[\r\n"']/.test(cleanName)) {
    throw Error(`Invalid Windows service name: ${serviceName}`);
  }
  if (RESERVED_WINDOWS_TASK_NAMES.has(cleanName.toLowerCase()) || RESERVED_WINDOWS_PROFILE_SLUGS.has(cleanName.toLowerCase())) {
    throw Error(`Refusing to manage reserved Windows service: ${cleanName}`);
  }
  return [
    ["sc.exe", "failure", cleanName, "reset=", String(policy.scmResetSec), "actions=", String(policy.scmActions)],
    ["sc.exe", "failureflag", cleanName, "1"],
  ];
}

export function resolveWindowsTaskName(profile = "") {
  const slug = sanitizeProfileSlug(profile);
  if (slug && RESERVED_WINDOWS_PROFILE_SLUGS.has(slug.toLowerCase())) {
    throw Error(`Refusing to manage reserved Windows task: ${slug}`);
  }
  const name = slug ? `LocalMCP-CLI-${slug}` : "LocalMCP-CLI";
  if (RESERVED_WINDOWS_TASK_NAMES.has(name.toLowerCase())) {
    throw Error(`Refusing to manage reserved Windows task: ${name}`);
  }
  return name;
}

export function resolveWindowsServicePaths(profileHome, profile = "") {
  const taskName = resolveWindowsTaskName(profile);
  return {
    taskName,
    scriptPath: path.join(profileHome, "run-service.cmd"),
    xmlPath: path.join(profileHome, "localmcp-service-task.xml"),
    logPath: path.join(profileHome, "service.log"),
  };
}

function escapeCmdValue(value) {
  return String(value || "").replaceAll("%", "%%").replaceAll('"', "");
}

function escapeXml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function buildWindowsLauncherScript({
  nodePath = process.execPath,
  entryPath = entry,
  userHome = os.homedir(),
  profileHome = home,
  profile = "",
  lang = "en",
  logPath = path.join(profileHome, "service.log"),
  electronAsNode = false,
  policy = DEFAULT_RECOVERY_POLICY,
} = {}) {
  const slug = sanitizeProfileSlug(profile);
  const profileArg = slug ? ` --profile "${escapeCmdValue(slug)}"` : "";
  const safeLang = ["en", "zh", "ja"].includes(lang) ? lang : "en";
  const rawSteps = Array.isArray(policy?.backoffMs) && policy.backoffMs.length
    ? policy.backoffMs
    : DEFAULT_RECOVERY_POLICY.backoffMs;
  const backoffSecs = rawSteps.map((ms) => Math.max(1, Math.round(Number(ms) / 1000)));
  const sMax = backoffSecs[backoffSecs.length - 1] ?? 15;
  const sFirst = backoffSecs[0] ?? 2;
  const healthyResetSec = Math.max(
    1,
    Math.round(Number(policy?.healthyResetMs ?? DEFAULT_RECOVERY_POLICY.healthyResetMs) / 1000)
  );
  const maxLogBytes = Math.max(
    1024,
    Math.round(Number(policy?.maxLogBytes ?? DEFAULT_RECOVERY_POLICY.maxLogBytes))
  );
  const backoffLines = [
    `set WAIT_SEC=${sMax}`,
    `if !FAIL_COUNT! LEQ 1 set WAIT_SEC=${sFirst}`,
    ...backoffSecs.slice(1, -1).map((sec, idx) => `if !FAIL_COUNT! EQU ${idx + 2} set WAIT_SEC=${sec}`),
  ];
  const escapedNode = escapeCmdValue(nodePath);
  const escapedEntry = escapeCmdValue(entryPath);
  const escapedUserHome = escapeCmdValue(userHome);
  const escapedProfileHome = escapeCmdValue(profileHome);
  const escapedLog = escapeCmdValue(logPath);

  // Uses ping -n (Session 0 safe; timeout.exe fails when stdin is redirected).
  // Path variables are assigned before EnableDelayedExpansion so paths containing '!' stay intact.
  // Epoch timestamp offset (1700000000) is locale-independent, midnight-safe, and avoids 32-bit overflow until 2091.
  // service.log rotates to service.log.1 before each start when exceeding maxLogBytes (bounded 2-file cap).
  return [
    "@echo off",
    WIN_MARKER,
    "setlocal",
    `set "USERPROFILE=${escapedUserHome}"`,
    `set "HOME=${escapedUserHome}"`,
    `set "LOCALMCP_RUNTIME_DIR=${escapedProfileHome}"`,
    `set "NODE_BIN=${escapedNode}"`,
    `set "ENTRY_SCRIPT=${escapedEntry}"`,
    `set "LOG_FILE=${escapedLog}"`,
    'set "TS_FILE=%LOCALMCP_RUNTIME_DIR%\\.service-ts.tmp"',
    'set "LOCALMCP_PRELOGIN_HEADLESS=1"',
    ...(electronAsNode ? ['set "ELECTRON_RUN_AS_NODE=1"'] : []),
    'set "ALLOW_GUI=0"',
    'set "ALLOW_SCREENSHOT=0"',
    'set "ALLOW_OPEN=0"',
    'cd /d "%LOCALMCP_RUNTIME_DIR%"',
    "setlocal EnableDelayedExpansion",
    "set /a FAIL_COUNT=0",
    ":run_loop",
    'if exist "%LOG_FILE%" (',
    `  for %%F in ("%LOG_FILE%") do if %%~zF GTR ${maxLogBytes} (`,
    '    if exist "%LOG_FILE%.1" del /f /q "%LOG_FILE%.1" >nul 2>&1',
    '    move /y "%LOG_FILE%" "%LOG_FILE%.1" >nul 2>&1',
    "  )",
    ")",
    'set "START_TS=0"',
    '"%NODE_BIN%" -p "Math.floor(Date.now()/1000)-1700000000" > "%TS_FILE%" 2>nul',
    'if exist "%TS_FILE%" (',
    '  set /p START_TS=<"%TS_FILE%"',
    '  del /f /q "%TS_FILE%" >nul 2>&1',
    ")",
    'echo [%DATE% %TIME%] [service] starting LocalMCP headless runtime >> "%LOG_FILE%"',
    `"%NODE_BIN%" --optimize-for-size "%ENTRY_SCRIPT%" --resume --foreground${profileArg} --lang ${safeLang} >> "%LOG_FILE%" 2>&1`,
    "set EXIT_CODE=!ERRORLEVEL!",
    'set "END_TS=0"',
    '"%NODE_BIN%" -p "Math.floor(Date.now()/1000)-1700000000" > "%TS_FILE%" 2>nul',
    'if exist "%TS_FILE%" (',
    '  set /p END_TS=<"%TS_FILE%"',
    '  del /f /q "%TS_FILE%" >nul 2>&1',
    ")",
    "set /a RUN_SEC=0",
    "if defined START_TS if defined END_TS if !START_TS! GTR 0 if !END_TS! GEQ !START_TS! set /a RUN_SEC=END_TS-START_TS",
    `if !EXIT_CODE! EQU 0 (`,
    "  set /a FAIL_COUNT=0",
    `) else if !RUN_SEC! GEQ ${healthyResetSec} (`,
    "  set /a FAIL_COUNT=0",
    ") else (",
    "  set /a FAIL_COUNT+=1",
    ")",
    ...backoffLines,
    "set /a PING_COUNT=WAIT_SEC+1",
    'echo [%DATE% %TIME%] [service] exited code=!EXIT_CODE! run_sec=!RUN_SEC! fail_count=!FAIL_COUNT!, restarting in !WAIT_SEC!s >> "%LOG_FILE%"',
    "ping -n !PING_COUNT! 127.0.0.1 >nul",
    "goto run_loop",
    "endlocal",
    "endlocal",
    "",
  ].join("\r\n");
}

export function buildWindowsTaskXml({
  taskName = "LocalMCP-CLI",
  scriptPath,
  workingDir,
  description = "LocalMCP headless pre-login runtime and tunnel with fast self-healing",
  userId = SYSTEM_SID,
  policy = DEFAULT_RECOVERY_POLICY,
} = {}) {
  const args = `/d /c "${scriptPath}"`;
  const bootDelaySec = Math.max(0, Math.round(Number(policy.bootDelaySec ?? 5)));
  const restartInterval = String(policy.taskRestartInterval || "PT1M");
  const restartCount = Math.max(1, Math.round(Number(policy.taskRestartCount ?? 999)));
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    "  <RegistrationInfo>",
    `    <Description>${escapeXml(description)} (${escapeXml(taskName)})</Description>`,
    "  </RegistrationInfo>",
    "  <Triggers>",
    "    <BootTrigger>",
    "      <Enabled>true</Enabled>",
    `      <Delay>PT${bootDelaySec}S</Delay>`,
    "    </BootTrigger>",
    "  </Triggers>",
    "  <Principals>",
    '    <Principal id="Author">',
    `      <UserId>${escapeXml(userId)}</UserId>`,
    "      <RunLevel>HighestAvailable</RunLevel>",
    "    </Principal>",
    "  </Principals>",
    "  <Settings>",
    "    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
    "    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
    "    <AllowHardTerminate>true</AllowHardTerminate>",
    "    <StartWhenAvailable>true</StartWhenAvailable>",
    "    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>",
    "    <IdleSettings>",
    "      <StopOnIdleEnd>false</StopOnIdleEnd>",
    "      <RestartOnIdle>false</RestartOnIdle>",
    "    </IdleSettings>",
    "    <AllowStartOnDemand>true</AllowStartOnDemand>",
    "    <Enabled>true</Enabled>",
    "    <Hidden>true</Hidden>",
    "    <RunOnlyIfIdle>false</RunOnlyIfIdle>",
    "    <DisallowStartOnRemoteAppSession>false</DisallowStartOnRemoteAppSession>",
    "    <UseUnifiedSchedulingEngine>true</UseUnifiedSchedulingEngine>",
    "    <WakeToRun>false</WakeToRun>",
    "    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
    "    <Priority>7</Priority>",
    "    <RestartOnFailure>",
    `      <Interval>${escapeXml(restartInterval)}</Interval>`,
    `      <Count>${restartCount}</Count>`,
    "    </RestartOnFailure>",
    "  </Settings>",
    '  <Actions Context="Author">',
    "    <Exec>",
    "      <Command>cmd.exe</Command>",
    `      <Arguments>${escapeXml(args)}</Arguments>`,
    `      <WorkingDirectory>${escapeXml(workingDir)}</WorkingDirectory>`,
    "    </Exec>",
    "  </Actions>",
    "</Task>",
    "",
  ].join("\r\n");
}

function encodeUtf16LeBom(text) {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
}

function isManagedWindowsScript(scriptPath, fsMod) {
  if (!fsMod.existsSync(scriptPath)) return true;
  const content = fsMod.readFileSync(scriptPath, "utf8");
  return content.includes(WIN_MARKER);
}

function decodeWinStderr(raw) {
  if (typeof raw === "string") return raw;
  if (!raw) return "";
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {}
  try {
    return new TextDecoder("gb18030").decode(buf);
  } catch {}
  return buf.toString("utf8");
}

function isWinAccessDenied(error) {
  if (error?.code === "EACCES" || error?.code === "EPERM" || Number(error?.status) === 5) return true;
  const msg = `${decodeWinStderr(error?.stderr)}\n${decodeWinStderr(error?.stdout)}\n${error?.message || ""}`;
  return /access is denied|拒绝访问|拒絕存取|アクセスが拒否|acceso denegado|액세스가 거부|accès refusé|zugriff verweigert|acesso negado|elevation|requires administrator|error 5\b|0x80070005/i.test(msg);
}

function isWinTaskNotFound(error) {
  if (isWinAccessDenied(error)) return false;
  if (Number(error?.status) === 1060) return true;
  const msg = `${decodeWinStderr(error?.stderr)}\n${decodeWinStderr(error?.stdout)}\n${error?.message || ""}`;
  return /cannot find|not found|does not exist|找不到|見つかりません|no se encuentra|찾을 수 없|introuvable|nicht gefunden|não encontrado|1060/i.test(msg);
}

function manageWindowsService(command, t, opts = {}) {
  const fsMod = opts.fs || fs;
  const exec = opts.exec || execFileSync;
  const profile = opts.profile || "";
  const lang = opts.lang || "en";
  const userHome = opts.userHome || os.homedir();
  const profileHome = opts.profileHome || resolveCliHome(profile);
  const nodePath = opts.nodePath || process.execPath;
  const entryPath = opts.entryPath || entry;
  const { taskName, scriptPath, xmlPath, logPath } = resolveWindowsServicePaths(profileHome, profile);

  if (!isManagedWindowsScript(scriptPath, fsMod)) {
    throw Error(scriptPath);
  }

  if (command === "service uninstall") {
    try {
      exec("schtasks", ["/Delete", "/TN", taskName, "/F"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      if (isWinAccessDenied(error)) {
        throw Error(
          t(
            `Administrator privileges required to remove ${taskName}. Re-run in elevated PowerShell or use scripts/windows-prelogin-service.ps1.`,
            `删除 ${taskName} 需要管理员权限，请在管理员 PowerShell 中重跑或使用 scripts/windows-prelogin-service.ps1。`,
            `${taskName} の削除には管理者権限が必要です。管理者 PowerShell で再実行してください。`
          )
        );
      }
      if (!isWinTaskNotFound(error)) throw error;
    }
    if (fsMod.existsSync(scriptPath)) fsMod.unlinkSync(scriptPath);
    if (fsMod.existsSync(xmlPath)) fsMod.unlinkSync(xmlPath);
    return { taskName, scriptPath, xmlPath, installed: false };
  }

  if (!fsMod.existsSync(path.join(profileHome, "cli.json"))) {
    throw Error(t("Start LocalMCP once first", "请先启动一次 LocalMCP", "先に LocalMCP を一度起動してください"));
  }

  fsMod.mkdirSync(profileHome, { recursive: true });
  const policy = opts.policy || DEFAULT_RECOVERY_POLICY;
  const scriptContent = buildWindowsLauncherScript({ nodePath, entryPath, userHome, profileHome, profile, lang, logPath, policy });
  const xmlContent = buildWindowsTaskXml({ taskName, scriptPath, workingDir: profileHome, policy });
  fsMod.writeFileSync(scriptPath, scriptContent, "utf8");
  fsMod.writeFileSync(xmlPath, encodeUtf16LeBom(xmlContent));

  try {
    exec("schtasks", ["/Create", "/TN", taskName, "/XML", xmlPath, "/F"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  } catch (error) {
    if (isWinAccessDenied(error)) {
      throw Error(
        t(
          `Administrator privileges required to register ${taskName}. Re-run in elevated PowerShell or use scripts/windows-prelogin-service.ps1.`,
          `注册 ${taskName} 需要管理员权限，请在管理员 PowerShell 中重跑或使用 scripts/windows-prelogin-service.ps1。`,
          `${taskName} の登録には管理者権限が必要です。管理者 PowerShell で再実行してください。`
        )
      );
    }
    throw error;
  }
  return { taskName, scriptPath, xmlPath, installed: true };
}

function manageMacService(command, t, opts = {}) {
  const fsMod = opts.fs || fs;
  const exec = opts.exec || execFileSync;
  const userHome = opts.userHome || os.homedir();
  const profile = opts.profile || "";
  const profileHome = opts.profileHome || (profile ? path.join(userHome, ".local-mcp", "profiles", profile) : home);
  const label = resolveMacLaunchDaemonLabel(profile || "cli");
  const plistPath = opts.plistPath || resolveMacLaunchDaemonPlistPath(profile || "cli");
  const scriptPath = path.join(profileHome, "run-service.sh");
  const stagedPlistPath = path.join(profileHome, `${label}.plist`);
  const logPath = path.join(profileHome, "service.log");
  const isManaged = (fp, marker = "# Managed by localmcp-cli") => {
    if (!fsMod.existsSync(fp)) return true;
    const text = fsMod.readFileSync(fp, "utf8");
    return text.includes(marker) || text.includes(label);
  };
  if (!isManaged(scriptPath) || !isManaged(plistPath)) {
    throw Error(`Refusing to modify unmanaged LaunchDaemon files: ${plistPath}`);
  }
  if (command === "service uninstall") {
    exec("launchctl", ["bootout", `system/${label}`], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    if (fsMod.existsSync(plistPath)) fsMod.unlinkSync(plistPath);
    if (fsMod.existsSync(scriptPath)) fsMod.unlinkSync(scriptPath);
    if (fsMod.existsSync(stagedPlistPath)) fsMod.unlinkSync(stagedPlistPath);
    return { label, plistPath, removed: true };
  }
  const cfgPath = path.join(profileHome, "cli.json");
  if (!fsMod.existsSync(cfgPath)) {
    throw Error(t("Start LocalMCP once first", "请先启动一次 LocalMCP", "先に LocalMCP を一度起動してください"));
  }
  fsMod.mkdirSync(profileHome, { recursive: true, mode: 0o700 });
  const script = buildPosixLauncherScript({
    nodePath: opts.nodePath || process.execPath,
    entryPath: opts.entryPath || entry,
    userHome,
    profileHome,
    profile: profile || "cli",
    lang: opts.lang || "en",
    logPath,
    electronAsNode: Boolean(opts.electronAsNode),
  });
  const plist = buildMacLaunchDaemonPlist({
    label,
    scriptPath,
    workingDir: profileHome,
    logPath,
    userHome,
    userName: opts.userName || "",
    electronAsNode: Boolean(opts.electronAsNode),
  });
  fsMod.writeFileSync(scriptPath, script, { encoding: "utf8", mode: 0o700 });
  fsMod.writeFileSync(stagedPlistPath, plist, { encoding: "utf8", mode: 0o644 });
  fsMod.writeFileSync(plistPath, plist, { encoding: "utf8", mode: 0o644 });
  exec("launchctl", ["bootstrap", "system", plistPath], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  exec("launchctl", ["enable", `system/${label}`], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  return { label, scriptPath, plistPath, installed: true };
}

export function service(command, t, opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform === "win32") {
    return manageWindowsService(command, t, opts);
  }
  if (platform === "darwin") {
    return manageMacService(command, t, opts);
  }
  if (platform !== "linux") {
    throw Error(
      t(
        "Linux systemd, macOS launchd, or Windows Task Scheduler required",
        "需要 Linux systemd、macOS launchd 或 Windows 计划任务",
        "Linux systemd、macOS launchd、または Windows タスクスケジューラが必要です"
      )
    );
  }
  const fsMod = opts.fs || fs;
  const exec = opts.exec || execFileSync;
  const ctl = (...args) => exec("systemctl", ["--user", ...args], { stdio: "inherit", windowsHide: true });
  ctl("show", "--property=Version");
  const unit = "localmcp-cli.service";
  const dir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "systemd", "user");
  const target = path.join(dir, unit);
  if (fsMod.existsSync(target) && !fsMod.readFileSync(target, "utf8").startsWith(LINUX_MARKER)) throw Error(target);
  if (command === "service uninstall") {
    if (!fsMod.existsSync(target)) return;
    ctl("disable", "--now", unit);
    fsMod.unlinkSync(target);
  } else {
    if (!fsMod.existsSync(path.join(home, "cli.json"))) {
      throw Error(t("Start LocalMCP once first", "请先启动一次 LocalMCP", "先に LocalMCP を一度起動してください"));
    }
    const quote = value => '"' + value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%").replaceAll("$", "$$") + '"';
    fsMod.mkdirSync(dir, { recursive: true });
    fsMod.writeFileSync(
      target,
      LINUX_MARKER +
        "[Unit]\nDescription=LocalMCP CLI\n[Service]\nExecStart=" +
        quote(process.execPath) + " " + quote(entry) + " --resume --foreground\nRestart=on-failure\n[Install]\nWantedBy=default.target\n"
    );
  }
  ctl("daemon-reload");
  if (command === "service install") ctl("enable", unit);
}
