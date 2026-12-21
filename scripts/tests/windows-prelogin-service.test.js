import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
import { resolveCliDesktopCapabilities } from "../../src/cli/runtime.js";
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
  assert.ok(script.includes(":run_loop"));
  assert.ok(script.includes("ping -n !PING_COUNT! 127.0.0.1 >nul"));
  assert.ok(script.includes("goto run_loop"));
  assert.ok(!script.includes("timeout /t"));
  assert.ok(script.includes('--resume --foreground --profile "boot" --lang zh'));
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
