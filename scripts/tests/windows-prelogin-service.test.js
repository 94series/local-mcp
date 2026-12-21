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

    assert.throws(
      () => service("service install", t, { platform: "darwin", exec }),
      /systemd|Task Scheduler/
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
        'if (next === 1) { setTimeout(() => process.exit(1), 1500); }',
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
        healthyResetMs: 1000,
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
