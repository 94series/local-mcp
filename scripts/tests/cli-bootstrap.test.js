import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { isTrustedReleaseMirrorUrl } = require("../../src/core/release-mirror.cjs");

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CLI_PS1_PATH = path.join(REPO_ROOT, "scripts", "cli.ps1");
const CLI_SH_PATH = path.join(REPO_ROOT, "scripts", "cli.sh");

function resolvePosixSh() {
  if (process.platform !== "win32") {
    return existsSync("/bin/sh") ? "/bin/sh" : "";
  }
  const candidates = ["C:\\Program Files\\Git\\bin\\sh.exe", "C:\\Program Files\\Git\\usr\\bin\\sh.exe"];
  try {
    const whereRes = spawnSync("where.exe", ["sh"], { encoding: "utf8", windowsHide: true });
    if (whereRes.status === 0 && whereRes.stdout) {
      for (const line of whereRes.stdout.split(/\r?\n/)) {
        const clean = line.trim();
        if (clean) candidates.unshift(clean);
      }
    }
  } catch {}
  return candidates.find((p) => existsSync(p)) || "";
}

function findAvailablePsShell() {
  if (process.platform !== "win32") return "";
  const sysRoot = process.env.SystemRoot || "C:\\Windows";
  const candidates = [
    path.join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    "powershell.exe",
    "pwsh.exe",
  ];
  for (const bin of candidates) {
    const res = spawnSync(bin, ["-NoLogo", "-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (res.status === 0) return bin;
  }
  return "";
}

function toPosixPath(winPath) {
  const m = String(winPath).match(/^([A-Za-z]):[\\/](.*)$/);
  if (!m) return String(winPath).replace(/\\/g, "/");
  return `/${m[1].toLowerCase()}/${m[2].replace(/\\/g, "/")}`;
}

function mergeNormalizedEnv(overrides = {}) {
  const merged = { ...process.env };
  const overrideLower = new Set(Object.keys(overrides).map((k) => k.toLowerCase()));
  for (const existingKey of Object.keys(merged)) {
    if (overrideLower.has(existingKey.toLowerCase())) {
      delete merged[existingKey];
    }
  }
  return { ...merged, ...overrides };
}

function buildBasePosixPath() {
  if (process.platform !== "win32") return "/usr/bin:/bin";
  const dirs = ["/usr/bin", "/bin"];
  const sysRoot = process.env.SystemRoot || "C:\\Windows";
  const candidates = [
    path.join(sysRoot, "System32"),
    "C:\\Program Files\\Git\\mingw64\\bin",
    "C:\\Program Files\\Git\\ucrt64\\bin",
  ];
  for (const dir of candidates) {
    if (
      existsSync(path.join(dir, "curl.exe")) &&
      !existsSync(path.join(dir, "node.exe")) &&
      !existsSync(path.join(dir, "node"))
    ) {
      dirs.push(toPosixPath(dir));
      break;
    }
  }
  return dirs.join(":");
}

function runShWithExactPath(shBin, posixPath, scriptAndArgs, extraEnv = {}) {
  // Set PATH inside the already-initialized POSIX shell so Windows Git\bin\sh.exe
  // wrapper (MSYSTEM differences between PowerShell and Git Bash) cannot mutate PATH.
  return runCommand(
    shBin,
    ["-c", 'PATH="$1"; export PATH; shift; exec /bin/sh "$@"', "sh", posixPath, ...scriptAndArgs],
    { env: extraEnv }
  );
}

function runCommand(bin, args, { env = {}, timeoutMs = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      windowsHide: true,
      env: mergeNormalizedEnv(env),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error(`Command timed out after ${timeoutMs}ms: ${bin} ${args.join(" ")}`));
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

function runPsViaIex(psBin, scriptPath, env = {}) {
  const code = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$scriptText = [System.IO.File]::ReadAllText($env:__CLI_PS1, [System.Text.Encoding]::UTF8)
Invoke-Expression $scriptText
`;
  const encoded = Buffer.from(code, "utf16le").toString("base64");
  return runCommand(
    psBin,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
    { env: { ...env, __CLI_PS1: scriptPath } }
  );
}

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function createFakeWinZipArchive(workDir, fakeNodeVer = "24.24.0") {
  const pkgDir = path.join(workDir, `node-v${fakeNodeVer}-win-x64`);
  const zipPath = path.join(workDir, `node-v${fakeNodeVer}-win-x64.zip`);
  return mkdir(pkgDir, { recursive: true }).then(async () => {
    const nodeExeTarget = path.join(pkgDir, "node.exe");
    // Copy the real host node.exe? Too large (80MB). Use a tiny self-contained C# exe compiled via csc.exe or cmd stub!
    // Wait: Windows cannot exec a .cmd named node.exe. Compile a tiny 4KB mock node.exe with Add-Type (zero deps, <1s).
    const csSrc = `
using System;
class Program {
  static int Main(string[] args) {
    if (args.Length > 0 && args[0] == "-v") { Console.WriteLine("v${fakeNodeVer}"); return 0; }
    Console.WriteLine("FAKE_NODE_${fakeNodeVer}");
    return 0;
  }
}`;
    const psCompile = `Add-Type -TypeDefinition $env:__CS -OutputAssembly $env:__OUT -OutputType ConsoleApplication`;
    const encoded = Buffer.from(psCompile, "utf16le").toString("base64");
    const cRes = await runCommand(
      PS_BIN,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { env: { __CS: csSrc, __OUT: nodeExeTarget } }
    );
    assert.equal(cRes.status, 0, `Failed to compile mock node.exe: ${cRes.stderr}`);

    const npxCmd = [
      "@echo off",
      `echo MOCK_NPX_CALL=%*`,
      `if "%LOCALMCP_TEST_FAIL_FIRST%"=="1" (`,
      `  echo %* | findstr /C:"registry.npmmirror.com" >nul`,
      `  if errorlevel 1 ( exit /b 1 )`,
      `)`,
      `exit /b 0`,
      "",
    ].join("\r\n");
    await writeFile(path.join(pkgDir, "npx.cmd"), npxCmd, "utf8");

    const zipRes = await runCommand(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Compress-Archive -Path '${pkgDir}' -DestinationPath '${zipPath}' -Force`,
      ]
    );
    assert.equal(zipRes.status, 0, `Failed to zip mock node package: ${zipRes.stderr}`);
    const zipBytes = await readFile(zipPath);
    return { zipBytes, sha256: sha256Hex(zipBytes) };
  });
}

async function createFakePosixTarball(workDir, fakeNodeVer = "24.24.0") {
  const pkgName = `node-v${fakeNodeVer}-linux-x64`;
  const binDir = path.join(workDir, pkgName, "bin");
  const tarPath = path.join(workDir, `${pkgName}.tar.gz`);
  await mkdir(binDir, { recursive: true });
  const nodeSh = `#!/bin/sh\nif [ "\${1:-}" = "-v" ]; then echo "v${fakeNodeVer}"; exit 0; fi\necho "FAKE_NODE_${fakeNodeVer}"\n`;
  const npxSh = [
    "#!/bin/sh",
    'printf "MOCK_NPX_CALL=%s\\n" "$*"',
    'if [ "${LOCALMCP_TEST_FAIL_FIRST:-0}" = "1" ]; then',
    '  case "$*" in *registry.npmmirror.com*) exit 0 ;; *) exit 1 ;; esac',
    "fi",
    "exit 0",
    "",
  ].join("\n");
  await writeFile(path.join(binDir, "node"), nodeSh, "utf8");
  await writeFile(path.join(binDir, "npx"), npxSh, "utf8");
  await chmod(path.join(binDir, "node"), 0o755);
  await chmod(path.join(binDir, "npx"), 0o755);

  const tRes = process.platform === "win32"
    ? await runCommand(
      SH_BIN,
      ["-c", 'tar -czf "$1" -C "$2" "$3"', "--", toPosixPath(tarPath), toPosixPath(workDir), pkgName],
      { env: { PATH: "/usr/bin:/bin" } }
    )
    : await runCommand("tar", ["-czf", tarPath, "-C", workDir, pkgName]);
  assert.equal(tRes.status, 0, `Failed to create mock tar.gz: ${tRes.stderr}`);
  const tarBytes = await readFile(tarPath);
  return { tarBytes, sha256: sha256Hex(tarBytes) };
}

async function compileFakeWinNodeExe(destPath, versionStr) {
  const csSrc = `
using System;
class Program {
  static int Main(string[] args) {
    if (args.Length > 0 && args[0] == "-v") { Console.WriteLine("v${versionStr}"); return 0; }
    Console.WriteLine("FAKE_NODE_${versionStr}");
    return 0;
  }
}`;
  const psCompile = `Add-Type -TypeDefinition $env:__CS -OutputAssembly $env:__OUT -OutputType ConsoleApplication`;
  const encoded = Buffer.from(psCompile, "utf16le").toString("base64");
  const cRes = await runCommand(
    PS_BIN,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
    { env: { __CS: csSrc, __OUT: destPath } }
  );
  assert.equal(cRes.status, 0, `Failed to compile mock node.exe v${versionStr}: ${cRes.stderr}`);
}

const PS_BIN = findAvailablePsShell();
const SH_BIN = resolvePosixSh();

test("scripts/cli.ps1 has no UTF-8 BOM (safe for irm | iex) and passes PowerShell AST check", { skip: !PS_BIN }, async () => {
  const rawBytes = await readFile(CLI_PS1_PATH);
  assert.ok(
    !(rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf),
    "cli.ps1 must NOT start with UTF-8 BOM because PowerShell 5.1 Invoke-Expression fails on leading BOM"
  );
  const res = await runCommand(PS_BIN, [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    `$t=$null;$e=$null;[System.Management.Automation.Language.Parser]::ParseFile($env:__F,[ref]$t,[ref]$e)|Out-Null;if($e.Count -gt 0){$e|ForEach-Object{Write-Error $_.Message};exit 1};Write-Output AST_OK`,
  ], { env: { __F: CLI_PS1_PATH } });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /AST_OK/);
});

test("scripts/cli.sh passes POSIX sh -n syntax check with zero bashisms and LF endings", { skip: !SH_BIN }, async () => {
  const gitAttrRaw = await readFile(path.join(REPO_ROOT, ".gitattributes"));
  assert.ok(
    !(gitAttrRaw[0] === 0xef && gitAttrRaw[1] === 0xbb && gitAttrRaw[2] === 0xbf),
    ".gitattributes must NOT start with UTF-8 BOM or git checkout ignores line-1 *.sh eol=lf on Windows"
  );
  assert.match(gitAttrRaw.toString("utf8"), /^\*\.sh\s+text\s+eol=lf$/m, ".gitattributes must enforce *.sh text eol=lf");
  const src = await readFile(CLI_SH_PATH, "utf8");
  assert.ok(!src.includes("\r\n"), "cli.sh must use LF line endings");
  assert.ok(!/(?:^|[\s;&|()])\[\[(?:\s|$)/m.test(src), "cli.sh must not use bash '[['");
  assert.ok(!/(?:^|[^=])(?:<\(|>\()/.test(src), "cli.sh must not use process substitution");
  assert.ok(!/(?:^|[\s;&|()])function\s+[A-Za-z_]/m.test(src), "cli.sh must not use bash 'function' keyword");
  const syn = spawnSync(SH_BIN, ["-n", "-s"], { input: src, encoding: "utf8", windowsHide: true });
  assert.equal(syn.status, 0, `sh -n failed: ${syn.stderr}`);
});

test("scripts/cli.ps1 handles existing Node >= 24, missing Node (with bad-hash fallback), old Node upgrade, npm mirror retry, and total failure", { skip: !PS_BIN }, async (t) => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "lmcp-cli-ps1-"));
  const archiveWork = path.join(tmpDir, "archive-build");
  const emptyBinDir = path.join(tmpDir, "empty-bin");
  const oldNodeDir = path.join(tmpDir, "old-node");
  const goodNodeDir = path.join(tmpDir, "good-node");
  const userNodeStoreMissing = path.join(tmpDir, "store-missing");
  const userNodeStoreOld = path.join(tmpDir, "store-old");
  await Promise.all([
    mkdir(emptyBinDir, { recursive: true }),
    mkdir(oldNodeDir, { recursive: true }),
    mkdir(goodNodeDir, { recursive: true }),
  ]);

  const fakeVer = "24.99.0";
  const artifact = `node-v${fakeVer}-win-x64.zip`;
  const { zipBytes, sha256 } = await createFakeWinZipArchive(archiveWork, fakeVer);
  const corruptBytes = Buffer.from("corrupt-zip-payload-must-be-rejected");
  const sumsText = `${sha256}  ${artifact}\n`;
  let mirror1Hits = 0;
  let mirror2Hits = 0;

  const server = http.createServer((req, res) => {
    if (req.url === `/bad/${artifact}`) {
      mirror1Hits += 1;
      res.writeHead(200, { "Content-Type": "application/zip", "Content-Length": String(corruptBytes.length) });
      return res.end(corruptBytes);
    }
    if (req.url === `/bad/SHASUMS256.txt` || req.url === `/good/SHASUMS256.txt`) {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end(sumsText);
    }
    if (req.url === `/good/${artifact}`) {
      mirror2Hits += 1;
      res.writeHead(200, { "Content-Type": "application/zip", "Content-Length": String(zipBytes.length) });
      return res.end(zipBytes);
    }
    res.writeHead(500, { "Content-Type": "text/plain" });
    return res.end("mirror down");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await rm(tmpDir, { recursive: true, force: true });
  });

  const winSystemPath = `${process.env.SystemRoot || "C:\\Windows"}\\System32;${process.env.SystemRoot || "C:\\Windows"};${process.env.SystemRoot || "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0`;

  // 1. Existing Node >= 24 + npm mirror fallback retry
  await compileFakeWinNodeExe(path.join(goodNodeDir, "node.exe"), "24.10.0");
  await writeFile(
    path.join(goodNodeDir, "npx.cmd"),
    `@echo off\r\necho MOCK_NPX_CALL=%*\r\nif "%LOCALMCP_TEST_FAIL_FIRST%"=="1" (\r\n  echo %* | findstr /C:"registry.npmmirror.com" >nul\r\n  if errorlevel 1 exit /b 1\r\n)\r\nexit /b 0\r\n`,
    "utf8"
  );
  const existingRes = await runPsViaIex(PS_BIN, CLI_PS1_PATH, {
    PATH: `${goodNodeDir};${winSystemPath}`,
    LOCALMCP_NODE_DIR: path.join(tmpDir, "unused-store"),
    LOCALMCP_TEST_FAIL_FIRST: "1",
    LOCALMCP_CLI_ARGS: "--version",
  });
  assert.equal(existingRes.status, 0, `${existingRes.stdout}\n${existingRes.stderr}`);
  assert.match(existingRes.stdout, /检测到可用 Node\.js v24\.10\.0/);
  assert.match(existingRes.stdout, /MOCK_NPX_CALL=-y --registry=https:\/\/registry\.npmmirror\.com localmcp-cli --version/);
  assert.equal(mirror1Hits, 0, "existing Node >= 24 must not download anything");

  // 2. Missing Node -> mirror #1 corrupt SHA rejected -> fallback to mirror #2 -> installs to user dir & launches npx
  const missingRes = await runPsViaIex(PS_BIN, CLI_PS1_PATH, {
    PATH: `${emptyBinDir};${winSystemPath}`,
    LOCALMCP_NODE_DIR: userNodeStoreMissing,
    LOCALMCP_NODE_VERSION: fakeVer,
    LOCALMCP_NODE_MIRROR: `${baseUrl}/bad,${baseUrl}/good`,
    LOCALMCP_TARGET_ARCH: "x64",
    LOCALMCP_CLI_ARGS: "--help",
    LOCALMCP_TEST_FAIL_FIRST: "0",
  });
  assert.equal(missingRes.status, 0, `${missingRes.stdout}\n${missingRes.stderr}`);
  assert.match(missingRes.stdout, /未检测到 Node\.js/);
  assert.match(missingRes.stdout, /SHA-256 校验通过/);
  assert.match(missingRes.stdout, /MOCK_NPX_CALL=-y localmcp-cli --help/);
  assert.ok(mirror1Hits >= 1, "should have tried mirror #1 first");
  assert.ok(mirror2Hits >= 1, "should have fallen back to mirror #2 after bad SHA");
  assert.ok(existsSync(path.join(userNodeStoreMissing, "current", "node.exe")));

  // 3. Old Node (v18.20.0) -> auto-upgrades to portable v24 in user dir & launches npx
  await compileFakeWinNodeExe(path.join(oldNodeDir, "node.exe"), "18.20.0");
  const oldRes = await runPsViaIex(PS_BIN, CLI_PS1_PATH, {
    PATH: `${oldNodeDir};${winSystemPath}`,
    LOCALMCP_NODE_DIR: userNodeStoreOld,
    LOCALMCP_NODE_VERSION: fakeVer,
    LOCALMCP_NODE_MIRROR: `${baseUrl}/good`,
    LOCALMCP_TARGET_ARCH: "x64",
    LOCALMCP_TEST_FAIL_FIRST: "0",
  });
  assert.equal(oldRes.status, 0, `${oldRes.stdout}\n${oldRes.stderr}`);
  assert.match(oldRes.stdout, /检测到 Node\.js v18\.20\.0.*版本低于 v24/);
  assert.match(oldRes.stdout, /便携版 Node\.js v24\.99\.0 安装完成/);
  assert.match(oldRes.stdout, /MOCK_NPX_CALL=-y localmcp-cli/);

  // 4. All mirrors fail -> non-zero exit with Chinese error + manual fallback URLs
  const failRes = await runPsViaIex(PS_BIN, CLI_PS1_PATH, {
    PATH: `${emptyBinDir};${winSystemPath}`,
    LOCALMCP_NODE_DIR: path.join(tmpDir, "store-fail"),
    LOCALMCP_NODE_VERSION: fakeVer,
    LOCALMCP_NODE_MIRROR: `${baseUrl}/down`,
    LOCALMCP_TARGET_ARCH: "x64",
  });
  assert.notEqual(failRes.status, 0, "total mirror failure must fail non-zero");
  const combinedFail = `${failRes.stdout}\n${failRes.stderr}`;
  assert.match(combinedFail, /执行失败/);
  assert.match(combinedFail, /https:\/\/nodejs\.org\/zh-cn\/download/);
  assert.match(combinedFail, /https:\/\/github\.com\/ssesweb\/local-mcp\/releases\/latest/);
  assert.match(combinedFail, /https:\/\/dl-cn\.localmcp\.quietphoenix\.top\/scripts\/cli\.ps1/);
});

test("scripts/cli.sh handles existing Node >= 24, missing Node (with bad-hash fallback), old Node upgrade, npm mirror retry, and total failure", { skip: !SH_BIN }, async (t) => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "lmcp-cli-sh-"));
  const archiveWork = path.join(tmpDir, "archive-build");
  const goodBin = path.join(tmpDir, "good-bin");
  const oldBin = path.join(tmpDir, "old-bin");
  const emptyBin = path.join(tmpDir, "empty-bin");
  const fakeHomeMissing = path.join(tmpDir, "home-missing");
  const fakeHomeOld = path.join(tmpDir, "home-old");
  const fakeHomeFail = path.join(tmpDir, "home-fail");
  await Promise.all([
    mkdir(goodBin, { recursive: true }),
    mkdir(oldBin, { recursive: true }),
    mkdir(emptyBin, { recursive: true }),
    mkdir(fakeHomeMissing, { recursive: true }),
    mkdir(fakeHomeOld, { recursive: true }),
    mkdir(fakeHomeFail, { recursive: true }),
  ]);

  const fakeVer = "24.99.0";
  const artifact = `node-v${fakeVer}-linux-x64.tar.gz`;
  const { tarBytes, sha256 } = await createFakePosixTarball(archiveWork, fakeVer);
  const corruptBytes = Buffer.from("corrupt-tar-payload-must-be-rejected");
  const sumsText = `${sha256}  ${artifact}\n`;
  let mirror1Hits = 0;
  let mirror2Hits = 0;

  const server = http.createServer((req, res) => {
    if (req.url === `/bad/${artifact}`) {
      mirror1Hits += 1;
      res.writeHead(200, { "Content-Type": "application/gzip", "Content-Length": String(corruptBytes.length) });
      return res.end(corruptBytes);
    }
    if (req.url === `/bad/SHASUMS256.txt` || req.url === `/good/SHASUMS256.txt`) {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end(sumsText);
    }
    if (req.url === `/good/${artifact}`) {
      mirror2Hits += 1;
      res.writeHead(200, { "Content-Type": "application/gzip", "Content-Length": String(tarBytes.length) });
      return res.end(tarBytes);
    }
    res.writeHead(500, { "Content-Type": "text/plain" });
    return res.end("mirror down");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await rm(tmpDir, { recursive: true, force: true });
  });

  // Minimal POSIX tool path without system node (include system curl dir on win32 so Git Bash / PowerShell match)
  const basePosixPath = buildBasePosixPath();
  const shScriptArg = process.platform === "win32" ? toPosixPath(CLI_SH_PATH) : CLI_SH_PATH;

  // 1. Existing Node >= 24 + npm mirror fallback retry
  await writeFile(path.join(goodBin, "node"), "#!/bin/sh\necho v24.11.0\n", "utf8");
  await writeFile(
    path.join(goodBin, "npx"),
    `#!/bin/sh\nprintf "MOCK_NPX_CALL=%s\\n" "$*"\nif [ "\${LOCALMCP_TEST_FAIL_FIRST:-0}" = "1" ]; then\n  case "$*" in *registry.npmmirror.com*) exit 0 ;; *) exit 1 ;; esac\nfi\nexit 0\n`,
    "utf8"
  );
  await chmod(path.join(goodBin, "node"), 0o755);
  await chmod(path.join(goodBin, "npx"), 0o755);

  const existingRes = await runShWithExactPath(SH_BIN, `${toPosixPath(goodBin)}:${basePosixPath}`, [shScriptArg, "--version"], {
    HOME: toPosixPath(fakeHomeMissing),
    LOCALMCP_NODE_DIR: toPosixPath(path.join(tmpDir, "sh-store-unused")),
    LOCALMCP_TEST_FAIL_FIRST: "1",
  });
  assert.equal(existingRes.status, 0, `${existingRes.stdout}\n${existingRes.stderr}`);
  assert.match(existingRes.stdout, /检测到可用 Node\.js v24\.11\.0/);
  assert.match(existingRes.stdout, /MOCK_NPX_CALL=-y --registry=https:\/\/registry\.npmmirror\.com localmcp-cli --version/);

  // 2. Missing Node -> mirror #1 corrupt SHA rejected -> fallback mirror #2 -> extracts & launches npx
  const missingRes = await runShWithExactPath(SH_BIN, `${toPosixPath(emptyBin)}:${basePosixPath}`, [shScriptArg, "--help"], {
    HOME: toPosixPath(fakeHomeMissing),
    LOCALMCP_NODE_DIR: toPosixPath(path.join(tmpDir, "sh-store-missing")),
    LOCALMCP_NODE_VERSION: fakeVer,
    LOCALMCP_NODE_MIRROR: `${baseUrl}/bad,${baseUrl}/good`,
    LOCALMCP_TARGET_OS: "Linux",
    LOCALMCP_TARGET_ARCH: "x86_64",
    LOCALMCP_TARGET_LIBC: "glibc",
    LOCALMCP_TEST_FAIL_FIRST: "0",
  });
  assert.equal(missingRes.status, 0, `${missingRes.stdout}\n${missingRes.stderr}`);
  assert.match(missingRes.stdout, /未检测到 Node\.js/);
  assert.match(missingRes.stdout, /SHA-256 校验通过/);
  assert.match(missingRes.stdout, /MOCK_NPX_CALL=-y localmcp-cli --help/);
  assert.ok(mirror1Hits >= 1, "should have tried mirror #1 first");
  assert.ok(mirror2Hits >= 1, "should have fallen back to mirror #2");
  assert.ok(existsSync(path.join(tmpDir, "sh-store-missing", "current", "bin", "node")));

  // 3. Old Node (v20.11.0) -> auto-upgrades to portable v24 in user dir & launches npx
  await writeFile(path.join(oldBin, "node"), "#!/bin/sh\necho v20.11.0\n", "utf8");
  await chmod(path.join(oldBin, "node"), 0o755);
  const oldRes = await runShWithExactPath(SH_BIN, `${toPosixPath(oldBin)}:${basePosixPath}`, [shScriptArg], {
    HOME: toPosixPath(fakeHomeOld),
    LOCALMCP_NODE_DIR: toPosixPath(path.join(tmpDir, "sh-store-old")),
    LOCALMCP_NODE_VERSION: fakeVer,
    LOCALMCP_NODE_MIRROR: `${baseUrl}/good`,
    LOCALMCP_TARGET_OS: "Linux",
    LOCALMCP_TARGET_ARCH: "x86_64",
    LOCALMCP_TARGET_LIBC: "glibc",
    LOCALMCP_TEST_FAIL_FIRST: "0",
  });
  assert.equal(oldRes.status, 0, `${oldRes.stdout}\n${oldRes.stderr}`);
  assert.match(oldRes.stdout, /检测到 Node\.js v20\.11\.0.*版本低于 v24/);
  assert.match(oldRes.stdout, /便携版 Node\.js v24\.99\.0 安装完成/);
  assert.match(oldRes.stdout, /MOCK_NPX_CALL=-y localmcp-cli/);

  // 4. All mirrors fail -> exits non-zero with Chinese error + manual fallback URLs
  const failRes = await runShWithExactPath(SH_BIN, `${toPosixPath(emptyBin)}:${basePosixPath}`, [shScriptArg], {
    HOME: toPosixPath(fakeHomeFail),
    LOCALMCP_NODE_DIR: toPosixPath(path.join(tmpDir, "sh-store-fail")),
    LOCALMCP_NODE_VERSION: fakeVer,
    LOCALMCP_NODE_MIRROR: `${baseUrl}/down`,
    LOCALMCP_TARGET_OS: "Linux",
    LOCALMCP_TARGET_ARCH: "x86_64",
    LOCALMCP_TARGET_LIBC: "glibc",
  });
  assert.notEqual(failRes.status, 0, "total mirror failure must exit non-zero");
  const combinedFail = `${failRes.stdout}\n${failRes.stderr}`;
  assert.match(combinedFail, /执行失败/);
  assert.match(combinedFail, /https:\/\/nodejs\.org\/zh-cn\/download/);
  assert.match(combinedFail, /https:\/\/github\.com\/ssesweb\/local-mcp\/releases\/latest/);
  assert.match(combinedFail, /https:\/\/dl-cn\.localmcp\.quietphoenix\.top\/scripts\/cli\.sh/);

  // 5. Missing curl/wget -> must NOT exit silently inside $(get_expected_sha256 ... 2>/dev/null); must print Chinese help
  if (process.platform === "win32" && !existsSync("C:\\Program Files\\Git\\usr\\bin\\curl.exe") && !existsSync("C:\\Program Files\\Git\\usr\\bin\\wget.exe")) {
    const noCurlRes = await runShWithExactPath(SH_BIN, `${toPosixPath(emptyBin)}:/usr/bin:/bin`, [shScriptArg], {
      HOME: toPosixPath(fakeHomeFail),
      LOCALMCP_NODE_DIR: toPosixPath(path.join(tmpDir, "sh-store-nocurl")),
      LOCALMCP_NODE_VERSION: fakeVer,
      LOCALMCP_NODE_MIRROR: `${baseUrl}/good`,
      LOCALMCP_TARGET_OS: "Linux",
      LOCALMCP_TARGET_ARCH: "x86_64",
      LOCALMCP_TARGET_LIBC: "glibc",
    });
    assert.notEqual(noCurlRes.status, 0, "missing curl/wget must fail non-zero");
    const noCurlOut = `${noCurlRes.stdout}\n${noCurlRes.stderr}`;
    assert.match(noCurlOut, /执行失败: 未检测到 curl 或 wget/);
    assert.match(noCurlOut, /https:\/\/nodejs\.org\/zh-cn\/download/);
    assert.match(noCurlOut, /https:\/\/github\.com\/ssesweb\/local-mcp\/releases\/latest/);
  }
});

test("release-mirror trusts cli.ps1/cli.sh and all 9 READMEs expose one-command CLI startup with CN backup", async () => {
  assert.equal(isTrustedReleaseMirrorUrl("https://dl.localmcp.net/scripts/cli.ps1", { allowRootFiles: true }), true);
  assert.equal(isTrustedReleaseMirrorUrl("https://dl.localmcp.net/scripts/cli.sh", { allowRootFiles: true }), true);
  assert.equal(isTrustedReleaseMirrorUrl("https://dl.localmcp.net/scripts/cli.ps1"), false);

  const docs = [
    "README.md",
    "docs/README_ZH.md",
    "docs/README_ZH_HANT.md",
    "docs/README_JA.md",
    "docs/README_ES.md",
    "docs/README_KO.md",
    "docs/README_FR.md",
    "docs/README_DE.md",
    "docs/README_PT.md",
  ];
  for (const rel of docs) {
    const content = await readFile(path.join(REPO_ROOT, rel), "utf8");
    assert.ok(content.includes("irm https://localmcp.net/cli.ps1 | iex"), `${rel} missing Windows cli.ps1 command`);
    assert.ok(content.includes("curl -fsSL https://localmcp.net/cli.sh | sh"), `${rel} missing macOS/Linux cli.sh command`);
    assert.ok(content.includes("dl-cn.localmcp.quietphoenix.top/scripts/cli.ps1"), `${rel} missing CN backup for cli.ps1`);
    assert.ok(content.includes("dl-cn.localmcp.quietphoenix.top/scripts/cli.sh"), `${rel} missing CN backup for cli.sh`);
  }
});
