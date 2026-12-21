import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { entry, home, resolveCliHome } from "./runtime.js";

const require = createRequire(import.meta.url);
const { sanitizeProfileSlug } = require("../core/instance-coordination.cjs");

const LINUX_MARKER = "# Managed by localmcp-cli\n";
const WIN_MARKER = "@rem Managed by localmcp-cli";
const RESERVED_WINDOWS_TASK_NAMES = new Set([
  "localmcp-stable-watchdog",
  "localmcp-cli-latest-watchdog",
  "localmcp-4060-stable",
]);
const SYSTEM_SID = "S-1-5-18";

export const DEFAULT_RECOVERY_POLICY = Object.freeze({
  bootDelaySec: 5,
  backoffMs: Object.freeze([2000, 4000, 8000, 15000]),
  healthyResetMs: 30000,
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
  if (RESERVED_WINDOWS_TASK_NAMES.has(cleanName.toLowerCase())) {
    throw Error(`Refusing to manage reserved Windows service: ${cleanName}`);
  }
  return [
    ["sc.exe", "failure", cleanName, "reset=", String(policy.scmResetSec), "actions=", String(policy.scmActions)],
    ["sc.exe", "failureflag", cleanName, "1"],
  ];
}

export function resolveWindowsTaskName(profile = "") {
  const slug = sanitizeProfileSlug(profile);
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
  policy = DEFAULT_RECOVERY_POLICY,
} = {}) {
  const slug = sanitizeProfileSlug(profile);
  const profileArg = slug ? ` --profile "${escapeCmdValue(slug)}"` : "";
  const safeLang = ["en", "zh", "ja"].includes(lang) ? lang : "en";
  const backoffSecs = (policy.backoffMs || DEFAULT_RECOVERY_POLICY.backoffMs).map((ms) =>
    Math.max(1, Math.round(ms / 1000))
  );
  const s1 = backoffSecs[0] ?? 2;
  const s2 = backoffSecs[1] ?? 4;
  const s3 = backoffSecs[2] ?? 8;
  const sMax = backoffSecs[backoffSecs.length - 1] ?? 15;
  const escapedLog = escapeCmdValue(logPath);

  // Uses ping -n (Session 0 safe; timeout.exe fails when stdin is redirected).
  // Fast bounded backoff prevents long retry stalls after power loss or network flap.
  return [
    "@echo off",
    WIN_MARKER,
    "setlocal EnableDelayedExpansion",
    `set "USERPROFILE=${escapeCmdValue(userHome)}"`,
    `set "HOME=${escapeCmdValue(userHome)}"`,
    `set "LOCALMCP_RUNTIME_DIR=${escapeCmdValue(profileHome)}"`,
    'set "LOCALMCP_PRELOGIN_HEADLESS=1"',
    'set "ALLOW_GUI=0"',
    'set "ALLOW_SCREENSHOT=0"',
    'set "ALLOW_OPEN=0"',
    `cd /d "${escapeCmdValue(profileHome)}"`,
    "set /a FAIL_COUNT=0",
    ":run_loop",
    `echo [%DATE% %TIME%] [service] starting LocalMCP headless runtime >> "${escapedLog}"`,
    `"${escapeCmdValue(nodePath)}" --optimize-for-size "${escapeCmdValue(entryPath)}" --resume --foreground${profileArg} --lang ${safeLang} >> "${escapedLog}" 2>&1`,
    "set EXIT_CODE=!ERRORLEVEL!",
    "if !EXIT_CODE! EQU 0 (",
    "  set /a FAIL_COUNT=0",
    ") else (",
    "  set /a FAIL_COUNT+=1",
    ")",
    `set WAIT_SEC=${sMax}`,
    `if !FAIL_COUNT! LEQ 1 set WAIT_SEC=${s1}`,
    `if !FAIL_COUNT! EQU 2 set WAIT_SEC=${s2}`,
    `if !FAIL_COUNT! EQU 3 set WAIT_SEC=${s3}`,
    "set /a PING_COUNT=WAIT_SEC+1",
    `echo [%DATE% %TIME%] [service] exited code=!EXIT_CODE! fail_count=!FAIL_COUNT!, restarting in !WAIT_SEC!s >> "${escapedLog}"`,
    "ping -n !PING_COUNT! 127.0.0.1 >nul",
    "goto run_loop",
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
      exec("schtasks", ["/Delete", "/TN", taskName, "/F"], { stdio: "inherit", windowsHide: true });
    } catch (error) {
      const msg = String(error?.stderr || error?.message || "");
      if (!/cannot find|not found|找不到/i.test(msg) && error?.status !== 1) throw error;
    }
    if (fsMod.existsSync(scriptPath)) fsMod.unlinkSync(scriptPath);
    if (fsMod.existsSync(xmlPath)) fsMod.unlinkSync(xmlPath);
    return { taskName, scriptPath, xmlPath, installed: false };
  }

  if (!fsMod.existsSync(path.join(profileHome, "cli.json"))) {
    throw Error(t("Start LocalMCP once first", "请先启动一次 LocalMCP", "先に LocalMCP を一度起動してください"));
  }

  fsMod.mkdirSync(profileHome, { recursive: true });
  const scriptContent = buildWindowsLauncherScript({ nodePath, entryPath, userHome, profileHome, profile, lang, logPath });
  const xmlContent = buildWindowsTaskXml({ taskName, scriptPath, workingDir: profileHome });
  fsMod.writeFileSync(scriptPath, scriptContent, "utf8");
  fsMod.writeFileSync(xmlPath, encodeUtf16LeBom(xmlContent));

  try {
    exec("schtasks", ["/Create", "/TN", taskName, "/XML", xmlPath, "/F"], { stdio: "inherit", windowsHide: true });
  } catch (error) {
    const msg = String(error?.stderr || error?.message || "");
    if (/access is denied|拒绝访问|elevation|requires administrator/i.test(msg)) {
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

export function service(command, t, opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform === "win32") {
    return manageWindowsService(command, t, opts);
  }
  if (platform !== "linux") {
    throw Error(
      t(
        "Linux systemd or Windows Task Scheduler required",
        "需要 Linux systemd 或 Windows 计划任务",
        "Linux systemd または Windows タスクスケジューラが必要です"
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
