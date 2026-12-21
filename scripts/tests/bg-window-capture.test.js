import test from "node:test";
import assert from "node:assert/strict";
import { execFile as execFileCb } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFile = promisify(execFileCb);
const require = createRequire(import.meta.url);
import { createToolRegistry } from "../../src/tools/registry.js";
import { captureLinuxScreenshot } from "../../src/tools/linux-desktop.js";
import { resolvePowerShellBinary } from "../../src/core/shell-resolve.js";
import {
  buildWin32BackgroundOpenScript,
  buildWin32WindowScreenshotScript,
  pickBestMatchingWindow,
  readPngDimensions,
} from "../../src/tools/window-capture.js";

function makeTinyPng(width = 320, height = 240) {
  const buf = Buffer.alloc(33, 0);
  // PNG signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR length (13) + "IHDR"
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, 16, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8; // bit depth
  buf[25] = 6; // RGBA
  return buf;
}

function makeMockConfig({ platform, dir }) {
  return {
    state: {
      platform,
      serverName: "localmcp-test",
      version: "0.2.11",
      cwd: dir,
      artifactDir: path.join(dir, "artifacts"),
      allowedRoots: [dir],
      allowScreenshot: true,
      allowOpen: true,
      allowShell: false,
      allowUnsafeShell: false,
      allowWrites: false,
      allowGui: true,
      allowAgents: false,
      commandTimeoutMs: 15000,
      maxCommandOutputChars: 16384,
      permissions: {
        ALLOW_READ: true,
        ALLOW_SCREENSHOT: true,
        ALLOW_OPEN: true,
        ALLOW_GUI: true,
        ALLOW_APPLESCRIPT: true,
      },
    },
    getCapabilities() {
      return {
        readOnly: false,
        allowScreenshot: true,
        allowOpen: true,
        allowGui: true,
        oauth: false,
      };
    },
    async resolveAllowedPath(target) {
      return path.resolve(dir, target);
    },
  };
}

function makeMockAuth() {
  return {
    requireReadAuth() {},
    requireControlAuth() {},
    requireCapability(cap, enabled) {
      if (!enabled) throw new Error(`Missing capability ${cap}`);
    },
  };
}

test("take_screenshot schema obeys 15800B limit, description gate, and Ajv validation across win32/darwin/linux", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lmcp-bgcap-schema-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  for (const platform of ["win32", "darwin", "linux"]) {
    const registry = createToolRegistry({
      config: {
        state: {
          platform,
          allowAgents: true,
          permissions: {
            ALLOW_READ: true,
            ALLOW_WRITES: true,
            ALLOW_WRITE: true,
            ALLOW_SHELL: true,
            ALLOW_EXEC: true,
            ALLOW_GUI: true,
            ALLOW_SCREEN: true,
            ALLOW_SCREENSHOT: true,
            ALLOW_OPEN: true,
            ALLOW_AGENT: true,
            ALLOW_AGENTS: true,
            ALLOW_APPLESCRIPT: true,
            ALLOW_BRIDGE: true,
          },
          allowedRoots: [],
        },
      },
      agentHub: {},
    });

    const descriptors = registry.descriptorsFor({ kind: "secret-key" });
    const totalBytes = Buffer.byteLength(JSON.stringify(descriptors), "utf8");
    assert.ok(totalBytes < 15800, `${platform} descriptorsFor=${totalBytes}B must stay < 15800B`);

    const ts = descriptors.find((d) => d.name === "computer");
    assert.ok(ts, `${platform} missing computer descriptor`);
    assert.equal(descriptors.some((d) => d.name === "take_screenshot"), false, `${platform} should hide take_screenshot`);
    assert.equal(ts.inputSchema.additionalProperties, false);
    assert.deepEqual(ts.inputSchema.properties.window_id, { type: "integer", minimum: 1 });
    assert.deepEqual(ts.inputSchema.properties.app, { type: "string", minLength: 1 });
    assert.ok(ts.description.length <= 140);
    assert.ok(ts.description.endsWith("."));
    assert.equal(ts.description.slice(0, -1).includes("."), false);
  }

  const registry = createToolRegistry({
    config: makeMockConfig({ platform: "win32", dir }),
    auth: makeMockAuth(),
    audit: { async record() {} },
    agentHub: {},
  });

  const badWindowId = await registry.callTool(
    { params: { name: "take_screenshot", arguments: { window_id: 0 } } },
    { kind: "secret-key" }
  );
  assert.equal(badWindowId.isError, true);

  const badApp = await registry.callTool(
    { params: { name: "take_screenshot", arguments: { app: "" } } },
    { kind: "secret-key" }
  );
  assert.equal(badApp.isError, true);

  const unknownField = await registry.callTool(
    { params: { name: "take_screenshot", arguments: { extra_field: true } } },
    { kind: "secret-key" }
  );
  assert.equal(unknownField.isError, true);

  const whitespaceApp = await registry.callTool(
    { params: { name: "take_screenshot", arguments: { app: "   " } } },
    { kind: "secret-key" }
  );
  assert.equal(whitespaceApp.isError, true);
  assert.match(whitespaceApp.content[0].text, /non-empty/i);
});

test("pickBestMatchingWindow prioritizes valid-area main windows and exact app matches", () => {
  assert.equal(
    pickBestMatchingWindow(
      [
        { window_id: 1, app_name: "Code", title: "tiny helper", width: 10, height: 10 },
        { window_id: 2, app_name: "Code", title: "editor main", width: 1280, height: 800 },
        { window_id: 3, app_name: "Chrome", title: "Code docs", width: 1440, height: 900 },
      ],
      "code"
    )?.window_id,
    2
  );

  assert.equal(
    pickBestMatchingWindow(
      [
        { window_id: 10, app_name: "Notes", title: "Quick Note", width: 300, height: 220, layer: 0 },
        { window_id: 11, app_name: "Notes", title: "Main Notes", width: 960, height: 700, layer: 0 },
        { window_id: 12, app_name: "Notes", title: "Overlay", width: 1600, height: 900, layer: 25 },
      ],
      "notes"
    )?.window_id,
    11
  );

  assert.equal(
    pickBestMatchingWindow(
      [
        { window_id: 20, app_name: "Weixin.exe", title: "微信", width: 900, height: 680 },
      ],
      "微信"
    )?.window_id,
    20
  );

  assert.equal(pickBestMatchingWindow([], "notepad"), null);
});

test("take_screenshot preserves fullscreen compatibility and routes macOS single-window capture cleanly", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lmcp-bgcap-mac-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const { createSystemTools } = await import("../../src/tools/system.js");
  const calls = [];
  const fakePng = makeTinyPng(640, 480);

  const execMock = async (bin, args) => {
    calls.push({ bin, args });
    if (bin === "screencapture") {
      const outPath = args[args.length - 1];
      await writeFile(outPath, fakePng);
      return { stdout: "", stderr: "" };
    }
    if (bin === "/usr/bin/osascript") {
      return {
        stdout: JSON.stringify([
          { window_id: 111, app_name: "TextEdit", title: "Mini", width: 20, height: 20, is_on_screen: true },
          { window_id: 222, app_name: "TextEdit", title: "Draft.txt", width: 820, height: 620, is_on_screen: true },
        ]),
        stderr: "",
      };
    }
    throw new Error(`Unexpected binary call: ${bin}`);
  };

  const tools = createSystemTools({
    config: makeMockConfig({ platform: "darwin", dir }),
    auth: makeMockAuth(),
    execFileFn: execMock,
  });
  const screenshotTool = tools.find((x) => x.name === "take_screenshot");

  // 1. Fullscreen backward-compatible mode
  const fullRes = await screenshotTool.handler({}, { authContext: { kind: "secret-key" } });
  assert.equal(calls[0].bin, "screencapture");
  assert.equal(calls[0].args[0], "-x");
  assert.equal(calls[0].args.length, 2);
  assert.deepEqual(fullRes.structuredContent, { mimeType: "image/png", bytes: fakePng.length });

  // 2. window_id mode + precedence over app
  calls.length = 0;
  const byIdRes = await screenshotTool.handler(
    { window_id: 777, app: "TextEdit" },
    { authContext: { kind: "secret-key" } }
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].bin, "screencapture");
  assert.deepEqual(calls[0].args.slice(0, 4), ["-x", "-o", "-l", "777"]);
  assert.deepEqual(byIdRes.structuredContent, {
    mimeType: "image/png",
    bytes: fakePng.length,
    window_id: 777,
    width: 640,
    height: 480,
  });

  // 3. app lookup via CoreGraphics + screencapture -x -o -l
  calls.length = 0;
  const byAppRes = await screenshotTool.handler({ app: "textedit" }, { authContext: { kind: "secret-key" } });
  assert.equal(calls[0].bin, "/usr/bin/osascript");
  assert.equal(calls[1].bin, "screencapture");
  assert.deepEqual(calls[1].args.slice(0, 4), ["-x", "-o", "-l", "222"]);
  assert.deepEqual(byAppRes.structuredContent, {
    mimeType: "image/png",
    bytes: fakePng.length,
    window_id: 222,
    title: "Draft.txt",
    app_name: "TextEdit",
    width: 820,
    height: 620,
  });

  // 4. Clear error when no macOS window matches app
  await assert.rejects(
    () => screenshotTool.handler({ app: "NoSuchMacApp" }, { authContext: { kind: "secret-key" } }),
    /No visible macOS window matched app/i
  );
});

test("take_screenshot Linux single-window capture supports X11 import/maim and rejects Wayland cleanly", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lmcp-bgcap-linux-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const fakePng = makeTinyPng(1024, 768);
  const outFile = path.join(dir, "win.png");
  const wmctrlSample = [
    "0x01a00003  0 1200 10   20   1024 768  Navigator.firefox host Main Browser",
    "0x01a00004  0 1200 10   20   120  80   Popup.firefox host Mini Tooltip",
  ].join("\n");

  const calls = [];
  const resByApp = await captureLinuxScreenshot(outFile, {
    env: { DISPLAY: ":0", XDG_SESSION_TYPE: "x11", LOCALMCP_LINUX_DESKTOP: "x11" },
    app: "firefox",
    execFn: async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "wmctrl") return { stdout: wmctrlSample, stderr: "" };
      if (cmd === "import") {
        await writeFile(args[args.length - 1], fakePng);
        return { stdout: "", stderr: "" };
      }
      throw Object.assign(new Error(`missing ${cmd}`), { code: "ENOENT" });
    },
  });
  assert.equal(resByApp.tool, "import");
  assert.equal(resByApp.window_id, 0x01a00003);
  assert.equal(resByApp.app_name, "firefox");
  assert.equal(resByApp.title, "Main Browser");
  assert.equal(resByApp.width, 1024);
  assert.equal(resByApp.height, 768);
  assert.deepEqual(calls.find((c) => c.cmd === "import")?.args.slice(0, 2), ["-window", "0x01a00003"]);

  // Fallback to maim -i when import is ENOENT
  const outFileMaim = path.join(dir, "win-maim.png");
  const resByIdMaim = await captureLinuxScreenshot(outFileMaim, {
    env: { DISPLAY: ":0", XDG_SESSION_TYPE: "x11", LOCALMCP_LINUX_DESKTOP: "x11" },
    windowId: 0x01a00003,
    execFn: async (cmd, args) => {
      if (cmd === "wmctrl") return { stdout: wmctrlSample, stderr: "" };
      if (cmd === "import") throw Object.assign(new Error("import not found"), { code: "ENOENT" });
      if (cmd === "maim") {
        assert.deepEqual(args.slice(0, 2), ["-i", String(0x01a00003)]);
        await writeFile(args[args.length - 1], fakePng);
        return { stdout: "", stderr: "" };
      }
      throw Object.assign(new Error(`missing ${cmd}`), { code: "ENOENT" });
    },
  });
  assert.equal(resByIdMaim.tool, "maim");
  assert.equal(resByIdMaim.window_id, 0x01a00003);

  // Wayland single-window capture rejects cleanly with actionable guidance
  await assert.rejects(
    () =>
      captureLinuxScreenshot(outFile, {
        env: { WAYLAND_DISPLAY: "wayland-0", XDG_SESSION_TYPE: "wayland", LOCALMCP_LINUX_DESKTOP: "1" },
        windowId: 123,
        execFn: async () => ({ stdout: "", stderr: "" }),
      }),
    /only supported on Linux X11/i
  );

  // Missing X11 window match throws clear error
  await assert.rejects(
    () =>
      captureLinuxScreenshot(outFile, {
        env: { DISPLAY: ":0", XDG_SESSION_TYPE: "x11", LOCALMCP_LINUX_DESKTOP: "x11" },
        app: "missing-app",
        execFn: async (cmd) => {
          if (cmd === "wmctrl") return { stdout: wmctrlSample, stderr: "" };
          throw Object.assign(new Error("missing"), { code: "ENOENT" });
        },
      }),
    /No visible X11 window matched app/i
  );

  // End-to-end take_screenshot tool routing on Linux X11 with real DISPLAY env
  const { createSystemTools } = await import("../../src/tools/system.js");
  const linuxSysTools = createSystemTools({
    config: makeMockConfig({ platform: "linux", dir }),
    auth: makeMockAuth(),
    execFileFn: async (cmd, args) => {
      if (cmd === "systemctl") throw Object.assign(new Error("no systemd"), { code: "ENOENT" });
      if (cmd === "wmctrl") return { stdout: wmctrlSample, stderr: "" };
      if (cmd === "import") {
        await writeFile(args[args.length - 1], fakePng);
        return { stdout: "", stderr: "" };
      }
      throw Object.assign(new Error(`missing ${cmd}`), { code: "ENOENT" });
    },
  });
  const prevDisplay = process.env.DISPLAY;
  const prevWayland = process.env.WAYLAND_DISPLAY;
  const prevMode = process.env.LOCALMCP_LINUX_DESKTOP;
  try {
    process.env.DISPLAY = ":0";
    delete process.env.WAYLAND_DISPLAY;
    process.env.LOCALMCP_LINUX_DESKTOP = "x11";
    const linuxRes = await linuxSysTools
      .find((x) => x.name === "take_screenshot")
      .handler({ app: "firefox" }, { authContext: { kind: "secret-key" } });
    assert.deepEqual(linuxRes.structuredContent, {
      mimeType: "image/png",
      bytes: fakePng.length,
      window_id: 0x01a00003,
      title: "Main Browser",
      app_name: "firefox",
      width: 1024,
      height: 768,
    });
  } finally {
    if (prevDisplay === undefined) delete process.env.DISPLAY;
    else process.env.DISPLAY = prevDisplay;
    if (prevWayland === undefined) delete process.env.WAYLAND_DISPLAY;
    else process.env.WAYLAND_DISPLAY = prevWayland;
    if (prevMode === undefined) delete process.env.LOCALMCP_LINUX_DESKTOP;
    else process.env.LOCALMCP_LINUX_DESKTOP = prevMode;
  }
});

test("Windows take_screenshot and open_target(background: true) contracts & mocked routing", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lmcp-bgcap-winmock-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const { createSystemTools } = await import("../../src/tools/system.js");
  const fakePng = makeTinyPng(500, 360);
  const psCalls = [];

  const runPsMock = async (script, opts) => {
    psCalls.push({ script, opts });
    if (opts?.env?.LOCAL_MCP_SCREENSHOT_PATH) {
      await writeFile(opts.env.LOCAL_MCP_SCREENSHOT_PATH, fakePng);
      if (opts.env.LOCAL_MCP_TARGET_WINDOW_ID || opts.env.LOCAL_MCP_TARGET_APP) {
        return {
          exitCode: 0,
          stdout: {
            text: JSON.stringify({
              window_id: Number(opts.env.LOCAL_MCP_TARGET_WINDOW_ID || 98765),
              title: "Mock Window",
              app_name: "MockApp",
              width: 500,
              height: 360,
            }),
          },
          stderr: { text: "" },
        };
      }
      return { exitCode: 0, stdout: { text: "" }, stderr: { text: "" } };
    }
    return { exitCode: 0, stdout: { text: "" }, stderr: { text: "" } };
  };

  const tools = createSystemTools({
    config: makeMockConfig({ platform: "win32", dir }),
    auth: makeMockAuth(),
    runPowerShellFn: runPsMock,
  });
  const screenshotTool = tools.find((x) => x.name === "take_screenshot");
  const openTool = tools.find((x) => x.name === "open_target");

  const winFull = await screenshotTool.handler({}, { authContext: { kind: "secret-key" } });
  assert.deepEqual(winFull.structuredContent, { mimeType: "image/png", bytes: fakePng.length });

  const winById = await screenshotTool.handler(
    { window_id: 123456, app: "IgnoredApp" },
    { authContext: { kind: "secret-key" } }
  );
  assert.equal(psCalls[1].opts.env.LOCAL_MCP_TARGET_WINDOW_ID, "123456");
  assert.equal(psCalls[1].opts.env.LOCAL_MCP_TARGET_APP, "");
  assert.deepEqual(winById.structuredContent, {
    mimeType: "image/png",
    bytes: fakePng.length,
    window_id: 123456,
    title: "Mock Window",
    app_name: "MockApp",
    width: 500,
    height: 360,
  });

  // open_target(background: true) on win32 uses zero-flash SW_SHOWNOACTIVATE + HWND_BOTTOM + finally restoration
  psCalls.length = 0;
  const openBg = await openTool.handler(
    { target: "notepad", background: true },
    { authContext: { kind: "secret-key" } }
  );
  assert.equal(openBg.structuredContent.ok, true);
  assert.equal(openBg.structuredContent.background, true);
  assert.equal(psCalls[0].opts.sta, true);
  assert.equal(psCalls[0].opts.keepBackground, true);
  assert.equal(psCalls[0].opts.env.LOCAL_MCP_OPEN_TARGET, "notepad");
  assert.match(psCalls[0].script, /ShellExecuteExW/);
  assert.match(psCalls[0].script, /SW_SHOWNOACTIVATE\s*=\s*4/);
  assert.match(psCalls[0].script, /HWND_TOPMOST/);
  assert.match(psCalls[0].script, /HWND_BOTTOM/);
  assert.match(psCalls[0].script, /HWND_NOTOPMOST/);

  // open_target(background: false) preserves normal launch
  psCalls.length = 0;
  const openFg = await openTool.handler({ target: "notepad" }, { authContext: { kind: "secret-key" } });
  assert.equal(openFg.structuredContent.ok, true);
  assert.equal(openFg.structuredContent.background, undefined);
  assert.equal(psCalls[0].opts.startProcessWindowStyle, "Normal");
  assert.equal(psCalls[0].opts.keepBackground, true);

  // Verify C# script invariants directly
  const winCapScript = buildWin32WindowScreenshotScript();
  assert.match(winCapScript, /PrintWindow\(\$session\.Hwnd,\s*\$hdc,\s*2\)/);
  assert.match(winCapScript, /PrintWindow\(\$session\.Hwnd,\s*\$hdc,\s*0\)/);
  assert.match(winCapScript, /IsIconic\(hwnd\)/);
  assert.match(winCapScript, /SW_SHOWNOACTIVATE/);
  assert.match(winCapScript, /HWND_NOTOPMOST/);

  const winOpenScript = buildWin32BackgroundOpenScript();
  assert.match(winOpenScript, /totalBudgetMs\s*=\s*800/);
  assert.match(winOpenScript, /subWindowGraceMs\s*=\s*300/);
  assert.match(winOpenScript, /ForceRestoreForeground\(fg\)/);
});

test("macOS open_target preserves open -g for background: true", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lmcp-bgcap-macopen-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { createSystemTools } = await import("../../src/tools/system.js");
  const openCalls = [];
  const tools = createSystemTools({
    config: makeMockConfig({ platform: "darwin", dir }),
    auth: makeMockAuth(),
    execFileFn: async (bin, args) => {
      openCalls.push({ bin, args });
      return { stdout: "", stderr: "" };
    },
  });
  const openTool = tools.find((x) => x.name === "open_target");
  await openTool.handler({ target: "https://example.com", background: true }, { authContext: { kind: "secret-key" } });
  await openTool.handler({ target: "https://example.com" }, { authContext: { kind: "secret-key" } });
  assert.deepEqual(openCalls[0], { bin: "open", args: ["-g", "https://example.com"] });
  assert.deepEqual(openCalls[1], { bin: "open", args: ["https://example.com"] });
});

test(
  "Windows live smoke: background PrintWindow (occluded + minimized) and open_target(background: true) never steal focus or leak TopMost",
  { skip: process.platform !== "win32" },
  async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "lmcp-bgcap-live-"));
    const infoFile = path.join(dir, "smoke-info.json");
    const childPids = [];
    t.after(async () => {
      try {
        const fsSync = await import("node:fs");
        if (fsSync.existsSync(infoFile)) {
          const info = JSON.parse(fsSync.readFileSync(infoFile, "utf8"));
          if (info?.pid > 0 && !childPids.includes(info.pid)) childPids.push(info.pid);
        }
      } catch {}
      for (const pid of childPids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
      await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }).catch(() => {});
    });

    if (process.env.CI || process.env.GITHUB_ACTIONS) {
      t.skip("Headless CI runner has no interactive Windows desktop session for live PrintWindow/focus smoke.");
      return;
    }

    const { createSystemTools, runPowerShell } = await import("../../src/tools/system.js");
    const ps51 = resolvePowerShellBinary({ prefer: "powershell" });
    if (!ps51.available || !ps51.bin) {
      t.skip("Windows PowerShell 5.1 not available for compiling live WinForms smoke target.");
      return;
    }

    const config = makeMockConfig({ platform: "win32", dir });
    const tools = createSystemTools({ config, auth: makeMockAuth() });
    const screenshotTool = tools.find((x) => x.name === "take_screenshot");
    const openTool = tools.find((x) => x.name === "open_target");

    // Compile one reusable native Win32 probe/minimize helper so repeated calls avoid invoking csc.exe per call.
    const probeExePath = path.join(dir, "lmcp-fg-probe.exe");
    const probeCsCode = `
using System;
using System.Runtime.InteropServices;
public static class FgProbeCli {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr64(IntPtr h, int n);
  [DllImport("user32.dll", EntryPoint="GetWindowLongW")] public static extern int GetWindowLong32(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int max);
  public static string GetCls(IntPtr h) {
    if (h == IntPtr.Zero) return "";
    var sb = new System.Text.StringBuilder(256);
    int n = GetClassName(h, sb, sb.Capacity);
    return n > 0 ? sb.ToString() : "";
  }
  public static uint GetPid(IntPtr h) {
    if (h == IntPtr.Zero) return 0;
    uint pid = 0;
    GetWindowThreadProcessId(h, out pid);
    return pid;
  }
  public static bool IsTopMost(IntPtr h) {
    if (h == IntPtr.Zero) return false;
    long ex = IntPtr.Size == 8 ? GetWindowLongPtr64(h, -20).ToInt64() : (long)GetWindowLong32(h, -20);
    return (ex & 0x8L) != 0;
  }
  public static bool IsBelow(IntPtr upper, IntPtr target) {
    if (upper == IntPtr.Zero || target == IntPtr.Zero || upper == target) return false;
    IntPtr cur = GetWindow(upper, 2);
    int guard = 0;
    while (cur != IntPtr.Zero && guard++ < 4096) {
      if (cur == target) return true;
      cur = GetWindow(cur, 2);
    }
    return false;
  }
  public static void Main(string[] args) {
    if (args.Length >= 2 && args[0] == "--minimize") {
      long rawH = 0;
      long.TryParse(args[1], out rawH);
      IntPtr h = new IntPtr(rawH);
      ShowWindow(h, 7);
      if (!IsIconic(h)) ShowWindow(h, 6);
      Console.WriteLine(IsIconic(h) ? "True" : "False");
      return;
    }
    long targetRaw = 0;
    long tmRaw = 0;
    if (args.Length >= 1) long.TryParse(args[0], out targetRaw);
    if (args.Length >= 2) long.TryParse(args[1], out tmRaw);
    IntPtr fg = GetForegroundWindow();
    IntPtr target = new IntPtr(targetRaw);
    IntPtr tmCheck = tmRaw != 0 ? new IntPtr(tmRaw) : fg;
    string fgCls = GetCls(fg).Replace("\\\\", "\\\\\\\\").Replace("\\"", "\\\\\\"");
    Console.WriteLine("{\\"fg\\":" + fg.ToInt64() + ",\\"fgPid\\":" + GetPid(fg) + ",\\"fgClass\\":\\"" + fgCls + "\\",\\"topmost\\":" + (IsTopMost(tmCheck) ? "true" : "false") + ",\\"belowFg\\":" + (IsBelow(fg, target) ? "true" : "false") + "}");
  }
}
`;
    const buildProbeRes = await runPowerShell(
      `Add-Type -TypeDefinition $env:LMCP_PROBE_CS -OutputType ConsoleApplication -OutputAssembly $env:LMCP_PROBE_EXE`,
      {
        config,
        edition: "powershell",
        timeoutMs: 60000,
        env: { LMCP_PROBE_CS: probeCsCode, LMCP_PROBE_EXE: probeExePath },
      }
    );
    assert.equal(buildProbeRes.exitCode, 0, buildProbeRes.stderr.text);

    // Probe current foreground window, its PID, WS_EX_TOPMOST flag (on optional shielded hwnd), and Z-order relative to a target hwnd
    const probeFg = async (targetHwnd = 0, topmostHwnd = 0) => {
      const { stdout } = await execFile(
        probeExePath,
        [String(targetHwnd || 0), String(topmostHwnd || 0)],
        { timeout: 15000, windowsHide: true }
      );
      return JSON.parse(stdout.trim());
    };

    const pngMod = await import("@jsquash/png/decode.js");
    const pngWasm = await WebAssembly.compile(await readFile(require.resolve("@jsquash/png/codec/pkg/squoosh_png_bg.wasm")));
    await pngMod.init(pngWasm);
    const assertHasPaintedSmokePixels = async (base64Png, label) => {
      const img = await pngMod.default(Buffer.from(base64Png, "base64"));
      assert.ok(img.width >= 300 && img.height >= 180, `${label}: decoded dimensions invalid`);
      let blueCount = 0;
      let greenCount = 0;
      const d = img.data;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i];
        const g = d[i + 1];
        const b = d[i + 2];
        if (Math.abs(r - 30) <= 6 && Math.abs(g - 120) <= 6 && Math.abs(b - 220) <= 6) blueCount += 1;
        if (Math.abs(r - 20) <= 6 && Math.abs(g - 210) <= 6 && Math.abs(b - 90) <= 6) greenCount += 1;
      }
      assert.ok(blueCount > 500, `${label}: expected PrintWindow blue background pixels (got ${blueCount})`);
      assert.ok(greenCount > 500, `${label}: expected PrintWindow green panel pixels (got ${greenCount})`);
    };

    const desktopCheck = await probeFg();
    if (!desktopCheck.fg) {
      t.skip("No interactive foreground desktop window in current session.");
      return;
    }

    // Build a tiny native WinForms .exe that spawns in background (does not steal focus) and paints distinct colors
    const smokeExePath = path.join(dir, "lmcp-smoke-win.exe");
    const uniqueTitle = `LocalMcpBgSmoke_${Date.now()}`;
    const csCode = `
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class Program {
  [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int h2, uint flags);
  [STAThread]
  public static void Main(string[] args) {
    var watchdog = new Thread(() => {
      var sw = Stopwatch.StartNew();
      Process parentProc = null;
      try {
        parentProc = Process.GetProcessById(${process.pid});
      } catch (ArgumentException) {
        Environment.Exit(0);
        return;
      } catch {}
      try {
        if (parentProc != null) {
          parentProc.WaitForExit(90000);
        } else {
          Thread.Sleep(90000);
        }
      } catch {
        var rem = 90000 - (int)sw.ElapsedMilliseconds;
        if (rem > 0) Thread.Sleep(rem);
      }
      Environment.Exit(0);
    });
    watchdog.IsBackground = true;
    watchdog.Start();
    Application.EnableVisualStyles();
    var f = new Form();
    f.Text = ${JSON.stringify(uniqueTitle)};
    f.Width = 340;
    f.Height = 220;
    f.ShowInTaskbar = true;
    f.StartPosition = FormStartPosition.Manual;
    f.Location = new Point(40, 40);
    f.BackColor = Color.FromArgb(30, 120, 220);
    var p = new Panel();
    p.BackColor = Color.FromArgb(20, 210, 90);
    p.Bounds = new Rectangle(30, 30, 180, 100);
    f.Controls.Add(p);
    if (args.Length > 0 && args[0] == "--noactivate") {
      ShowWindow(f.Handle, 4);
      SetWindowPos(f.Handle, new IntPtr(1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
    } else {
      f.Show();
    }
    File.WriteAllText(${JSON.stringify(infoFile)}, "{\\"hwnd\\":" + f.Handle.ToInt64() + ",\\"pid\\":" + System.Diagnostics.Process.GetCurrentProcess().Id + "}");
    Application.Run();
  }
}
`;
    const buildRes = await runPowerShell(
      `
Add-Type -TypeDefinition $env:LMCP_SMOKE_CS -ReferencedAssemblies System.Windows.Forms,System.Drawing -OutputType WindowsApplication -OutputAssembly $env:LMCP_SMOKE_EXE
`,
      {
        config,
        edition: "powershell",
        timeoutMs: 60000,
        env: { LMCP_SMOKE_CS: csCode, LMCP_SMOKE_EXE: smokeExePath },
      }
    );
    assert.equal(buildRes.exitCode, 0, buildRes.stderr.text);

    // 1. Test open_target(background: true) on the compiled GUI executable
    const fgBeforeOpen = await probeFg();
    const startedAt = Date.now();
    const openRes = await openTool.handler(
      { target: smokeExePath, background: true },
      { authContext: { kind: "secret-key" } }
    );
    assert.equal(openRes.structuredContent.ok, true);
    assert.equal(openRes.structuredContent.background, true);
    assert.ok(Date.now() - startedAt < 10000);

    // Wait briefly for smoke-info.json if still flushing
    let smokeInfo = null;
    for (let i = 0; i < 25; i += 1) {
      try {
        const fsSync = await import("node:fs");
        if (fsSync.existsSync(infoFile)) {
          smokeInfo = JSON.parse(fsSync.readFileSync(infoFile, "utf8"));
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(smokeInfo?.hwnd > 0 && smokeInfo?.pid > 0, "Smoke GUI window must report hwnd and pid");
    childPids.push(smokeInfo.pid);

    const fgAfterOpen = await probeFg(smokeInfo.hwnd, fgBeforeOpen.fg);
    assert.ok(fgAfterOpen.fg > 0, "open_target(background:true) must preserve an active foreground window");
    assert.notEqual(fgAfterOpen.fg, smokeInfo.hwnd, "open_target(background:true) must not steal foreground focus");
    assert.notEqual(fgAfterOpen.fgPid, smokeInfo.pid, "open_target(background:true) must not focus any window of launched process");
    assert.equal(fgAfterOpen.topmost, fgBeforeOpen.topmost, "open_target(background:true) must not leak WS_EX_TOPMOST");
    const isDesktopWallpaperFg = /^(?:Progman|WorkerW)$/i.test(String(fgAfterOpen.fgClass || ""));
    if (!isDesktopWallpaperFg) {
      assert.equal(fgAfterOpen.belowFg, true, "open_target(background:true) must keep launched window below foreground window");
    }

    // 2. Capture occluded/bottommost window via take_screenshot({ window_id })
    const capById = await screenshotTool.handler(
      { window_id: smokeInfo.hwnd },
      { authContext: { kind: "secret-key" } }
    );
    assert.equal(capById.structuredContent.mimeType, "image/png");
    assert.equal(capById.structuredContent.window_id, smokeInfo.hwnd);
    assert.equal(capById.structuredContent.title, uniqueTitle);
    assert.ok(capById.structuredContent.bytes > 500);
    const dimsById = readPngDimensions(Buffer.from(capById.content[0].data, "base64"));
    assert.ok(dimsById.width >= 300 && dimsById.height >= 180);
    await assertHasPaintedSmokePixels(capById.content[0].data, "occluded window_id capture");

    // 3. Capture by app/title match
    const capByApp = await screenshotTool.handler(
      { app: uniqueTitle },
      { authContext: { kind: "secret-key" } }
    );
    assert.equal(capByApp.structuredContent.window_id, smokeInfo.hwnd);
    assert.ok(capByApp.structuredContent.bytes > 500);

    // 4. Minimize smoke window without stealing focus, then verify minimized PrintWindow recovery
    await execFile(probeExePath, ["--minimize", String(smokeInfo.hwnd)], { timeout: 15000, windowsHide: true });

    const fgBeforeMinCap = await probeFg();
    const capMinimized = await screenshotTool.handler(
      { window_id: smokeInfo.hwnd },
      { authContext: { kind: "secret-key" } }
    );
    assert.equal(capMinimized.structuredContent.window_id, smokeInfo.hwnd);
    assert.ok(capMinimized.structuredContent.bytes > 500);
    const dimsMin = readPngDimensions(Buffer.from(capMinimized.content[0].data, "base64"));
    assert.ok(dimsMin.width >= 300 && dimsMin.height >= 180);
    await assertHasPaintedSmokePixels(capMinimized.content[0].data, "minimized PrintWindow recovery");

    const fgAfterMinCap = await probeFg(smokeInfo.hwnd, fgBeforeMinCap.fg);
    assert.ok(fgAfterMinCap.fg > 0, "Minimized PrintWindow capture must preserve an active foreground window");
    assert.notEqual(fgAfterMinCap.fg, smokeInfo.hwnd, "Minimized PrintWindow capture must not steal foreground focus");
    assert.notEqual(fgAfterMinCap.fgPid, smokeInfo.pid, "Minimized PrintWindow capture must not focus any window of captured process");
    assert.equal(fgAfterMinCap.topmost, fgBeforeMinCap.topmost, "Minimized PrintWindow capture must not leak WS_EX_TOPMOST");
    if (!/^(?:Progman|WorkerW)$/i.test(String(fgAfterMinCap.fgClass || ""))) {
      assert.equal(fgAfterMinCap.belowFg, true, "Minimized PrintWindow recovery must remain below foreground window");
    }
  }
);
