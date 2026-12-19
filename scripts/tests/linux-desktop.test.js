import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  applyLinuxAutostartSetting,
  buildLinuxAppImageUpdateScript,
  buildLinuxAutostartDesktopEntry,
  buildLinuxUninstallScript,
  getLinuxAutostartFilePath,
  validateSafeLinuxAppImage,
} = require("../../desktop/hot-updater.cjs");
const {
  buildLinuxElectronBuilderConfig,
  parseLinuxBuildArgs,
  writeSha256Sums,
} = require("../../desktop/build/build-release-linux.cjs");
const { RuntimeManager } = require("../../desktop/runtime-manager.cjs");

test("Linux XDG autostart helper creates, updates, and removes .desktop entry", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-xdg-test-"));
  try {
    const customConfig = path.join(tmpHome, "xdg-cfg");
    const env = { XDG_CONFIG_HOME: customConfig };
    const expectedPath = getLinuxAutostartFilePath({ env, homedir: tmpHome });
    assert.equal(expectedPath, path.posix.join(customConfig, "autostart", "local-mcp.desktop"));

    const enableRes = applyLinuxAutostartSetting({
      enabled: true,
      silentStartup: true,
      execPath: "/home/tester/.local/bin/LocalMCP.AppImage",
      env,
      homedir: tmpHome,
    });
    assert.equal(enableRes.ok, true);
    assert.equal(fs.existsSync(expectedPath), true);
    const content = fs.readFileSync(expectedPath, "utf8");
    assert.match(content, /^\[Desktop Entry\]/m);
    assert.match(content, /^Exec=\/home\/tester\/\.local\/bin\/LocalMCP\.AppImage --silent$/m);

    const disableRes = applyLinuxAutostartSetting({
      enabled: false,
      env,
      homedir: tmpHome,
    });
    assert.equal(disableRes.ok, true);
    assert.equal(fs.existsSync(expectedPath), false);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("buildLinuxAutostartDesktopEntry quotes paths containing spaces", () => {
  const entry = buildLinuxAutostartDesktopEntry({
    execPath: "/home/user/My Apps/LocalMCP.AppImage",
    silentStartup: false,
  });
  assert.match(entry, /^Exec="\/home\/user\/My Apps\/LocalMCP\.AppImage"$/m);
});

test("validateSafeLinuxAppImage enforces .AppImage suffix and safe parents", () => {
  assert.equal(validateSafeLinuxAppImage("/home/user/.local/bin/LocalMCP.AppImage").ok, true);
  assert.equal(validateSafeLinuxAppImage("/home/user/LocalMCP.deb").ok, false);
  assert.equal(validateSafeLinuxAppImage("/usr/bin/LocalMCP.AppImage").ok, false);
  assert.equal(validateSafeLinuxAppImage("/LocalMCP.AppImage").ok, false);
});

test("Linux updater and uninstaller scripts contain atomic staging, safety guards, and valid POSIX syntax", () => {
  const upd = buildLinuxAppImageUpdateScript();
  assert.match(upd, /chmod 755/);
  assert.match(upd, /__MCP_UPD_TARGET/);
  assert.match(upd, /--hot-relaunch/);

  const uninst = buildLinuxUninstallScript();
  assert.match(uninst, /__MCP_UNINST_APPIMAGE/);
  assert.match(uninst, /__MCP_UNINST_AUTOSTART/);
  assert.match(uninst, /DATA_BASE/);

  if (process.platform !== "win32" && fs.existsSync("/bin/sh")) {
    for (const [label, src] of [
      ["buildLinuxAppImageUpdateScript", upd],
      ["buildLinuxUninstallScript", uninst],
    ]) {
      const syn = spawnSync("/bin/sh", ["-n", "-s"], { input: src, encoding: "utf8" });
      assert.equal(syn.status, 0, `${label} failed sh -n: ${syn.stderr}`);
    }
  }
});

test("Linux build script arg parsing, desktop module completeness, electron-builder config, and SHA256SUMS", () => {
  const parsed = parseLinuxBuildArgs(["--arch", "amd64", "--targets=appimage,deb,tar.gz", "--skip-ui"], "x64");
  assert.equal(parsed.arch, "x64");
  assert.deepEqual(parsed.targets, ["AppImage", "deb", "tar.gz"]);
  assert.equal(parsed.skipUi, true);

  const armParsed = parseLinuxBuildArgs(["--arch=aarch64", "--targets", "dir"], "x64");
  assert.equal(armParsed.arch, "arm64");
  assert.deepEqual(armParsed.targets, ["dir"]);

  const linuxReleaseSrc = fs.readFileSync(path.resolve("desktop/build/build-release-linux.cjs"), "utf8");
  const desktopCjsFiles = fs
    .readdirSync(path.resolve("desktop"), { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".cjs"))
    .map((e) => `desktop/${e.name}`);
  for (const rel of desktopCjsFiles) {
    assert.ok(linuxReleaseSrc.includes(`"${rel}"`), `${rel} missing from desktop/build/build-release-linux.cjs`);
  }

  const cfg = buildLinuxElectronBuilderConfig({
    stageDir: "/tmp/stage",
    releaseDir: "/tmp/out",
    binDir: "/tmp/bin",
    iconDir: "/tmp/icons",
    version: "0.2.10",
    arch: "x64",
    targets: ["AppImage", "deb"],
  });
  assert.equal(cfg.asar, false);
  assert.equal(cfg.linux.executableName, "local-mcp");
  assert.equal(cfg.linux.desktop.entry.StartupWMClass, "LocalMCP");
  assert.ok(cfg.extraResources[0].filter.includes("localmcp-tsfunnel"));
  assert.deepEqual(cfg.linux.target, [
    { target: "AppImage", arch: ["x64"] },
    { target: "deb", arch: ["x64"] },
  ]);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-sha-test-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "LocalMCP-0.2.10-linux-x64.AppImage"), "fake-appimage-bytes");
    const res = writeSha256Sums(tmpDir, ["LocalMCP-0.2.10-linux-x64.AppImage"]);
    assert.equal(res.count, 1);
    const content = fs.readFileSync(res.outPath, "utf8").trim();
    assert.match(content, /^[0-9a-f]{64}  LocalMCP-0\.2\.10-linux-x64\.AppImage$/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("RuntimeManager pickPlatformDownloadUrl selects Linux assets on Linux", () => {
  if (process.platform !== "linux") return;
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-rt-linux-"));
  try {
    const rt = new RuntimeManager(path.resolve("."), { dataDir: tmpData });
    const downloads = {
      winSetup: "https://example.com/win.msi",
      macDmg: "https://example.com/mac.dmg",
      linuxAppImage: "https://example.com/LocalMCP-0.2.10-linux-x64.AppImage",
      linuxDeb: "https://example.com/LocalMCP-0.2.10-linux-x64.deb",
      linuxArm64AppImage: "https://example.com/LocalMCP-0.2.10-linux-arm64.AppImage",
    };
    const picked = rt.pickPlatformDownloadUrl(downloads, "https://example.com/fallback");
    if (process.arch === "arm64") {
      assert.equal(picked, downloads.linuxArm64AppImage);
    } else {
      assert.equal(picked, downloads.linuxAppImage);
    }
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});
