import { spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { constants, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, statSync, statfsSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";

const ERROR_CODE = "BOT_PRIVATE_AUTHORITY_UNAVAILABLE";

function unavailable() {
  const error = new Error("The local private Bot authority could not be verified.");
  error.code = ERROR_CODE;
  return error;
}

// The PowerShell program is constant. The requested path or protected value is
// sent over stdin as one JSON line per request, never interpolated into the command line or environment.
const WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[void][Reflection.Assembly]::Load('System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')
[void][Reflection.Assembly]::Load('System.Web.Extensions, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35')
$jsonSer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$jsonSer.MaxJsonLength = 1048576
$sidType = [Security.Principal.SecurityIdentifier]
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$user = $identity.User
$system = New-Object Security.Principal.SecurityIdentifier('S-1-5-18')
$admin = 'S-1-5-32-544'
$isAdmin = (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
function Field($d, [string]$k) {
  if ($null -ne $d -and $d.ContainsKey($k) -and $null -ne $d[$k]) { return [string]$d[$k] }
  return ''
}
function SamePath([string]$a, [string]$b) {
  return [string]::Equals([IO.Path]::GetFullPath($a).TrimEnd('\'), [IO.Path]::GetFullPath($b).TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)
}
function CheckParent([string]$p, [bool]$root) {
  $attrs = [IO.File]::GetAttributes($p)
  if ((($attrs -band [IO.FileAttributes]::Directory) -eq 0) -or (($attrs -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { throw 'unsafe directory' }
  $acl = [IO.Directory]::GetAccessControl($p)
  $owner = $acl.GetOwner($sidType).Value
  $trustedInstaller = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
  if ($owner -ne $user.Value -and $owner -ne $system.Value -and $owner -ne $admin -and $owner -ne $trustedInstaller) { throw 'unsafe parent owner' }
  foreach ($rule in $acl.GetAccessRules($true, $true, $sidType)) {
    if ($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) { continue }
    $sid = $rule.IdentityReference.Value
    if ($sid -eq $user.Value -or $sid -eq $system.Value -or $sid -eq $admin) { continue }
    $mask = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$rule.FileSystemRights), 0)
    # The system drive root may allow creating new unrelated names, but must
    # not allow deletion/replacement of an existing child or changing its ACL.
    $danger = if ($root) { [uint32]0x500D0152 } else { [uint32]0x500D0156 }
    if (($mask -band $danger) -ne 0) { throw 'unsafe parent permissions' }
  }
}
function CheckPrivate([string]$p, [bool]$directory) {
  $attrs = [IO.File]::GetAttributes($p)
  $isDir = (($attrs -band [IO.FileAttributes]::Directory) -ne 0)
  if ((($attrs -band [IO.FileAttributes]::ReparsePoint) -ne 0) -or ($isDir -ne $directory)) { throw 'unsafe private entry' }
  $acl = if ($directory) { [IO.Directory]::GetAccessControl($p) } else { [IO.File]::GetAccessControl($p) }
  if ($directory -and -not $acl.AreAccessRulesProtected) { throw 'unprotected private directory' }
  $owner = $acl.GetOwner($sidType).Value
  if ($owner -ne $user.Value -and -not ($isAdmin -and $owner -eq $admin)) { throw 'wrong owner' }
  $seenUser = $false
  foreach ($rule in $acl.GetAccessRules($true, $true, $sidType)) {
    $sid = $rule.IdentityReference.Value
    if ($sid -ne $user.Value -and $sid -ne $system.Value) { throw 'unexpected private principal' }
    if ($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow) { throw 'unexpected private rule' }
    if ($sid -eq $user.Value -and ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -eq [Security.AccessControl.FileSystemRights]::FullControl) { $seenUser = $true }
  }
  if (-not $seenUser) { throw 'missing owner access' }
}
function Verify([bool]$create, $req) {
  $realProfile = [Environment]::GetFolderPath([Environment+SpecialFolder]::UserProfile)
  if (-not $realProfile) { throw 'invalid profile' }
  $sandboxRoot = Field $req 'testSandboxRoot'
  $testNs = Field $req 'testNamespace'
  $reqHome = Field $req 'home'
  $reqDir = Field $req 'directory'
  if ($sandboxRoot) {
    if ($testNs -notmatch '^[a-f0-9]{32}$') { throw 'invalid test namespace' }
    if ((SamePath $sandboxRoot $realProfile) -or (SamePath $sandboxRoot ([IO.Path]::Combine($realProfile, 'AppData\Local')))) { throw 'unsafe sandbox root' }
    $realDot = ([IO.Path]::Combine($realProfile, '.local-mcp')).TrimEnd('\') + '\'
    $sandboxFull = [IO.Path]::GetFullPath($sandboxRoot).TrimEnd('\') + '\'
    if ($sandboxFull.StartsWith($realDot, [StringComparison]::OrdinalIgnoreCase)) { throw 'unsafe sandbox root' }
    $sandboxAttrs = [IO.File]::GetAttributes($sandboxRoot)
    if ((($sandboxAttrs -band [IO.FileAttributes]::Directory) -eq 0) -or (($sandboxAttrs -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { throw 'unsafe sandbox root' }
    $root = [IO.Path]::GetPathRoot($sandboxRoot)
    $drive = New-Object IO.DriveInfo($root)
    if ($drive.DriveType -ne [IO.DriveType]::Fixed -or $root.StartsWith('\\')) { throw 'non-local drive' }
    $sandboxAcl = [IO.Directory]::GetAccessControl($sandboxRoot)
    $sandboxOwner = $sandboxAcl.GetOwner($sidType).Value
    if ($sandboxOwner -ne $user.Value -and $sandboxOwner -ne $system.Value -and $sandboxOwner -ne $admin) { throw 'unsafe sandbox owner' }
    $private = [IO.Path]::Combine($sandboxRoot, "LocalMCP-BotAuthority-Test-$testNs")
    if (-not (SamePath $private $reqDir)) { throw 'invalid private path' }
  } else {
    if (-not (SamePath $realProfile $reqHome)) { throw 'invalid profile' }
    $root = [IO.Path]::GetPathRoot($realProfile)
    $drive = New-Object IO.DriveInfo($root)
    if ($drive.DriveType -ne [IO.DriveType]::Fixed -or $root.StartsWith('\\')) { throw 'non-local drive' }
    $local = [IO.Path]::Combine($realProfile, 'AppData\Local')
    $name = 'LocalMCP-BotAuthority'
    if ($testNs) { throw 'unexpected test namespace' }
    $private = [IO.Path]::Combine($local, $name)
    if (-not (SamePath $private $reqDir)) { throw 'invalid private path' }
    $parts = @()
    $cursor = $local
    while ($cursor) {
      $parts += $cursor
      $parent = [IO.Directory]::GetParent($cursor)
      if (-not $parent) { break }
      $cursor = $parent.FullName
    }
    [array]::Reverse($parts)
    foreach ($part in $parts) { CheckParent $part (SamePath $part $root) }
  }
  if (-not [IO.Directory]::Exists($private)) {
    if (-not $create) { throw 'missing private directory' }
    [void][IO.Directory]::CreateDirectory($private)
    $security = New-Object Security.AccessControl.DirectorySecurity
    $security.SetAccessRuleProtection($true, $false)
    $security.SetOwner($user)
    $inherit = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
    foreach ($principal in @($user, $system)) {
      $rule = New-Object Security.AccessControl.FileSystemAccessRule($principal, [Security.AccessControl.FileSystemRights]::FullControl, $inherit, [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow)
      $security.AddAccessRule($rule)
    }
    [IO.Directory]::SetAccessControl($private, $security)
  }
  CheckPrivate $private $true
  foreach ($entry in [IO.Directory]::EnumerateFileSystemEntries($private)) {
    $entryName = [IO.Path]::GetFileName($entry)
    if ($entryName -notin @('authority.sqlite', 'authority.sqlite-wal', 'authority.sqlite-shm', 'authority.sqlite-journal')) { throw 'unexpected private file' }
    CheckPrivate $entry $false
  }
}
$utf8 = New-Object Text.UTF8Encoding($false)
$stdin = New-Object IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$stdout = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$stdout.AutoFlush = $true
$stdout.WriteLine('READY')
while ($null -ne ($line = $stdin.ReadLine())) {
  if (-not $line) { continue }
  try {
    $inputJson = $jsonSer.DeserializeObject($line)
    $op = Field $inputJson 'operation'
    if ($op -eq 'verify' -or $op -eq 'create') {
      Verify ($op -eq 'create') $inputJson
      $stdout.WriteLine('OK:ok')
    } elseif ($op -eq 'seal' -or $op -eq 'unseal') {
      $bytes = [Convert]::FromBase64String((Field $inputJson 'value'))
      $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
      if ($op -eq 'seal') { $result = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope) }
      else { $result = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, $scope) }
      $stdout.WriteLine('OK:' + [Convert]::ToBase64String($result))
    } else {
      $stdout.WriteLine('ERR')
    }
  } catch {
    $stdout.WriteLine('ERR')
  }
}
`;

function buildWindowsDiagScript(baseScript) {
  return baseScript
    .replace(
      "$ProgressPreference = 'SilentlyContinue'",
      "$ProgressPreference = 'SilentlyContinue'\n$diagErr = New-Object IO.StreamWriter([Console]::OpenStandardError(), (New-Object Text.UTF8Encoding($false)))\n$diagErr.AutoFlush = $true\n$diagErr.WriteLine('DIAG:8')"
    )
    .replace(
      "[void][Reflection.Assembly]::Load('System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')",
      "[void][Reflection.Assembly]::Load('System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')\n$diagErr.WriteLine('DIAG:81')"
    )
    .replace(
      "[void][Reflection.Assembly]::Load('System.Web.Extensions, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35')",
      "[void][Reflection.Assembly]::Load('System.Web.Extensions, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35')\n$diagErr.WriteLine('DIAG:82')"
    )
    .replace(
      "$isAdmin = (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
      "$isAdmin = (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)\n$diagErr.WriteLine('DIAG:83')"
    )
    .replace(
      "$stdout.WriteLine('READY')",
      "$diagErr.WriteLine('DIAG:9')\n$stdout.WriteLine('READY')"
    )
    .replace(
      "while ($null -ne ($line = $stdin.ReadLine())) {",
      "while ($null -ne ($line = $stdin.ReadLine())) { $diagErr.WriteLine('DIAG:10')"
    )
    .replace(
      "    $inputJson = $jsonSer.DeserializeObject($line)",
      "    $inputJson = $jsonSer.DeserializeObject($line)\n    $diagErr.WriteLine('DIAG:11')"
    )
    .replace(
      "    if ($op -eq 'verify' -or $op -eq 'create') {",
      "    if ($op -eq 'verify' -or $op -eq 'create') {\n      $diagErr.WriteLine('DIAG:12')"
    )
    .replace(
      "    $sandboxAttrs = [IO.File]::GetAttributes($sandboxRoot)",
      "    $sandboxAttrs = [IO.File]::GetAttributes($sandboxRoot)\n    $diagErr.WriteLine('DIAG:13')"
    )
    .replace(
      "    $sandboxAcl = [IO.Directory]::GetAccessControl($sandboxRoot)",
      "    $diagErr.WriteLine('DIAG:14')\n    $sandboxAcl = [IO.Directory]::GetAccessControl($sandboxRoot)\n    $diagErr.WriteLine('DIAG:15')"
    )
    .replace(
      "    [IO.Directory]::SetAccessControl($private, $security)",
      "    $diagErr.WriteLine('DIAG:16')\n    [IO.Directory]::SetAccessControl($private, $security)\n    $diagErr.WriteLine('DIAG:17')"
    )
    .replace(
      "  CheckPrivate $private $true",
      "  $diagErr.WriteLine('DIAG:18')\n  CheckPrivate $private $true\n  $diagErr.WriteLine('DIAG:19')"
    )
    .replace(
      "      $stdout.WriteLine('OK:ok')",
      "      $diagErr.WriteLine('DIAG:20')\n      $stdout.WriteLine('OK:ok')"
    )
    .replace(
      "    $stdout.WriteLine('ERR')",
      "    $diagErr.WriteLine('DIAG:21')\n    $stdout.WriteLine('ERR')"
    );
}

function createWindowsBridge() {
  const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || "C:\\Windows";
  const diag = Boolean(process.env.LOCALMCP_TEST_BOT_NAMESPACE);
  const scriptSource = diag ? buildWindowsDiagScript(WINDOWS_SCRIPT) : WINDOWS_SCRIPT;
  const scriptEncoded = Buffer.from(scriptSource, "utf16le").toString("base64");
  const sab = new SharedArrayBuffer(512 * 1024);
  const ctrl = new Int32Array(sab, 0, 8);
  const payload = new Uint8Array(sab, 32);
  let closed = false;
  const worker = new Worker(new URL("./win-ps-bridge.worker.mjs", import.meta.url), {
    workerData: { sab, systemRoot, scriptEncoded, diag },
    execArgv: [],
  });
  const wakeFailed = () => {
    closed = true;
    Atomics.store(ctrl, 1, 0);
    Atomics.store(ctrl, 0, 3);
    Atomics.notify(ctrl, 0, 1);
  };
  worker.unref();
  worker.on("error", wakeFailed);
  worker.on("exit", wakeFailed);
  let warmed = false;
  return {
    call(input, waitMs = 15000) {
      if (closed) throw unavailable();
      const line = JSON.stringify(input);
      Atomics.store(ctrl, 1, 0);
      Atomics.store(ctrl, 0, 0);
      worker.postMessage(line);
      const waitResult = Atomics.wait(ctrl, 0, 0, waitMs);
      const statusVal = Atomics.load(ctrl, 0);
      if (waitResult === "timed-out" || statusVal !== 2) {
        if (diag) {
          console.error(`[win-ps-bridge] op=${input?.operation || "?"} wait=${waitResult} status=${statusVal} stage=${Atomics.load(ctrl, 2)} exit=${Atomics.load(ctrl, 3)}`);
        }
        const err = unavailable();
        if (waitResult === "timed-out") err.bridgeTimedOut = true;
        throw err;
      }
      warmed = true;
      const len = Atomics.load(ctrl, 1);
      if (len < 0 || len > payload.byteLength) throw unavailable();
      return Buffer.from(payload.subarray(0, len)).toString("utf8").trim();
    },
    isWarmed() {
      return warmed;
    },
    close() {
      if (closed) return;
      closed = true;
      const childPid = Atomics.load(ctrl, 4);
      try { worker.postMessage(null); } catch {}
      if (childPid > 0) {
        try { process.kill(childPid); } catch {}
      }
      try { void worker.terminate(); } catch {}
    },
  };
}

function assertNoLinks(file) {
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1)) throw unavailable();
}

function privateFiles(directory) {
  const allow = new Set(["authority.sqlite", "authority.sqlite-wal", "authority.sqlite-shm", "authority.sqlite-journal", ".authority.key"]);
  for (const name of readdirSync(directory)) {
    if (!allow.has(name)) throw unavailable();
    const entry = path.join(directory, name);
    assertNoLinks(entry);
    if (!statSync(entry).isFile()) throw unavailable();
  }
}

function verifyPosixAcl(target, isPrivate, { allowStickyWrite = false } = {}) {
  const executable = "/usr/bin/getfacl";
  const exe = lstatSync(executable);
  if (!exe.isFile() || exe.isSymbolicLink() || exe.uid !== 0 || (exe.mode & 0o022)) throw unavailable();
  const acl = spawnSync(executable, ["-cp", "--", target], { encoding: "utf8", timeout: 3000, maxBuffer: 32 * 1024, windowsHide: true });
  if (acl.status !== 0 || acl.error) throw unavailable();
  for (const line of String(acl.stdout || "").split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^(?:default:)?(user|group|other|mask):([^:]*):([rwx-]{3})(?:\s|$)/);
    if (!match) throw unavailable();
    if (match[2] && match[3].includes("w")) throw unavailable();
    const isDefault = line.startsWith("default:");
    if ((!allowStickyWrite || isDefault) && (match[1] === "group" || match[1] === "other") && match[3].includes("w")) throw unavailable();
    if (isPrivate && ((match[2] && match[3] !== "---") || ((match[1] === "group" || match[1] === "other") && match[3] !== "---"))) throw unavailable();
  }
}

function verifyMacAcl(target) {
  const result = spawnSync("/bin/ls", ["-ldne", "--", target], { encoding: "utf8", timeout: 3000, maxBuffer: 32 * 1024, windowsHide: true });
  if (result.status !== 0 || result.error) throw unavailable();
  const lines = String(result.stdout || "").trimEnd().split(/\r?\n/);
  if (!lines[0] || !/^[bcdlps-][rwxStTs-]{9}[+@ ]?\s/.test(lines[0])) throw unavailable();
  // A deny-only ACL cannot grant another user access. Reject all grants and
  // unrecognized output rather than guessing principal or effective rights.
  for (const line of lines.slice(1)) {
    if (!/^\s*\d+:\s+\S+\s+deny\s+\S/.test(line)) throw unavailable();
  }
}

function verifyMacVolume(target, needsWritable) {
  const df = spawnSync("/bin/df", ["-P", target], { encoding: "utf8", timeout: 3000, maxBuffer: 32 * 1024, windowsHide: true });
  if (df.status !== 0 || df.error) throw unavailable();
  const lines = String(df.stdout || "").trim().split(/\r?\n/);
  const device = String(lines.at(-1) || "").trim().split(/\s+/)[0];
  if (!/^\/dev\/disk\d+(?:s\d+)*$/.test(device)) throw unavailable();
  const info = spawnSync("/usr/sbin/diskutil", ["info", "-plist", device], { timeout: 5000, maxBuffer: 128 * 1024, windowsHide: true });
  if (info.status !== 0 || info.error) throw unavailable();
  const json = spawnSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], { input: info.stdout, encoding: "utf8", timeout: 3000, maxBuffer: 128 * 1024, windowsHide: true });
  if (json.status !== 0 || json.error) throw unavailable();
  let item;
  try { item = JSON.parse(json.stdout); } catch { throw unavailable(); }
  if (item.DeviceNode !== device || item.Internal !== true || item.Removable !== false ||
      (needsWritable && item.WritableVolume !== true) || !["apfs", "hfs"].includes(String(item.FilesystemType || "").toLowerCase())) throw unavailable();
}

function verifyPosix(directory, home, { privateDir = true, allowTestTmpfs = false } = {}) {
  if (!["linux", "darwin"].includes(process.platform) || typeof process.getuid !== "function") throw unavailable();
  const uid = process.getuid();
  const knownLocal = new Set([0xef53, 0x58465342, 0x9123683e]); // ext, XFS, Btrfs
  if (allowTestTmpfs) knownLocal.add(0x01021994); // tmpfs (verified test sandboxes under /tmp only)
  const verifiedDevices = new Set();
  let current = directory;
  while (true) {
    assertNoLinks(current);
    const st = statSync(current);
    const isPrivateLeaf = privateDir && current === directory;
    const allowStickyParent = allowTestTmpfs && !isPrivateLeaf && current !== directory && st.uid === 0 && (st.mode & 0o1000) !== 0;
    if (!st.isDirectory() || ![0, uid].includes(st.uid) || (!allowStickyParent && (st.mode & 0o022))) throw unavailable();
    if (process.platform === "linux") {
      if (!knownLocal.has(Number(statfsSync(current).type) >>> 0)) throw unavailable();
      verifyPosixAcl(current, isPrivateLeaf, { allowStickyWrite: allowStickyParent });
    } else {
      if (!verifiedDevices.has(st.dev)) { verifyMacVolume(current, current === directory); verifiedDevices.add(st.dev); }
      verifyMacAcl(current);
    }
    if (current === directory && (st.uid !== uid || (privateDir && (st.mode & 0o077)))) throw unavailable();
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const relative = path.relative(home, directory);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw unavailable();
  if (privateDir) {
    privateFiles(directory);
    for (const name of readdirSync(directory)) {
      const file = path.join(directory, name);
      const st = statSync(file);
      if (st.uid !== uid || (st.mode & 0o077)) throw unavailable();
      if (process.platform === "linux") verifyPosixAcl(file, true);
      else verifyMacAcl(file);
    }
  }
}

function loadPrivateFileKey(directory) {
  const keyPath = path.join(directory, ".authority.key");
  if (!existsSync(keyPath)) {
    const fd = openSync(keyPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    try { writeFileSync(fd, randomBytes(32)); fsyncSync(fd); } finally { closeSync(fd); }
  }
  assertNoLinks(keyPath);
  const key = readFileSync(keyPath);
  if (key.length !== 32) throw unavailable();
  return key;
}

function openAuthority({ homeDir = os.userInfo().homedir, testNamespace = "", testSandboxRoot = "" } = {}) {
  let db;
  let fileKey;
  let winBridge = null;
  const runWindows = (input) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!winBridge) winBridge = createWindowsBridge();
      try {
        const waitMs = attempt === 0 ? (winBridge.isWarmed() ? 15000 : 30000) : 45000;
        return winBridge.call(input, waitMs);
      } catch (err) {
        // Security rejections (ERR) fail closed immediately; retry once only if PowerShell stalled.
        if (!err?.bridgeTimedOut || attempt === 1) throw err;
        try { winBridge.close(); } catch {}
        winBridge = null;
      }
    }
    throw unavailable();
  };
  try {
    const realHome = realpathSync(os.userInfo().homedir);
    const samePath = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
    let profile;
    let directory;
    let verifiedSandbox = "";
    if (testNamespace) {
      if (!/^[a-f0-9]{32}$/.test(testNamespace) || typeof testSandboxRoot !== "string" || !testSandboxRoot.trim()) throw unavailable();
      if (lstatSync(testSandboxRoot).isSymbolicLink() || !lstatSync(testSandboxRoot).isDirectory()) throw unavailable();
      profile = realpathSync(testSandboxRoot);
      const realLocalMcp = path.join(realHome, ".local-mcp");
      const relToLocalMcp = path.relative(realLocalMcp, profile);
      const insideRealLocalMcp = relToLocalMcp === "" || (!relToLocalMcp.startsWith(`..${path.sep}`) && relToLocalMcp !== ".." && !path.isAbsolute(relToLocalMcp));
      if (samePath(profile, realHome) || samePath(profile, path.join(realHome, "AppData", "Local")) || samePath(profile, path.join(realHome, "Library", "Application Support")) || insideRealLocalMcp) {
        throw unavailable();
      }
      verifiedSandbox = profile;
      const folderName = process.platform === "win32" || process.platform === "darwin"
        ? `LocalMCP-BotAuthority-Test-${testNamespace}`
        : `.localmcp-bot-authority-test-${testNamespace}`;
      directory = path.join(profile, folderName);
    } else {
      if (testSandboxRoot) throw unavailable();
      profile = realHome;
      const supplied = realpathSync(String(homeDir));
      if (!samePath(profile, supplied)) throw unavailable();
      directory = process.platform === "win32"
        ? path.join(profile, "AppData", "Local", "LocalMCP-BotAuthority")
        : process.platform === "darwin"
          ? path.join(profile, "Library", "Application Support", "LocalMCP-BotAuthority")
          : path.join(profile, ".localmcp-bot-authority");
    }
    if (process.platform === "win32") {
      if (runWindows({ operation: "create", home: profile, directory, testNamespace, testSandboxRoot: verifiedSandbox }) !== "ok") throw unavailable();
    } else if (["linux", "darwin"].includes(process.platform)) {
      // Verify existing parents before creating even an empty private directory.
      const parent = path.dirname(directory);
      verifyPosix(parent, path.dirname(parent), { privateDir: false, allowTestTmpfs: Boolean(testNamespace) });
      if (!existsSync(directory)) mkdirSync(directory, { mode: 0o700 });
    } else throw unavailable();
    const identities = new Map();
    let attachedUiDb = null;
    let closed = false;
    const verify = () => {
      try {
        if (closed) throw unavailable();
        if (process.platform === "win32") {
          if (runWindows({ operation: "verify", home: profile, directory, testNamespace, testSandboxRoot: verifiedSandbox }) !== "ok") throw unavailable();
          privateFiles(directory);
        } else verifyPosix(directory, profile, { allowTestTmpfs: Boolean(testNamespace) });
        for (const file of [directory, ...["authority.sqlite", ".authority.key"].map((name) => path.join(directory, name))]) {
          if (!existsSync(file)) {
            if (identities.has(file)) throw unavailable();
            continue;
          }
          const st = statSync(file, { bigint: true });
          const identity = `${st.dev}:${st.ino}`;
          if (st.ino === 0n || (identities.has(file) && identities.get(file) !== identity)) throw unavailable();
          identities.set(file, identity);
        }
        if (attachedUiDb) {
          const uiDir = path.dirname(attachedUiDb.path);
          if (lstatSync(uiDir).isSymbolicLink() || !lstatSync(uiDir).isDirectory()) throw unavailable();
          assertNoLinks(attachedUiDb.path);
          const uiStat = statSync(attachedUiDb.path, { bigint: true });
          if (uiStat.ino === 0n || `${uiStat.dev}:${uiStat.ino}` !== attachedUiDb.identity) throw unavailable();
          for (const suffix of ["-wal", "-shm", "-journal"]) {
            const sidecar = `${attachedUiDb.path}${suffix}`;
            if (existsSync(sidecar)) {
              assertNoLinks(sidecar);
              if (!lstatSync(sidecar).isFile()) throw unavailable();
            }
          }
        }
      } catch { throw unavailable(); }
    };
    verify();
    if (["linux", "darwin"].includes(process.platform)) { fileKey = loadPrivateFileKey(directory); verify(); }
    const filePath = path.join(directory, "authority.sqlite");
    if (!existsSync(filePath)) {
      const fd = openSync(filePath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      closeSync(fd);
    }
    verify();
    db = new DatabaseSync(filePath);
    db.exec("PRAGMA temp_store = MEMORY; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 3000;");
    verify();
    const seal = (value) => {
      verify();
      if (fileKey) {
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", fileKey, iv);
        cipher.setAAD(Buffer.from("LocalMCP external Bot authority v1", "utf8"));
        const ciphertext = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
        return `private-file:v1:${Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64")}`;
      }
      const encoded = Buffer.from(String(value), "utf8").toString("base64");
      return `dpapi:v1:${runWindows({ operation: "seal", value: encoded })}`;
    };
    const unseal = (value) => {
      verify();
      if (fileKey) {
        try {
          if (!String(value).startsWith("private-file:v1:")) throw unavailable();
          const bytes = Buffer.from(String(value).slice(16), "base64");
          if (bytes.length < 28) throw unavailable();
          const decipher = createDecipheriv("aes-256-gcm", fileKey, bytes.subarray(0, 12));
          decipher.setAAD(Buffer.from("LocalMCP external Bot authority v1", "utf8"));
          decipher.setAuthTag(bytes.subarray(12, 28));
          return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
        } catch { throw unavailable(); }
      }
      if (!String(value).startsWith("dpapi:v1:")) throw unavailable();
      const encoded = runWindows({ operation: "unseal", value: String(value).slice(9) });
      return Buffer.from(encoded, "base64").toString("utf8");
    };
    const attachRoomDb = (uiDbPath) => {
      if (!uiDbPath || uiDbPath === ":memory:") return false;
      if (typeof uiDbPath !== "string" || !path.isAbsolute(uiDbPath)) throw unavailable();
      const uiDir = path.dirname(uiDbPath);
      if (lstatSync(uiDir).isSymbolicLink() || !lstatSync(uiDir).isDirectory()) throw unavailable();
      assertNoLinks(uiDbPath);
      const resolvedUi = realpathSync(uiDbPath);
      if (attachedUiDb) {
        if (samePath(attachedUiDb.path, resolvedUi)) { verify(); return true; }
        throw unavailable();
      }
      const st = statSync(resolvedUi, { bigint: true });
      if (st.ino === 0n) throw unavailable();
      attachedUiDb = { path: resolvedUi, identity: `${st.dev}:${st.ino}` };
      verify();
      db.exec(`ATTACH DATABASE '${resolvedUi.replace(/'/g, "''")}' AS ui_db;`);
      db.exec("PRAGMA ui_db.synchronous = FULL; PRAGMA ui_db.busy_timeout = 3000;");
      if (String(db.prepare("PRAGMA ui_db.journal_mode").get()?.journal_mode || "").toLowerCase() !== "wal") throw unavailable();
      verify();
      return true;
    };
    return { db, filePath, verify, seal, unseal, attachRoomDb, isRoomDbAttached: () => Boolean(attachedUiDb), close() { if (!closed) { closed = true; try { db.close(); } finally { fileKey?.fill(0); winBridge?.close(); } } } };
  } catch {
    try { db?.close(); } catch {}
    winBridge?.close();
    fileKey?.fill(0);
    throw unavailable();
  }
}

/** Open only a per-user, local authority database. Never accept a data directory from callers. */
export function openPrivateBotAuthority(options = {}) {
  return openAuthority({ homeDir: options.homeDir });
}

export function hasPrivateBotAuthority() {
  const profile = os.userInfo().homedir;
  const directory = process.platform === "win32" ? path.join(profile, "AppData", "Local", "LocalMCP-BotAuthority") :
    process.platform === "darwin" ? path.join(profile, "Library", "Application Support", "LocalMCP-BotAuthority") :
    path.join(profile, ".localmcp-bot-authority");
  return existsSync(path.join(directory, "authority.sqlite"));
}

// Test sandboxes use an explicit verified temporary directory and never
// touch the real OS user profile. The production entry point never accepts these.
export function openPrivateBotAuthorityTestSandbox(testNamespace, { sandboxRoot = "" } = {}) {
  if (!/^[a-f0-9]{32}$/.test(String(testNamespace || "")) || typeof sandboxRoot !== "string" || !sandboxRoot.trim()) throw unavailable();
  return openAuthority({ testNamespace, testSandboxRoot: sandboxRoot });
}
