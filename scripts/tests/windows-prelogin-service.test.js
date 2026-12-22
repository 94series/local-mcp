import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { execFileSync, spawnSync } from "node:child_process";
import {
  DEFAULT_RECOVERY_POLICY,
  buildWindowsLauncherScript,
  buildWindowsScmFailureCommands,
  buildWindowsTaskXml,
  computeRecoveryBackoffMs,
  isWindowsPreloginTaskSupported,
  resolveWindowsServicePaths,
  resolveWindowsTaskName,
  service,
} from "../../src/cli/service.js";
import {
  createTunnelSupervisor,
  resolveCliDesktopCapabilities,
} from "../../src/cli/runtime.js";
import {
  buildSshTunnelArgs,
  createManagedTunnelHandle,
  waitForUrl,
} from "../../src/cli/tunnel.js";
import { translate } from "../../src/cli/options.js";
import { createRequire } from "node:module";
import { SUPPORTED_UI_LOCALES, UI_LOCALES } from "../../src/ui/copy.js";

const require = createRequire(import.meta.url);
const {
  DESKTOP_PRELOGIN_PROFILE,
  DESKTOP_PRELOGIN_TASK_NAME,
  RESERVED_PRELOGIN_NAMES,
  buildElevatedLauncherCommand,
  buildElevatedPowerShellScript,
  buildLinuxSystemdUnit,
  buildMacLaunchDaemonPlist,
  buildMacOsascriptElevationCommand,
  buildPosixElevationInvocation,
  buildPosixLauncherScript,
  buildPreloginCliConfig,
  decodeWindowsBuffer,
  findAttachableHeadlessCandidate,
  installLinuxPreloginTunnel,
  installMacPreloginTunnel,
  installWindowsPreloginTunnel,
  isAccessDeniedError,
  isElevationCanceledError,
  isNotFoundError,
  isPreloginSystemSupported,
  isReservedHeadlessCandidate,
  queryLinuxPreloginStatus,
  queryMacPreloginStatus,
  queryPreloginStatus,
  queryWindowsPreloginStatus,
  resolveLinuxSystemdUnitName,
  resolveMacLaunchDaemonLabel,
  tightenWindowsFileAcl,
  uninstallLinuxPreloginTunnelAsync,
  uninstallMacPreloginTunnelAsync,
  uninstallWindowsPreloginTunnel,
  uninstallWindowsPreloginTunnelAsync,
  writePreloginCliConfigFile,
} = require("../../src/core/prelogin-helper.cjs");
const { RuntimeManager } = require("../../desktop/runtime-manager.cjs");

test("Windows pre-login task naming and reserved-name guard", () => {
  assert.equal(isWindowsPreloginTaskSupported("win32"), true);
  assert.equal(isWindowsPreloginTaskSupported("linux"), false);
  assert.equal(resolveWindowsTaskName(""), "LocalMCP-CLI");
  assert.equal(resolveWindowsTaskName("PreLogin_Node 1"), "LocalMCP-CLI-prelogin_node-1");
  const paths = resolveWindowsServicePaths("C:\\Users\\dev\\.local-mcp", "ops");
  assert.equal(paths.taskName, "LocalMCP-CLI-ops");
  assert.ok(paths.scriptPath.endsWith("run-service.cmd"));
  assert.ok(paths.xmlPath.endsWith("localmcp-service-task.xml"));
  assert.ok(paths.logPath.endsWith("service.log"));
  for (const reserved of ["stable", "cli-latest", "4060-stable", "LocalMCP-Stable-Watchdog", "LocalMCP-CLI-Latest-Watchdog", "LocalMCP-4060-Stable"]) {
    assert.throws(() => resolveWindowsTaskName(reserved), /reserved/i);
  }
});

test("fast bounded recovery backoff and SCM failure commands", () => {
  assert.deepEqual(DEFAULT_RECOVERY_POLICY.backoffMs, [2000, 4000, 8000, 15000]);
  assert.equal(computeRecoveryBackoffMs(1), 2000);
  assert.equal(computeRecoveryBackoffMs(2), 4000);
  assert.equal(computeRecoveryBackoffMs(3), 8000);
  assert.equal(computeRecoveryBackoffMs(4), 15000);
  assert.equal(computeRecoveryBackoffMs(99), 15000);

  const cmds = buildWindowsScmFailureCommands("LocalMCP-CLI-boot");
  assert.deepEqual(cmds, [
    ["sc.exe", "failure", "LocalMCP-CLI-boot", "reset=", "86400", "actions=", "restart/5000/restart/5000/restart/10000"],
    ["sc.exe", "failureflag", "LocalMCP-CLI-boot", "1"],
  ]);
  assert.throws(() => buildWindowsScmFailureCommands("LocalMCP-Stable-Watchdog"), /reserved/i);
});

test("buildWindowsLauncherScript uses Session 0 safe fast self-healing loop without GUI", () => {
  const script = buildWindowsLauncherScript({
    nodePath: "C:\\Program Files\\nodejs\\node.exe",
    entryPath: "C:\\repo\\bin\\cli.js",
    userHome: "C:\\Users\\alice",
    profileHome: "C:\\Users\\alice\\.local-mcp\\profiles\\boot",
    profile: "boot",
    lang: "zh",
    logPath: "C:\\Users\\alice\\.local-mcp\\profiles\\boot\\service.log",
  });
  assert.ok(script.includes("@rem Managed by localmcp-cli"));
  assert.ok(script.includes("\r\n"));
  assert.ok(script.includes('set "USERPROFILE=C:\\Users\\alice"'));
  assert.ok(script.includes('set "HOME=C:\\Users\\alice"'));
  assert.ok(script.includes('set "LOCALMCP_PRELOGIN_HEADLESS=1"'));
  assert.ok(script.includes('set "ALLOW_GUI=0"'));
  assert.ok(script.includes('set "ALLOW_SCREENSHOT=0"'));
  assert.ok(script.includes('set "ALLOW_OPEN=0"'));
  assert.ok(script.includes("GTR 5242880"));
  assert.ok(script.includes('move /y "%LOG_FILE%" "%LOG_FILE%.1"'));
  assert.ok(script.includes("if !RUN_SEC! GEQ 30"));
  assert.ok(script.includes("Math.floor(Date.now()/1000)-1700000000"));
  assert.ok(script.includes("setlocal\r\nset \"USERPROFILE="));
  assert.ok(script.indexOf('set "NODE_BIN=') < script.indexOf("setlocal EnableDelayedExpansion"));
  assert.ok(script.includes(":run_loop"));
  assert.ok(script.includes("ping -n !PING_COUNT! 127.0.0.1 >nul"));
  assert.ok(script.includes("goto run_loop"));
  assert.ok(!script.includes("timeout /t"));
  assert.ok(script.includes('--resume --foreground --profile "boot" --lang zh'));
  assert.equal(DEFAULT_RECOVERY_POLICY.maxLogBytes, 5 * 1024 * 1024);

  const customScript = buildWindowsLauncherScript({
    profileHome: "C:\\Users\\alice\\.local-mcp",
    policy: { ...DEFAULT_RECOVERY_POLICY, backoffMs: [1000, 3000, 5000, 9000, 12000], healthyResetMs: 12000, maxLogBytes: 65536 },
  });
  assert.ok(customScript.includes("GTR 65536"));
  assert.ok(customScript.includes("if !RUN_SEC! GEQ 12"));
  assert.ok(customScript.includes("set WAIT_SEC=12"));
  assert.ok(customScript.includes("if !FAIL_COUNT! LEQ 1 set WAIT_SEC=1"));
  assert.ok(customScript.includes("if !FAIL_COUNT! EQU 2 set WAIT_SEC=3"));
  assert.ok(customScript.includes("if !FAIL_COUNT! EQU 3 set WAIT_SEC=5"));
  assert.ok(customScript.includes("if !FAIL_COUNT! EQU 4 set WAIT_SEC=9"));
});

test("buildWindowsTaskXml emits SYSTEM BootTrigger PT5S with auto-restart and no time limit", () => {
  const xml = buildWindowsTaskXml({
    taskName: "LocalMCP-CLI-boot",
    scriptPath: "C:\\Users\\alice\\.local-mcp\\run-service.cmd",
    workingDir: "C:\\Users\\alice\\.local-mcp",
  });
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-16"?>'));
  assert.ok(xml.includes("<BootTrigger>"));
  assert.ok(xml.includes("<Delay>PT5S</Delay>"));
  assert.ok(xml.includes("<UserId>S-1-5-18</UserId>"));
  assert.ok(xml.includes("<RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>"));
  assert.ok(xml.includes("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>"));
  assert.ok(xml.includes("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>"));
  assert.ok(xml.includes("<RestartOnFailure>"));
  assert.ok(xml.includes("<Command>cmd.exe</Command>"));
  assert.ok(xml.includes("/d /c &quot;C:\\Users\\alice\\.local-mcp\\run-service.cmd&quot;"));
});

test("service install/uninstall on win32 enforces cli.json, marker guard, and calls schtasks", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-win-svc-"));
  const calls = [];
  const exec = (bin, args) => { calls.push([bin, ...args]); };
  const t = translate("en");
  try {
    assert.throws(
      () => service("service install", t, { platform: "win32", profileHome: tmp, userHome: tmp, exec }),
      /Start LocalMCP once first/
    );

    fs.writeFileSync(path.join(tmp, "cli.json"), JSON.stringify({ mode: "full", tunnel: "local" }), "utf8");
    const res = service("service install", t, {
      platform: "win32",
      profile: "boot-test",
      profileHome: tmp,
      userHome: tmp,
      lang: "zh",
      exec,
    });
    assert.equal(res.installed, true);
    assert.equal(res.taskName, "LocalMCP-CLI-boot-test");
    assert.ok(fs.existsSync(res.scriptPath));
    assert.ok(fs.existsSync(res.xmlPath));
    const xmlBuf = fs.readFileSync(res.xmlPath);
    assert.equal(xmlBuf[0], 0xff);
    assert.equal(xmlBuf[1], 0xfe);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 4), ["schtasks", "/Create", "/TN", "LocalMCP-CLI-boot-test"]);

    const un = service("service uninstall", t, {
      platform: "win32",
      profile: "boot-test",
      profileHome: tmp,
      userHome: tmp,
      exec,
    });
    assert.equal(un.installed, false);
    assert.equal(fs.existsSync(res.scriptPath), false);
    assert.equal(fs.existsSync(res.xmlPath), false);
    assert.deepEqual(calls[1], ["schtasks", "/Delete", "/TN", "LocalMCP-CLI-boot-test", "/F"]);

    fs.writeFileSync(res.scriptPath, "@echo off\r\necho custom\r\n", "utf8");
    assert.throws(
      () => service("service uninstall", t, { platform: "win32", profile: "boot-test", profileHome: tmp, userHome: tmp, exec })
    );

    const darwinCalls = [];
    const darwinExec = (bin, args) => { darwinCalls.push([bin, ...args]); return ""; };
    const darwinPlist = path.join(tmp, "com.localmcp.prelogin.boot-mac.plist");
    const darwinCfgDir = path.join(tmp, ".local-mcp", "profiles", "boot-mac");
    fs.mkdirSync(darwinCfgDir, { recursive: true });
    fs.writeFileSync(path.join(darwinCfgDir, "cli.json"), "{}\n", "utf8");
    const macInstall = service("service install", t, {
      platform: "darwin",
      profile: "boot-mac",
      profileHome: darwinCfgDir,
      userHome: tmp,
      plistPath: darwinPlist,
      exec: darwinExec,
    });
    assert.equal(macInstall.installed, true);
    assert.equal(macInstall.label, "com.localmcp.prelogin.boot-mac");
    assert.equal(fs.existsSync(darwinPlist), true);
    assert.deepEqual(darwinCalls[0], ["launchctl", "bootstrap", "system", darwinPlist]);
    assert.deepEqual(darwinCalls[1], ["launchctl", "enable", "system/com.localmcp.prelogin.boot-mac"]);

    const macUn = service("service uninstall", t, {
      platform: "darwin",
      profile: "boot-mac",
      profileHome: darwinCfgDir,
      userHome: tmp,
      plistPath: darwinPlist,
      exec: darwinExec,
    });
    assert.equal(macUn.removed, true);
    assert.equal(fs.existsSync(darwinPlist), false);

    assert.throws(
      () => service("service install", t, { platform: "freebsd", exec }),
      /systemd|launchd|Task Scheduler/
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("resolveCliDesktopCapabilities disables GUI when LOCALMCP_PRELOGIN_HEADLESS=1", () => {
  assert.deepEqual(
    resolveCliDesktopCapabilities({ platform: "win32", mode: "full", env: { LOCALMCP_PRELOGIN_HEADLESS: "1" } }),
    { ALLOW_GUI: "0", ALLOW_SCREENSHOT: "0", ALLOW_OPEN: "0" }
  );
  assert.deepEqual(
    resolveCliDesktopCapabilities({ platform: "linux", mode: "full", env: { LOCALMCP_PRELOGIN_HEADLESS: "1", LOCALMCP_LINUX_DESKTOP: "1" } }),
    { ALLOW_GUI: "0", ALLOW_SCREENSHOT: "0", ALLOW_OPEN: "0" }
  );
});

test("buildSshTunnelArgs enforces keepalive, BatchMode, and ConnectTimeout", () => {
  const tunnlArgs = buildSshTunnelArgs("tunnl_gg", 8787, "win32");
  assert.ok(tunnlArgs.includes("-T"));
  assert.ok(tunnlArgs.includes("BatchMode=yes"));
  assert.ok(tunnlArgs.includes("ConnectTimeout=15"));
  assert.ok(tunnlArgs.includes("ServerAliveInterval=15"));
  assert.ok(tunnlArgs.includes("ServerAliveCountMax=3"));
  assert.ok(tunnlArgs.includes("UserKnownHostsFile=NUL"));
  assert.equal(tunnlArgs.at(-1), "proxy.tunnl.gg");

  const lhrArgs = buildSshTunnelArgs("localhost_run", 8787, "linux");
  assert.equal(lhrArgs[0], "-p");
  assert.equal(lhrArgs[1], "2222");
  assert.ok(lhrArgs.includes("ServerAliveCountMax=3"));
  assert.ok(lhrArgs.includes("UserKnownHostsFile=/dev/null"));
  assert.equal(lhrArgs.at(-1), "nokey@localhost.run");
});

test("waitForUrl handles chunk-split URLs and drains pipes after settle", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => {};

  const p = waitForUrl(child, /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i, 5000, "cloudflare_quick");
  child.stderr.write("starting https://split-");
  await new Promise((r) => setTimeout(r, 10));
  child.stderr.write("demo.trycloudflare.com\n");
  const url = await p;
  assert.equal(url, "https://split-demo.trycloudflare.com");
  assert.equal(child.stderr.isPaused(), false);
  assert.equal(child.stdout.isPaused(), false);
});

test("createManagedTunnelHandle suppresses onExit when stopped intentionally", async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  let killCount = 0;
  child.kill = () => {
    killCount += 1;
    child.exitCode = 0;
    child.emit("exit", 0, null);
  };
  let exited = false;
  const handle = createManagedTunnelHandle({ origin: "https://a.example", provider: "tunnl_gg", child });
  handle.onExit(() => { exited = true; });
  handle.stop();
  handle.stop();
  assert.equal(killCount, 1);
  assert.equal(exited, false);

  const child2 = new EventEmitter();
  child2.exitCode = null;
  child2.signalCode = null;
  child2.kill = () => {};
  const handle2 = createManagedTunnelHandle({ origin: "https://b.example", provider: "tunnl_gg", child: child2 });
  let info = null;
  handle2.onExit((ev) => { info = ev; });
  child2.exitCode = 255;
  child2.emit("exit", 255, null);
  assert.deepEqual(info, { code: 255, signal: null });
});

test("createTunnelSupervisor reconnects with bounded backoff, resets after healthy uptime, and stops on downgrade", async () => {
  const makeFakeHandle = (origin, provider = "tunnl_gg") => {
    const child = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    child.kill = () => {};
    return createManagedTunnelHandle({ origin, provider, child });
  };
  let fakeNow = 0;
  const scheduled = [];
  const setTimer = (fn, ms) => {
    const handle = { fn, ms, cleared: false, unref() {} };
    scheduled.push(handle);
    return handle;
  };
  const clearTimer = (handle) => { handle.cleared = true; };

  const events = [];
  let attempt = 0;
  const h1 = makeFakeHandle("https://one.example");
  const h2 = makeFakeHandle("https://two.example");
  const h3 = makeFakeHandle("https://three.example");
  const hLocal = makeFakeHandle("http://127.0.0.1:8787", "local");

  const supervisor = createTunnelSupervisor({
    initialHandle: h1,
    startTunnelFn: async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("network down");
      if (attempt === 2) return h2;
      if (attempt === 3) return h3;
      return hLocal;
    },
    onReconnected: (next) => events.push(["reconnected", next.origin]),
    onDowngraded: (next) => events.push(["downgraded", next.provider]),
    onError: (err) => events.push(["error", err.message]),
    policy: { backoffMs: [2000, 4000, 8000, 15000], healthyResetMs: 30000 },
    setTimer,
    clearTimer,
    now: () => fakeNow,
  });

  // Crash before healthy threshold: backoff 2000ms -> error -> 4000ms -> reconnect h2
  fakeNow = 5000;
  h1.child.emit("exit", 255, null);
  assert.equal(scheduled.at(-1).ms, 2000);
  await scheduled.at(-1).fn();
  assert.deepEqual(events[0], ["error", "network down"]);
  assert.equal(scheduled.at(-1).ms, 4000);
  await scheduled.at(-1).fn();
  assert.deepEqual(events[1], ["reconnected", "https://two.example"]);

  // Healthy for 35s, then crash: failure count resets -> backoff 2000ms again
  fakeNow += 35000;
  h2.child.emit("exit", 1, null);
  assert.equal(scheduled.at(-1).ms, 2000);
  await scheduled.at(-1).fn();
  assert.deepEqual(events[2], ["reconnected", "https://three.example"]);

  // Lease-conflict downgrade to local pauses auto-reconnect
  fakeNow += 1000;
  h3.child.emit("exit", 1, null);
  const countBeforeDowngrade = scheduled.length;
  await scheduled.at(-1).fn();
  assert.deepEqual(events[3], ["downgraded", "local"]);
  assert.equal(scheduled.length, countBeforeDowngrade);

  supervisor.stop();
  assert.equal(supervisor.isStopped(), true);
});

test("generated run-service.cmd rotates oversized service.log and resets FAIL_COUNT after healthy run on win32", { skip: process.platform !== "win32" }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-cmd-loop-"));
  try {
    const fakeEntry = path.join(tmp, "fake-entry.js");
    const stateFile = path.join(tmp, "runs.txt");
    const logPath = path.join(tmp, "service.log");
    fs.writeFileSync(
      fakeEntry,
      [
        'import fs from "node:fs";',
        `const stateFile = ${JSON.stringify(stateFile)};`,
        'const count = fs.existsSync(stateFile) ? Number(fs.readFileSync(stateFile, "utf8")) : 0;',
        'const next = count + 1;',
        'fs.writeFileSync(stateFile, String(next), "utf8");',
        'console.log("fake-run-" + next);',
        'if (next === 1) { setTimeout(() => process.exit(1), 3200); }',
        'else { process.exit(1); }',
      ].join("\n"),
      "utf8"
    );
    fs.writeFileSync(logPath, "x".repeat(2048), "utf8");
    const raw = buildWindowsLauncherScript({
      nodePath: process.execPath,
      entryPath: fakeEntry,
      userHome: tmp,
      profileHome: tmp,
      profile: "",
      lang: "en",
      logPath,
      policy: {
        ...DEFAULT_RECOVERY_POLICY,
        backoffMs: [1000, 5000],
        healthyResetMs: 3000,
        maxLogBytes: 1024,
      },
    });
    // Inject FAIL_COUNT=5 before loop and break after run 2 so test completes fast.
    const testCmd = raw
      .replace("set /a FAIL_COUNT=0", "set /a FAIL_COUNT=5")
      .replace("goto run_loop", `if exist "${stateFile}" (for /f %%C in ('type "${stateFile}"') do if %%C GEQ 2 exit /b 0)\r\ngoto run_loop`);
    const cmdPath = path.join(tmp, "test-run-service.cmd");
    fs.writeFileSync(cmdPath, testCmd, "utf8");
    const res = spawnSync("cmd.exe", ["/d", "/c", cmdPath], { encoding: "utf8", timeout: 15000, windowsHide: true });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.equal(fs.existsSync(`${logPath}.1`), true);
    assert.ok(fs.statSync(`${logPath}.1`).size >= 2048);
    const logText = fs.readFileSync(logPath, "utf8");
    assert.match(logText, /fake-run-1/);
    assert.match(logText, /run_sec=[1-9]\d* fail_count=0, restarting in 1s/);
    assert.match(logText, /fake-run-2/);
    assert.match(logText, /fail_count=1, restarting in 1s/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("windows-prelogin-service.ps1 normalizes profiles and blocks reserved names in DryRun", { skip: process.platform !== "win32" }, () => {
  const psScript = path.resolve("scripts/windows-prelogin-service.ps1");
  const installOut = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psScript, "-Action", "install", "-Profile", "PreLogin_Node 1", "-DryRun"],
    { encoding: "utf8", windowsHide: true }
  );
  assert.match(installOut, /TASK_NAME: LocalMCP-CLI-prelogin_node-1/);
  assert.match(installOut, /--profile prelogin_node-1/);

  const scmOut = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psScript, "-Action", "scm-recovery", "-Profile", "boot-preview", "-DryRun"],
    { encoding: "utf8", windowsHide: true }
  );
  assert.match(scmOut, /sc\.exe failure LocalMCP-CLI-boot-preview reset= 86400 actions= restart\/5000\/restart\/5000\/restart\/10000/);
  assert.match(scmOut, /sc\.exe failureflag LocalMCP-CLI-boot-preview 1/);
  assert.match(scmOut, /SCM-registered wrapper service/i);

  const blocked = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psScript, "-Action", "install", "-Profile", "stable", "-DryRun"],
    { encoding: "utf8", windowsHide: true }
  );
  assert.notEqual(blocked.status, 0);
  assert.match(`${blocked.stdout}\n${blocked.stderr}`, /reserved/i);
});

test("buildWindowsLauncherScript emits ELECTRON_RUN_AS_NODE=1 when electronAsNode is enabled", () => {
  const script = buildWindowsLauncherScript({
    nodePath: "C:\\LocalMCP\\LocalMCP.exe",
    entryPath: "C:\\LocalMCP\\resources\\app\\bin\\cli.js",
    profileHome: "C:\\Users\\alice\\.local-mcp\\profiles\\desktop-prelogin",
    profile: "desktop-prelogin",
    electronAsNode: true,
  });
  assert.ok(script.includes('set "ELECTRON_RUN_AS_NODE=1"'));
});

test("buildPreloginCliConfig reuses public tunnel and never emits tunnel=local read-only shell", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-prelogin-cfg-"));
  try {
    const localCfg = buildPreloginCliConfig(
      {
        connectionMode: "local",
        tunnelProvider: "local",
        allowedRoots: [tmp],
        preferredLocalPort: 28888,
        persistedSecretKey: "secret-key-123456",
        permissions: {},
      },
      { userHome: tmp }
    );
    assert.equal(localCfg.tunnel, "auto");
    assert.equal(localCfg.mode, "full");
    assert.equal(localCfg.daemon, false);
    assert.equal(localCfg.port, 28888);
    assert.equal(localCfg.secretKey, "secret-key-123456");
    assert.equal(localCfg.root, tmp);

    const frpCfg = buildPreloginCliConfig(
      {
        connectionMode: "tunnel",
        tunnelProvider: "frp_custom",
        frpServerAddr: "frp.example.com",
        frpServerPort: 7000,
        frpAuthToken: "tok",
        frpCustomDomain: "mcp.example.com",
        allowedRoots: [tmp],
      },
      { userHome: tmp }
    );
    assert.equal(frpCfg.tunnel, "frp_custom");
    assert.equal(frpCfg.frpServer, "frp.example.com");
    assert.equal(frpCfg.frpDomain, "mcp.example.com");

    // Tokenless cloudflare_auth falls back cleanly to configured FRP instead of crashing.
    const cfFallbackCfg = buildPreloginCliConfig(
      {
        connectionMode: "tunnel",
        tunnelProvider: "cloudflare_auth",
        cfAuthHostname: "cf.example.com",
        frpServerAddr: "frp.example.com",
        frpCustomDomain: "mcp.example.com",
        allowedRoots: [tmp],
      },
      { userHome: tmp }
    );
    assert.equal(cfFallbackCfg.tunnel, "frp_custom");

    const writeOnlyCfg = buildPreloginCliConfig(
      { permissions: { allowWrites: true, allowShell: false } },
      { userHome: tmp }
    );
    assert.equal(writeOnlyCfg.mode, "write");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("install/query/uninstallWindowsPreloginTunnel prefers SCM service, falls back to ONSTART task, and handles UAC cancel", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-prelogin-svc-"));
  try {
    // 1. Service priority when SCM service already exists
    const svcCalls = [];
    const svcExec = (bin, args) => {
      svcCalls.push([bin, ...args]);
      if (bin === "sc.exe" && args[0] === "query") return "SERVICE_NAME: LocalMCP-CLI-desktop-prelogin\nSTATE: 4 RUNNING";
      return "";
    };
    const svcRes = await installWindowsPreloginTunnel({
      profile: DESKTOP_PRELOGIN_PROFILE,
      profileHome: tmp,
      userHome: tmp,
      cliConfig: buildPreloginCliConfig({ tunnelProvider: "cloudflare_quick", persistedSecretKey: "abc1234567" }, { userHome: tmp }),
      platform: "win32",
      execFn: svcExec,
    });
    assert.equal(svcRes.ok, true);
    assert.equal(svcRes.backend, "service");
    assert.equal(svcRes.state, "ready");
    assert.ok(svcCalls.some((c) => c[0] === "sc.exe" && c[1] === "failure"));
    assert.ok(svcCalls.some((c) => c[0] === "sc.exe" && c[1] === "failureflag" && c[3] === "1"));

    const statusSvc = queryWindowsPreloginStatus({
      profile: DESKTOP_PRELOGIN_PROFILE,
      launchAtStartup: true,
      platform: "win32",
      execFn: svcExec,
    });
    assert.equal(statusSvc.state, "ready");
    assert.equal(statusSvc.backend, "service");

    // 2. Fallback to SYSTEM ONSTART task when no SCM service
    const taskCalls = [];
    const taskExec = (bin, args) => {
      taskCalls.push([bin, ...args]);
      if (bin === "sc.exe" && args[0] === "query") throw Object.assign(new Error("1060 not found"), { status: 1060 });
      return "SUCCESS";
    };
    const taskRes = await installWindowsPreloginTunnel({
      profile: DESKTOP_PRELOGIN_PROFILE,
      profileHome: tmp,
      userHome: tmp,
      platform: "win32",
      execFn: taskExec,
    });
    assert.equal(taskRes.ok, true);
    assert.equal(taskRes.backend, "task");
    assert.equal(taskRes.state, "ready");
    assert.ok(taskCalls.some((c) => c[0] === "schtasks" && c[1] === "/Create" && c[3] === DESKTOP_PRELOGIN_TASK_NAME));

    // 3. Access denied without elevate -> login-only fallback
    const deniedExec = (bin, args) => {
      if (bin === "sc.exe" && args[0] === "query") throw Object.assign(new Error("1060"), { status: 1060 });
      throw Object.assign(new Error("ERROR: Access is denied."), { status: 1, stderr: "Access is denied." });
    };
    const deniedRes = await installWindowsPreloginTunnel({
      profile: DESKTOP_PRELOGIN_PROFILE,
      profileHome: tmp,
      userHome: tmp,
      platform: "win32",
      elevate: false,
      execFn: deniedExec,
    });
    assert.equal(deniedRes.ok, false);
    assert.equal(deniedRes.state, "login-only");
    assert.equal(deniedRes.needsElevation, true);

    // 4. UAC cancel with elevate=true -> canceled=true, login-only
    const cancelExec = (bin, args) => {
      if (bin === "sc.exe" && args[0] === "query") throw Object.assign(new Error("1060"), { status: 1060 });
      if (bin === "schtasks") throw Object.assign(new Error("Access is denied."), { status: 1, stderr: "Access is denied." });
      if (bin === "powershell.exe") throw Object.assign(new Error("The operation was canceled by the user."), { status: 1223 });
      return "";
    };
    const cancelRes = await installWindowsPreloginTunnel({
      profile: DESKTOP_PRELOGIN_PROFILE,
      profileHome: tmp,
      userHome: tmp,
      platform: "win32",
      elevate: true,
      execFn: cancelExec,
    });
    assert.equal(cancelRes.ok, false);
    assert.equal(cancelRes.canceled, true);
    assert.equal(cancelRes.state, "login-only");
    assert.equal(cancelRes.needsElevation, true);

    // 5. Uninstall refuses reserved names and removes managed files
    assert.throws(
      () => uninstallWindowsPreloginTunnel({ profile: "stable", profileHome: tmp, platform: "win32", execFn: taskExec }),
      /reserved/i
    );
    const unRes = uninstallWindowsPreloginTunnel({
      profile: DESKTOP_PRELOGIN_PROFILE,
      profileHome: tmp,
      platform: "win32",
      execFn: taskExec,
    });
    assert.equal(unRes.ok, true);
    assert.equal(unRes.state, "idle");
    assert.equal(fs.existsSync(path.join(tmp, "run-service.cmd")), false);
    assert.equal(fs.existsSync(path.join(tmp, "localmcp-service-task.xml")), false);

    // Elevated script properly quotes arguments
    const psBody = buildElevatedPowerShellScript([["schtasks", ["/Create", "/TN", "LocalMCP-CLI-desktop-prelogin", "/F"]]]);
    assert.match(psBody, /& 'schtasks' @\('\/Create', '\/TN', 'LocalMCP-CLI-desktop-prelogin', '\/F'\)/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("findAttachableHeadlessCandidate prioritizes desktop-prelogin and RuntimeManager attaches without spawning or killing it", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-attach-"));
  const preloginDir = path.join(tmp, "profiles", "desktop-prelogin");
  const otherDir = path.join(tmp, "profiles", "other-cli");
  fs.mkdirSync(preloginDir, { recursive: true });
  fs.mkdirSync(otherDir, { recursive: true });
  fs.writeFileSync(
    path.join(preloginDir, "cli.pid.json"),
    JSON.stringify({ pid: 22222, port: 36111, key: "prelogin-secret-key", provider: "cloudflare_quick", url: "https://prelogin.trycloudflare.com/mcp?secret-key=prelogin-secret-key" }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(otherDir, "cli.pid.json"),
    JSON.stringify({ pid: 11111, port: 36000, key: "other-secret-key", provider: "tunnl_gg", url: "https://other.tunnl.gg/mcp?secret-key=other-secret-key" }),
    "utf8"
  );
  try {
    const candidate = await findAttachableHeadlessCandidate({
      coordDir: tmp,
      selfPid: 99999,
      selfDataDir: path.join(tmp, "desktop"),
      preferredDataDirs: [preloginDir],
      listLiveFn: () => [
        { pid: 11111, port: 36000, mode: "cli", instanceId: "cli:other", dataDir: otherDir, provider: "tunnl_gg", publicOrigin: "https://other.tunnl.gg" },
        { pid: 22222, port: 36111, mode: "cli", instanceId: "cli:desktop-prelogin", dataDir: preloginDir, provider: "cloudflare_quick", publicOrigin: "https://prelogin.trycloudflare.com" },
        { pid: 33333, port: 36222, mode: "cli", instanceId: "cli:local", dataDir: tmp, provider: "local", publicOrigin: "" },
      ],
      probeHealthFn: async (port) => ({ isLocalMcp: true, deviceId: `dev-${port}` }),
      probeAdminStateFn: async (port, secret) => ({ ok: port === 36111 && secret === "prelogin-secret-key", data: { deviceId: "dev-prelogin" } }),
    });
    assert.ok(candidate);
    assert.equal(candidate.port, 36111);
    assert.equal(candidate.secret, "prelogin-secret-key");
    assert.equal(candidate.publicOrigin, "https://prelogin.trycloudflare.com");

    // Verify RuntimeManager.tryAttachHeadlessInstance sets connected state and detaches without killing.
    const fakeRm = Object.create(RuntimeManager.prototype);
    fakeRm.phase = "idle";
    fakeRm.attachedHeadless = null;
    fakeRm.coordDir = tmp;
    fakeRm.dataDir = path.join(tmp, "desktop");
    fakeRm.settings = { connectionMode: "local", persistedSecretKey: "" };
    fakeRm.backendChild = null;
    fakeRm.tunnelChild = null;
    fakeRm.trackedTunnelChildren = new Set();
    fakeRm.ensureBackendSse = () => {};
    fakeRm.stopBackendSse = () => {};
    fakeRm.stopTunnelWatchdog = () => {};
    fakeRm._wakeTailscaleRecheckWaiters = () => {};
    fakeRm.killTunnelOnly = async () => {};
    fakeRm._terminateChildInstance = async () => { throw new Error("must not terminate attached headless"); };
    fakeRm.stopIdleWorkbench = async () => {};
    fakeRm.resetTailscaleStateForUi = () => {};
    fakeRm.clearErrorRecovery = () => {};
    fakeRm.writeAppLog = () => {};
    fakeRm.emitState = () => {};
    fakeRm.getSnapshot = () => ({
      phase: fakeRm.phase,
      port: fakeRm.sessionPort,
      publicOrigin: fakeRm.publicOrigin,
      effectiveLocalMode: fakeRm.isSessionLocalMode(),
      attachedHeadless: fakeRm.attachedHeadless,
    });

    const attachRes = await fakeRm.tryAttachHeadlessInstance({
      preferredDataDirs: [preloginDir],
      listLiveFn: () => [
        { pid: 22222, port: 36111, mode: "cli", instanceId: "cli:desktop-prelogin", dataDir: preloginDir, provider: "cloudflare_quick", publicOrigin: "https://prelogin.trycloudflare.com" },
      ],
      probeHealthFn: async () => ({ isLocalMcp: true, deviceId: "dev-prelogin" }),
      probeAdminStateFn: async () => ({ ok: true, data: { deviceId: "dev-prelogin" } }),
    });
    assert.equal(attachRes.attached, true);
    assert.equal(attachRes.snapshot.phase, "connected");
    assert.equal(attachRes.snapshot.effectiveLocalMode, false);
    assert.equal(attachRes.snapshot.attachedHeadless.port, 36111);

    const stopSnap = await fakeRm.stopSession();
    assert.equal(stopSnap.phase, "idle");
    assert.equal(stopSnap.attachedHeadless, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Issue #95 startup copy parity, non-optimistic 3-state UI, and master-slave IPC wiring", () => {
  assert.equal(UI_LOCALES.zh.desktop.settings.launchAtStartupLabel, "开机自动启动");
  assert.equal(UI_LOCALES.zh.desktop.settings.autoConnectLabel, "启动时自动连接");
  assert.equal(UI_LOCALES.zh.desktop.settings.preloginStatusReady, "开机启动已生效");
  assert.equal(UI_LOCALES.zh.desktop.settings.preloginStatusConfiguring, "正在授权…");
  assert.equal(UI_LOCALES.zh.desktop.settings.preloginStatusLoginOnly, "授权开机启动");

  for (const loc of SUPPORTED_UI_LOCALES) {
    const s = UI_LOCALES[loc].desktop.settings;
    for (const key of [
      "launchAtStartupLabel",
      "autoConnectLabel",
      "preloginStatusReady",
      "preloginStatusConfiguring",
      "preloginStatusLoginOnly",
      "preloginElevateFailedToast",
      "preloginUninstallFailedToast",
    ]) {
      assert.equal(typeof s[key], "string", `${loc}.${key} missing`);
      assert.ok(s[key].trim().length > 0, `${loc}.${key} empty`);
    }
  }

  const appSrc = fs.readFileSync(path.resolve("desktop/renderer-src/App.jsx"), "utf8");
  assert.match(appSrc, /api\.invoke\("setLaunchAtStartup",\s*\{\s*enabled:\s*Boolean\(checked\),\s*elevate:\s*true,\s*\}\)/);
  assert.match(appSrc, /api\.invoke\("elevatePreloginStartup"\)/);
  assert.match(appSrc, /data-prelogin-status="configuring"/);
  assert.match(appSrc, /data-prelogin-status="ready"/);
  assert.match(appSrc, /state\.settings\.launchAtStartup && ps\.supported !== false && ps\.state === "login-only"/);
  assert.match(appSrc, /<Button[\s\S]{0,240}data-prelogin-status="login-only"/);
  assert.match(appSrc, /checked && res && !res\.ok && !res\.skipped/);
  assert.match(appSrc, /disabled=\{preloginBusy\}/);

  const mainSrc = fs.readFileSync(path.resolve("desktop/main.cjs"), "utf8");
  assert.match(mainSrc, /case "setLaunchAtStartup":/);
  assert.match(mainSrc, /case "elevatePreloginStartup":/);
  assert.match(mainSrc, /launchAtStartup: true,\s*autoConnect: true,/);
  assert.match(mainSrc, /await uninstallPreloginTunnelAsync\(/);
  assert.match(mainSrc, /await installPreloginTunnel\(/);
  assert.match(mainSrc, /if \(!unRes\.ok\)/);
  assert.match(mainSrc, /await this\.runtime\.tryAttachHeadlessInstance\(\)/);
});

test("Issue #95 Windows GBK stderr decoding, elevation path quoting, and safe uninstall guards", async () => {
  const gbkAccessDenied = Buffer.from("b4edcef33a20bedcbef8b7c3cecacaa1a30d0a", "hex");
  const gbkNotFound = Buffer.from("b4edcef33a20cfb5cdb3d5d2b2bbb5bdd6b8b6a8b5c4cec4bcfea1a30d0a", "hex");
  assert.match(decodeWindowsBuffer(gbkAccessDenied), /拒绝访问/);
  assert.match(decodeWindowsBuffer(gbkNotFound), /找不到指定的文件/);

  const accessDeniedErr = { status: 1, stderr: gbkAccessDenied, stdout: Buffer.alloc(0), message: "failed" };
  assert.equal(isAccessDeniedError(accessDeniedErr), true);
  assert.equal(isNotFoundError(accessDeniedErr), false);

  const notFoundErr = { status: 1, stderr: gbkNotFound, stdout: Buffer.alloc(0), message: "failed" };
  assert.equal(isAccessDeniedError(notFoundErr), false);
  assert.equal(isNotFoundError(notFoundErr), true);

  // Unelevated query of a registered SYSTEM task returns GBK Access Denied; must report ready (not login-only).
  const statusProtected = queryWindowsPreloginStatus({
    profile: DESKTOP_PRELOGIN_PROFILE,
    launchAtStartup: true,
    platform: "win32",
    execFn: (bin, args) => {
      if (bin === "sc.exe" && args[0] === "query") throw Object.assign(new Error("1060"), { status: 1060 });
      if (bin === "schtasks" && args[0] === "/Query") throw accessDeniedErr;
      return "";
    },
  });
  assert.equal(statusProtected.state, "ready");
  assert.equal(statusProtected.backend, "task");
  assert.equal(statusProtected.needsElevation, false);

  const launcherWithSpaces = buildElevatedLauncherCommand("C:\\Users\\John Doe\\.local-mcp\\run.ps1");
  assert.match(launcherWithSpaces, /'-File','\"C:\\Users\\John Doe\\\.local-mcp\\run\.ps1\"'/);
  assert.match(launcherWithSpaces, /InnerException\.NativeErrorCode/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-elev-guard-"));
  try {
    // 1. Direct elevation when process is known Medium IL (isElevated=false) and elevate=true
    const elevCalls = [];
    const directElevExec = (bin, args) => {
      elevCalls.push([bin, ...args]);
      if (bin === "sc.exe" && args[0] === "query") throw Object.assign(new Error("1060"), { status: 1060 });
      if (bin === "powershell.exe") return "";
      throw new Error(`Unexpected direct call: ${bin} ${args.join(" ")}`);
    };
    const directElevRes = await installWindowsPreloginTunnel({
      profile: DESKTOP_PRELOGIN_PROFILE,
      profileHome: tmp,
      userHome: tmp,
      platform: "win32",
      elevate: true,
      isElevated: false,
      execFn: directElevExec,
    });
    assert.equal(directElevRes.ok, true);
    assert.equal(directElevRes.backend, "task");
    assert.equal(elevCalls.some((c) => c[0] === "powershell.exe"), true);
    assert.equal(elevCalls.some((c) => c[0] === "schtasks"), false);

    // 2. Uninstall with Access Denied and elevate=false keeps script/xml intact and returns ok=false
    const scriptPath = path.join(tmp, "run-service.cmd");
    const xmlPath = path.join(tmp, "localmcp-service-task.xml");
    assert.equal(fs.existsSync(scriptPath), true);
    assert.equal(fs.existsSync(xmlPath), true);

    const deniedUninstallExec = (bin, args) => {
      if (bin === "sc.exe" && args[0] === "query") throw Object.assign(new Error("1060"), { status: 1060 });
      if (bin === "schtasks" && args[0] === "/Delete") {
        throw Object.assign(new Error("failed"), { status: 1, stderr: gbkAccessDenied });
      }
      return "";
    };
    const noElevUn = uninstallWindowsPreloginTunnel({
      profile: DESKTOP_PRELOGIN_PROFILE,
      profileHome: tmp,
      platform: "win32",
      elevate: false,
      isElevated: null,
      execFn: deniedUninstallExec,
    });
    assert.equal(noElevUn.ok, false);
    assert.equal(noElevUn.needsElevation, true);
    assert.equal(noElevUn.state, "ready");
    assert.equal(fs.existsSync(scriptPath), true);
    assert.equal(fs.existsSync(xmlPath), true);

    // 3. Uninstall async with UAC cancel keeps script/xml intact and marks canceled=true
    const cancelUn = await uninstallWindowsPreloginTunnelAsync({
      profile: DESKTOP_PRELOGIN_PROFILE,
      profileHome: tmp,
      platform: "win32",
      elevate: true,
      isElevated: false,
      execFn: (bin, args) => {
        if (bin === "sc.exe" && args[0] === "query") throw Object.assign(new Error("1060"), { status: 1060 });
        if (bin === "schtasks" && args[0] === "/Query") return "SUCCESS";
        if (bin === "powershell.exe") throw Object.assign(new Error("canceled"), { status: 1223 });
        return "";
      },
    });
    assert.equal(cancelUn.ok, false);
    assert.equal(cancelUn.canceled, true);
    assert.equal(cancelUn.needsElevation, true);
    assert.equal(cancelUn.state, "ready");
    assert.equal(fs.existsSync(scriptPath), true);
    assert.equal(fs.existsSync(xmlPath), true);

    // 4. Uninstall when task is truly absent skips elevation and cleans local files
    let psCalled = false;
    const absentUn = await uninstallWindowsPreloginTunnelAsync({
      profile: DESKTOP_PRELOGIN_PROFILE,
      profileHome: tmp,
      platform: "win32",
      elevate: true,
      isElevated: false,
      execFn: (bin, args) => {
        if (bin === "sc.exe" && args[0] === "query") throw Object.assign(new Error("1060"), { status: 1060 });
        if (bin === "schtasks" && args[0] === "/Query") {
          throw Object.assign(new Error("not found"), { status: 1, stderr: gbkNotFound });
        }
        if (bin === "powershell.exe") {
          psCalled = true;
          return "";
        }
        return "";
      },
    });
    assert.equal(absentUn.ok, true);
    assert.equal(psCalled, false);
    assert.equal(fs.existsSync(scriptPath), false);
    assert.equal(fs.existsSync(xmlPath), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Issue #95 macOS LaunchDaemon and Linux system systemd pre-login elevation, status, cancel, and uninstall guards", async () => {
  assert.equal(isPreloginSystemSupported("win32"), true);
  assert.equal(isPreloginSystemSupported("darwin"), true);
  assert.equal(isPreloginSystemSupported("linux"), true);
  assert.equal(isPreloginSystemSupported("freebsd"), false);

  assert.equal(isElevationCanceledError({ status: 1, stderr: "execution error: User canceled. (-128)" }), true);
  assert.equal(isElevationCanceledError({ status: 126, stderr: "Request dismissed" }), true);
  assert.equal(isElevationCanceledError({ status: 1, stderr: "Permission denied" }), false);

  assert.equal(resolveMacLaunchDaemonLabel("desktop-prelogin"), "com.localmcp.prelogin.desktop-prelogin");
  assert.equal(resolveLinuxSystemdUnitName("desktop-prelogin"), "localmcp-prelogin-desktop-prelogin.service");

  const osa = buildMacOsascriptElevationCommand("/Users/John O'Brien/.local-mcp/run.sh");
  assert.equal(
    osa,
    `do shell script "/bin/sh '/Users/John O'\\\\''Brien/.local-mcp/run.sh'" with administrator privileges`
  );
  assert.deepEqual(buildPosixElevationInvocation("linux", "/tmp/a b.sh"), ["pkexec", ["/bin/sh", "/tmp/a b.sh"]]);

  const shScript = buildPosixLauncherScript({
    nodePath: "/Applications/LocalMCP.app/Contents/MacOS/LocalMCP",
    entryPath: "/Applications/LocalMCP.app/Contents/Resources/app/bin/cli.js",
    userHome: "/Users/alice",
    profileHome: "/Users/alice/.local-mcp/profiles/desktop-prelogin",
    profile: "desktop-prelogin",
    lang: "zh",
    electronAsNode: true,
  });
  assert.match(shScript, /^#!\/bin\/sh/);
  assert.match(shScript, /# Managed by localmcp-cli/);
  assert.match(shScript, /ELECTRON_RUN_AS_NODE=1/);
  assert.match(shScript, /ALLOW_GUI=0/);

  const plist = buildMacLaunchDaemonPlist({
    label: "com.localmcp.prelogin.desktop-prelogin",
    scriptPath: "/Users/alice/.local-mcp/profiles/desktop-prelogin/run-service.sh",
    workingDir: "/Users/alice/.local-mcp/profiles/desktop-prelogin",
    logPath: "/Users/alice/.local-mcp/profiles/desktop-prelogin/service.log",
    userHome: "/Users/alice",
    userName: "alice",
    electronAsNode: true,
  });
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(plist, /<key>KeepAlive<\/key>\s*<true\/>/);
  assert.match(plist, /<key>UserName<\/key>\s*<string>alice<\/string>/);
  assert.match(plist, /<key>ELECTRON_RUN_AS_NODE<\/key>\s*<string>1<\/string>/);

  const unit = buildLinuxSystemdUnit({
    profile: "desktop-prelogin",
    scriptPath: "/home/alice/.local-mcp/profiles/desktop-prelogin/run-service.sh",
    workingDir: "/home/alice/.local-mcp/profiles/desktop-prelogin",
    userHome: "/home/alice",
    userName: "alice",
    electronAsNode: true,
  });
  assert.match(unit, /# Managed by localmcp-cli/);
  assert.match(unit, /WantedBy=multi-user\.target/);
  assert.match(unit, /User=alice/);
  assert.match(unit, /Restart=always/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-posix-prelogin-"));
  try {
    // macOS LaunchDaemon install -> status ready -> cancel uninstall keeps files -> elevated uninstall cleans up
    const macPlist = path.join(tmp, "com.localmcp.prelogin.mac-test.plist");
    const macHome = path.join(tmp, "mac-home");
    const macCalls = [];
    const macOkExec = (bin, args) => {
      macCalls.push([bin, ...args]);
      if (bin === "osascript") {
        // Simulate elevated install copying staged plist to macPlist
        fs.copyFileSync(path.join(macHome, "com.localmcp.prelogin.mac-test.plist"), macPlist);
      }
      return "";
    };
    const macInstall = await installMacPreloginTunnel({
      profile: "mac-test",
      profileHome: macHome,
      userHome: tmp,
      userName: "alice",
      plistPath: macPlist,
      elevate: true,
      isElevated: false,
      execFn: macOkExec,
    });
    assert.equal(macInstall.ok, true);
    assert.equal(macInstall.backend, "launchd");
    assert.equal(macInstall.state, "ready");
    assert.equal(macCalls[0][0], "osascript");
    assert.match(macCalls[0][2], /with administrator privileges/);
    assert.equal(queryMacPreloginStatus({ profile: "mac-test", plistPath: macPlist, launchAtStartup: true }).state, "ready");
    assert.equal(queryPreloginStatus({ platform: "darwin", profile: "mac-test", plistPath: macPlist, launchAtStartup: true }).backend, "launchd");

    const macCancelUn = await uninstallMacPreloginTunnelAsync({
      profile: "mac-test",
      profileHome: macHome,
      plistPath: macPlist,
      elevate: true,
      isElevated: false,
      execFn: (bin) => {
        if (bin === "osascript") throw Object.assign(new Error("User canceled. (-128)"), { status: 1, stderr: "User canceled. (-128)" });
        return "";
      },
    });
    assert.equal(macCancelUn.ok, false);
    assert.equal(macCancelUn.canceled, true);
    assert.equal(macCancelUn.state, "ready");
    assert.equal(fs.existsSync(macPlist), true);
    assert.equal(fs.existsSync(path.join(macHome, "run-service.sh")), true);

    const macUn = await uninstallMacPreloginTunnelAsync({
      profile: "mac-test",
      profileHome: macHome,
      plistPath: macPlist,
      elevate: true,
      isElevated: false,
      execFn: (bin) => {
        if (bin === "osascript") fs.rmSync(macPlist, { force: true });
        return "";
      },
    });
    assert.equal(macUn.ok, true);
    assert.equal(macUn.state, "idle");
    assert.equal(fs.existsSync(path.join(macHome, "run-service.sh")), false);

    // Refuse overwriting unmanaged LaunchDaemon plist
    fs.writeFileSync(macPlist, "<plist><dict><key>Label</key><string>com.other.daemon</string></dict></plist>", "utf8");
    const macRefuse = await installMacPreloginTunnel({
      profile: "mac-test",
      profileHome: macHome,
      userHome: tmp,
      plistPath: macPlist,
      elevate: true,
      isElevated: false,
      execFn: macOkExec,
    });
    assert.equal(macRefuse.ok, false);
    assert.match(macRefuse.error, /unmanaged/i);

    // Linux system systemd install (with APPIMAGE override) -> status ready -> pkexec 126 cancel -> uninstall
    const linuxUnit = path.join(tmp, "localmcp-prelogin-linux-test.service");
    const linuxHome = path.join(tmp, "linux-home");
    const linuxCalls = [];
    const linuxInstall = await installLinuxPreloginTunnel({
      profile: "linux-test",
      profileHome: linuxHome,
      userHome: tmp,
      userName: "alice",
      unitPath: linuxUnit,
      env: { APPIMAGE: "/opt/LocalMCP.AppImage" },
      elevate: true,
      isElevated: false,
      execFn: (bin, args) => {
        linuxCalls.push([bin, ...args]);
        if (bin === "pkexec") {
          fs.copyFileSync(path.join(linuxHome, "localmcp-prelogin-linux-test.service"), linuxUnit);
        }
        return "";
      },
    });
    assert.equal(linuxInstall.ok, true);
    assert.equal(linuxInstall.backend, "systemd");
    assert.equal(linuxInstall.state, "ready");
    assert.equal(linuxCalls[0][0], "pkexec");
    assert.match(fs.readFileSync(path.join(linuxHome, "run-service.sh"), "utf8"), /\/opt\/LocalMCP\.AppImage/);
    assert.equal(queryLinuxPreloginStatus({ profile: "linux-test", unitPath: linuxUnit, launchAtStartup: true }).state, "ready");

    const linuxCancel = await uninstallLinuxPreloginTunnelAsync({
      profile: "linux-test",
      profileHome: linuxHome,
      unitPath: linuxUnit,
      elevate: true,
      isElevated: false,
      execFn: (bin) => {
        if (bin === "pkexec") throw Object.assign(new Error("dismissed"), { status: 126, stderr: "Error executing command as another user: Request dismissed" });
        return "";
      },
    });
    assert.equal(linuxCancel.ok, false);
    assert.equal(linuxCancel.canceled, true);
    assert.equal(linuxCancel.state, "ready");
    assert.equal(fs.existsSync(linuxUnit), true);

    const linuxUn = await uninstallLinuxPreloginTunnelAsync({
      profile: "linux-test",
      profileHome: linuxHome,
      unitPath: linuxUnit,
      elevate: true,
      isElevated: false,
      execFn: (bin) => {
        if (bin === "pkexec") fs.rmSync(linuxUnit, { force: true });
        return "";
      },
    });
    assert.equal(linuxUn.ok, true);
    assert.equal(linuxUn.state, "idle");
    assert.equal(fs.existsSync(path.join(linuxHome, "run-service.sh")), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("findAttachableHeadlessCandidate and RuntimeManager strictly exclude reserved hot-standby instances", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-reserved-guard-"));
  const stableDir = path.join(tmp, ".local-mcp-stable");
  const cliLatestDir = path.join(tmp, ".LOCAL-MCP-CLI-LATEST");
  const cleanDir = path.join(tmp, "profiles", "normal-cli");
  const pidReservedDir = path.join(tmp, "profiles", "disguised");
  fs.mkdirSync(stableDir, { recursive: true });
  fs.mkdirSync(cliLatestDir, { recursive: true });
  fs.mkdirSync(cleanDir, { recursive: true });
  fs.mkdirSync(pidReservedDir, { recursive: true });

  fs.writeFileSync(
    path.join(stableDir, "cli.pid.json"),
    JSON.stringify({ pid: 40001, port: 35039, key: "stable-secret-key", provider: "frp_custom" }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(cliLatestDir, "cli.pid.json"),
    JSON.stringify({ pid: 40002, port: 36555, key: "latest-secret-key", provider: "frp_custom" }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(cleanDir, "cli.pid.json"),
    JSON.stringify({ pid: 40003, port: 35040, key: "port35040-secret-key", provider: "cloudflare_quick" }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(pidReservedDir, "cli.pid.json"),
    JSON.stringify({ pid: 40009, port: 36999, key: "disguised-secret-key", profile: "4060-stable", provider: "frp_custom" }),
    "utf8"
  );

  try {
    const probedPorts = [];
    const reservedLiveList = [
      // Reserved port 35039
      { pid: 40001, port: 35039, mode: "cli", instanceId: "cli:custom", dataDir: cleanDir, provider: "frp_custom", publicOrigin: "https://a.example.com" },
      // Reserved port 35040
      { pid: 40003, port: 35040, mode: "cli", instanceId: "cli:custom2", dataDir: cleanDir, provider: "cloudflare_quick", publicOrigin: "https://b.example.com" },
      // Reserved dataDir (.local-mcp-stable)
      { pid: 40004, port: 36101, mode: "cli", instanceId: "cli:custom3", dataDir: stableDir, provider: "frp_custom", publicOrigin: "https://c.example.com" },
      // Reserved dataDir (.LOCAL-MCP-CLI-LATEST, case-insensitive)
      { pid: 40005, port: 36102, mode: "cli", instanceId: "cli:custom4", dataDir: cliLatestDir, provider: "frp_custom", publicOrigin: "https://d.example.com" },
      // Reserved instanceId matching RESERVED_PRELOGIN_NAMES / containing stable
      { pid: 40006, port: 36103, mode: "cli", instanceId: "LocalMCP-Stable-Watchdog", dataDir: cleanDir, provider: "frp_custom", publicOrigin: "https://e.example.com" },
      // Reserved instanceId containing cli-latest
      { pid: 40007, port: 36104, mode: "cli", instanceId: "cli:my-cli-latest-node", dataDir: cleanDir, provider: "frp_custom", publicOrigin: "https://f.example.com" },
      // Reserved profile containing 4060-stable
      { pid: 40008, port: 36105, mode: "cli", instanceId: "cli:backup", profile: "4060-stable", dataDir: cleanDir, provider: "frp_custom", publicOrigin: "https://g.example.com" },
      // Reserved profile matching RESERVED_PRELOGIN_NAMES
      { pid: 40010, port: 36106, mode: "cli", instanceId: "cli:other", profile: "localmcp-cli-stable", dataDir: cleanDir, provider: "frp_custom", publicOrigin: "https://h.example.com" },
      // Disguised candidate whose cli.pid.json carries reserved profile
      { pid: 40009, port: 36999, mode: "cli", instanceId: "cli:normal", dataDir: pidReservedDir, provider: "frp_custom", publicOrigin: "https://i.example.com" },
    ];

    const none = await findAttachableHeadlessCandidate({
      coordDir: tmp,
      selfPid: 99999,
      selfDataDir: path.join(tmp, "desktop"),
      preferredDataDirs: [stableDir, cliLatestDir],
      fallbackSecret: "fallback-secret-key",
      listLiveFn: () => reservedLiveList,
      probeHealthFn: async (port) => {
        probedPorts.push(port);
        return { isLocalMcp: true, deviceId: `dev-${port}` };
      },
      probeAdminStateFn: async () => ({ ok: true, data: { deviceId: "should-not-attach" } }),
    });
    assert.equal(none, null);
    // Only the disguised pid file candidate could reach health probe before cli.pid.json rejection;
    // all reserved port/dataDir/instanceId/profile entries must be filtered before any probe.
    assert.deepEqual(probedPorts, [36999]);

    for (const reservedName of RESERVED_PRELOGIN_NAMES) {
      assert.equal(isReservedHeadlessCandidate({ port: 36200, instanceId: reservedName }), true);
      assert.equal(isReservedHeadlessCandidate({ port: 36200, profile: reservedName }), true);
    }
    assert.equal(isReservedHeadlessCandidate({ port: 35039 }), true);
    assert.equal(isReservedHeadlessCandidate({ port: 35040 }), true);
    assert.equal(isReservedHeadlessCandidate({ port: 36200, dataDir: "C:\\Users\\alice\\.Local-Mcp-Stable\\data" }), true);
    assert.equal(isReservedHeadlessCandidate({ port: 36200, dataDir: "/home/alice/.local-mcp-cli-latest" }), true);
    assert.equal(isReservedHeadlessCandidate({ port: 36200, instanceId: "cli:desktop-prelogin", profile: "desktop-prelogin", dataDir: cleanDir }), false);

    // RuntimeManager.tryAttachHeadlessInstance also refuses reserved candidates
    const fakeRm = Object.create(RuntimeManager.prototype);
    fakeRm.phase = "idle";
    fakeRm.attachedHeadless = null;
    fakeRm.coordDir = tmp;
    fakeRm.dataDir = path.join(tmp, "desktop");
    fakeRm.settings = { connectionMode: "local", persistedSecretKey: "fallback-secret-key" };
    fakeRm.getSnapshot = () => ({ phase: fakeRm.phase, attachedHeadless: fakeRm.attachedHeadless });

    const rmAttach = await fakeRm.tryAttachHeadlessInstance({
      preferredDataDirs: [stableDir],
      listLiveFn: () => reservedLiveList,
      probeHealthFn: async () => ({ isLocalMcp: true }),
      probeAdminStateFn: async () => ({ ok: true, data: {} }),
    });
    assert.equal(rmAttach.attached, false);
    assert.equal(fakeRm.phase, "idle");
    assert.equal(fakeRm.attachedHeadless, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("writePreloginCliConfigFile tightens NTFS ACL via icacls on win32 and handles failures safely without crashing", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-acl-"));
  try {
    const cliConfig = {
      mode: "full",
      root: tmp,
      daemon: false,
      port: 28787,
      tunnel: "cloudflare_auth",
      secretKey: "super-secret-key",
      cfToken: "cf-tok-123",
      cfHostname: "mcp.example.com",
    };

    // 1. win32 happy path invokes icacls with /inheritance:r and grants SYSTEM + current user
    const calls = [];
    const okRes = writePreloginCliConfigFile({
      profileHome: tmp,
      cliConfig,
      platform: "win32",
      env: { USERDOMAIN: "MYPC", USERNAME: "alice" },
      execFn: (bin, args) => {
        calls.push({ bin, args });
        return "processed file: cli.json";
      },
    });
    assert.equal(okRes.path, path.join(tmp, "cli.json"));
    assert.equal(okRes.acl.attempted, true);
    assert.equal(okRes.acl.ok, true);
    assert.equal(okRes.acl.principal, "MYPC\\alice");
    assert.equal(okRes.acl.error, "");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].bin, "icacls");
    assert.deepEqual(calls[0].args, [
      path.join(tmp, "cli.json"),
      "/inheritance:r",
      "/grant:r",
      "*S-1-5-18:(F)",
      "/grant:r",
      "MYPC\\alice:(F)",
    ]);
    assert.deepEqual(JSON.parse(fs.readFileSync(okRes.path, "utf8")), cliConfig);

    // 2. win32 icacls failure does NOT throw, preserves written file, and is observable via return value + callbacks
    const warnings = [];
    let observedAcl = null;
    const failRes = writePreloginCliConfigFile({
      profileHome: tmp,
      cliConfig,
      platform: "win32",
      env: { USERDOMAIN: "MYPC", USERNAME: "alice" },
      execFn: () => {
        throw Object.assign(new Error("icacls failed"), { status: 5, stderr: "Access is denied." });
      },
      onAclResult: (acl) => {
        observedAcl = acl;
      },
      warnFn: (msg) => {
        warnings.push(msg);
      },
    });
    assert.equal(failRes.path, path.join(tmp, "cli.json"));
    assert.equal(failRes.acl.attempted, true);
    assert.equal(failRes.acl.ok, false);
    assert.match(failRes.acl.error, /Access is denied/i);
    assert.deepEqual(observedAcl, failRes.acl);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /NTFS ACL/i);

    // 3. non-win32 skips icacls cleanly
    let nonWinCalled = false;
    const linuxRes = writePreloginCliConfigFile({
      profileHome: tmp,
      cliConfig,
      platform: "linux",
      execFn: () => {
        nonWinCalled = true;
        return "";
      },
    });
    assert.equal(nonWinCalled, false);
    assert.equal(linuxRes.acl.attempted, false);
    assert.equal(linuxRes.acl.skipped, true);
    assert.equal(linuxRes.acl.ok, true);

    // 4. SYSTEM user avoids duplicate grant argument
    const sysCalls = [];
    const sysAcl = tightenWindowsFileAcl(path.join(tmp, "cli.json"), {
      platform: "win32",
      currentUser: "NT AUTHORITY\\SYSTEM",
      execFn: (bin, args) => {
        sysCalls.push({ bin, args });
        return "";
      },
    });
    assert.equal(sysAcl.ok, true);
    assert.deepEqual(sysCalls[0].args, [
      path.join(tmp, "cli.json"),
      "/inheritance:r",
      "/grant:r",
      "*S-1-5-18:(F)",
    ]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
