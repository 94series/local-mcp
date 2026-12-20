import { spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { constants, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, statSync, statfsSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const ERROR_CODE = "BOT_PRIVATE_AUTHORITY_UNAVAILABLE";

function unavailable() {
  const error = new Error("The local private Bot authority could not be verified.");
  error.code = ERROR_CODE;
  return error;
}

// The PowerShell program is constant. The requested path or protected value is
// sent over stdin, never interpolated into the command line or environment.
const WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$inputJson = [Console]::In.ReadToEnd() | ConvertFrom-Json
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$user = $identity.User
$system = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')
$admin = 'S-1-5-32-544'
function SamePath([string]$a, [string]$b) {
  return [string]::Equals([IO.Path]::GetFullPath($a).TrimEnd('\'), [IO.Path]::GetFullPath($b).TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)
}
function AclSid($rule) { return $rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value }
function CheckParent([string]$p, [bool]$root) {
  $item = Get-Item -LiteralPath $p -Force
  if (-not $item.PSIsContainer -or (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { throw 'unsafe directory' }
  $acl = Get-Acl -LiteralPath $p
  $owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
  $trustedInstaller = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
  if ($owner -ne $user.Value -and $owner -ne $system.Value -and $owner -ne $admin -and $owner -ne $trustedInstaller) { throw 'unsafe parent owner' }
  foreach ($rule in $acl.Access) {
    if ($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) { continue }
    $sid = AclSid $rule
    if ($sid -eq $user.Value -or $sid -eq $system.Value -or $sid -eq $admin) { continue }
    $mask = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$rule.FileSystemRights), 0)
    # The system drive root may allow creating new unrelated names, but must
    # not allow deletion/replacement of an existing child or changing its ACL.
    $danger = if ($root) { [uint32]0x500D0152 } else { [uint32]0x500D0156 }
    if (($mask -band $danger) -ne 0) { throw 'unsafe parent permissions' }
  }
}
function CheckPrivate([string]$p, [bool]$directory) {
  $item = Get-Item -LiteralPath $p -Force
  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or $item.PSIsContainer -ne $directory) { throw 'unsafe private entry' }
  $acl = Get-Acl -LiteralPath $p
  if ($directory -and -not $acl.AreAccessRulesProtected) { throw 'unprotected private directory' }
  $owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
  if ($owner -ne $user.Value) { throw 'wrong owner' }
  $seenUser = $false
  foreach ($rule in $acl.Access) {
    $sid = AclSid $rule
    if ($sid -ne $user.Value -and $sid -ne $system.Value) { throw 'unexpected private principal' }
    if ($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow) { throw 'unexpected private rule' }
    if ($sid -eq $user.Value -and ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -eq [Security.AccessControl.FileSystemRights]::FullControl) { $seenUser = $true }
  }
  if (-not $seenUser) { throw 'missing owner access' }
}
function Verify([bool]$create) {
  $profile = [Environment]::GetFolderPath([Environment+SpecialFolder]::UserProfile)
  if (-not $profile -or -not (SamePath $profile $inputJson.home)) { throw 'invalid profile' }
  $root = [IO.Path]::GetPathRoot($profile)
  $drive = New-Object IO.DriveInfo($root)
  if ($drive.DriveType -ne [IO.DriveType]::Fixed -or $root.StartsWith('\\')) { throw 'non-local drive' }
  $local = Join-Path $profile 'AppData\Local'
  $name = 'LocalMCP-BotAuthority'
  if ($inputJson.testNamespace) {
    if ([string]$inputJson.testNamespace -notmatch '^[a-f0-9]{32}$') { throw 'invalid test namespace' }
    $name = "LocalMCP-BotAuthority-Test-$($inputJson.testNamespace)"
  }
  $private = Join-Path $local $name
  if (-not (SamePath $private $inputJson.directory)) { throw 'invalid private path' }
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
  if (-not (Test-Path -LiteralPath $private)) {
    if (-not $create) { throw 'missing private directory' }
    [IO.Directory]::CreateDirectory($private) | Out-Null
    $security = New-Object Security.AccessControl.DirectorySecurity
    $security.SetAccessRuleProtection($true, $false)
    $security.SetOwner($user)
    $inherit = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
    foreach ($principal in @($user, $system)) {
      $rule = New-Object Security.AccessControl.FileSystemAccessRule($principal, [Security.AccessControl.FileSystemRights]::FullControl, $inherit, [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow)
      $security.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $private -AclObject $security
  }
  CheckPrivate $private $true
  foreach ($item in (Get-ChildItem -LiteralPath $private -Force)) {
    if ($item.Name -notin @('authority.sqlite', 'authority.sqlite-wal', 'authority.sqlite-shm', 'authority.sqlite-journal')) { throw 'unexpected private file' }
    CheckPrivate $item.FullName $false
  }
}
try {
  if ($inputJson.operation -eq 'verify' -or $inputJson.operation -eq 'create') {
    Verify ($inputJson.operation -eq 'create')
    [Console]::Out.Write('ok')
  } elseif ($inputJson.operation -eq 'seal' -or $inputJson.operation -eq 'unseal') {
    Add-Type -AssemblyName System.Security
    $bytes = [Convert]::FromBase64String([string]$inputJson.value)
    $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
    if ($inputJson.operation -eq 'seal') { $result = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope) }
    else { $result = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, $scope) }
    [Console]::Out.Write([Convert]::ToBase64String($result))
  } else { throw 'unknown operation' }
} catch { exit 1 }
`;

function powershell(input) {
  const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || "C:\\Windows";
  const executable = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const encoded = Buffer.from(WINDOWS_SCRIPT, "utf16le").toString("base64");
  const result = spawnSync(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
    input: JSON.stringify(input), encoding: "utf8", windowsHide: true, timeout: 15000, maxBuffer: 64 * 1024,
    env: { ...process.env, PSModulePath: path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "Modules") },
  });
  if (result.status !== 0 || result.error) throw unavailable();
  return String(result.stdout || "").trim();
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

function verifyPosixAcl(target, isPrivate) {
  const executable = "/usr/bin/getfacl";
  const exe = lstatSync(executable);
  if (!exe.isFile() || exe.isSymbolicLink() || exe.uid !== 0 || (exe.mode & 0o022)) throw unavailable();
  const acl = spawnSync(executable, ["-cp", "--", target], { encoding: "utf8", timeout: 3000, maxBuffer: 32 * 1024 });
  if (acl.status !== 0 || acl.error) throw unavailable();
  for (const line of String(acl.stdout || "").split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^(?:default:)?(user|group|other|mask):([^:]*):([rwx-]{3})(?:\s|$)/);
    if (!match) throw unavailable();
    if (match[2] && match[3].includes("w")) throw unavailable();
    if ((match[1] === "group" || match[1] === "other") && match[3].includes("w")) throw unavailable();
    if (isPrivate && ((match[2] && match[3] !== "---") || ((match[1] === "group" || match[1] === "other") && match[3] !== "---"))) throw unavailable();
  }
}

function verifyMacAcl(target) {
  const result = spawnSync("/bin/ls", ["-ldne", "--", target], { encoding: "utf8", timeout: 3000, maxBuffer: 32 * 1024 });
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
  const df = spawnSync("/bin/df", ["-P", target], { encoding: "utf8", timeout: 3000, maxBuffer: 32 * 1024 });
  if (df.status !== 0 || df.error) throw unavailable();
  const lines = String(df.stdout || "").trim().split(/\r?\n/);
  const device = String(lines.at(-1) || "").trim().split(/\s+/)[0];
  if (!/^\/dev\/disk\d+(?:s\d+)*$/.test(device)) throw unavailable();
  const info = spawnSync("/usr/sbin/diskutil", ["info", "-plist", device], { timeout: 5000, maxBuffer: 128 * 1024 });
  if (info.status !== 0 || info.error) throw unavailable();
  const json = spawnSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], { input: info.stdout, encoding: "utf8", timeout: 3000, maxBuffer: 128 * 1024 });
  if (json.status !== 0 || json.error) throw unavailable();
  let item;
  try { item = JSON.parse(json.stdout); } catch { throw unavailable(); }
  if (item.DeviceNode !== device || item.Internal !== true || item.Removable !== false ||
      (needsWritable && item.WritableVolume !== true) || !["apfs", "hfs"].includes(String(item.FilesystemType || "").toLowerCase())) throw unavailable();
}

function verifyPosix(directory, home, { privateDir = true } = {}) {
  if (!["linux", "darwin"].includes(process.platform) || typeof process.getuid !== "function") throw unavailable();
  const uid = process.getuid();
  const knownLocal = new Set([0xef53, 0x58465342, 0x9123683e]); // ext, XFS, Btrfs
  const verifiedDevices = new Set();
  let current = directory;
  while (true) {
    assertNoLinks(current);
    const st = statSync(current);
    if (!st.isDirectory() || ![0, uid].includes(st.uid) || (st.mode & 0o022)) throw unavailable();
    if (process.platform === "linux") {
      if (!knownLocal.has(Number(statfsSync(current).type) >>> 0)) throw unavailable();
      verifyPosixAcl(current, privateDir && current === directory);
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

function openAuthority({ homeDir = os.userInfo().homedir, testNamespace = "" } = {}) {
  let db;
  let fileKey;
  try {
    const profile = realpathSync(os.userInfo().homedir);
    const supplied = realpathSync(String(homeDir));
    const same = process.platform === "win32" ? profile.toLowerCase() === supplied.toLowerCase() : profile === supplied;
    if (!same) throw unavailable();
    if (testNamespace && !/^[a-f0-9]{32}$/.test(testNamespace)) throw unavailable();
    const name = testNamespace ? `LocalMCP-BotAuthority-Test-${testNamespace}` : "LocalMCP-BotAuthority";
    const directory = process.platform === "win32"
      ? path.join(profile, "AppData", "Local", name)
      : process.platform === "darwin"
        ? path.join(profile, "Library", "Application Support", name)
        : path.join(profile, testNamespace ? `.localmcp-bot-authority-test-${testNamespace}` : ".localmcp-bot-authority");
    if (process.platform === "win32") {
      if (powershell({ operation: "create", home: profile, directory, testNamespace }) !== "ok") throw unavailable();
    } else if (["linux", "darwin"].includes(process.platform)) {
      // Verify existing parents before creating even an empty private directory.
      const parent = path.dirname(directory);
      verifyPosix(parent, path.dirname(parent), { privateDir: false });
      if (!existsSync(directory)) mkdirSync(directory, { mode: 0o700 });
    } else throw unavailable();
    const identities = new Map();
    let closed = false;
    const verify = () => {
      try {
        if (closed) throw unavailable();
        if (process.platform === "win32") {
          if (powershell({ operation: "verify", home: profile, directory, testNamespace }) !== "ok") throw unavailable();
          privateFiles(directory);
        } else verifyPosix(directory, profile);
        for (const file of [directory, ...["authority.sqlite", "authority.sqlite-wal", "authority.sqlite-shm", ".authority.key"].map((name) => path.join(directory, name))]) {
          if (!existsSync(file)) {
            if (identities.has(file)) throw unavailable();
            continue;
          }
          const st = statSync(file, { bigint: true });
          const identity = `${st.dev}:${st.ino}`;
          if (st.ino === 0n || (identities.has(file) && identities.get(file) !== identity)) throw unavailable();
          identities.set(file, identity);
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
    db.exec("PRAGMA temp_store = MEMORY; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;");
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
      return `dpapi:v1:${powershell({ operation: "seal", value: encoded })}`;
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
      const encoded = powershell({ operation: "unseal", value: String(value).slice(9) });
      return Buffer.from(encoded, "base64").toString("utf8");
    };
    return { db, filePath, verify, seal, unseal, close() { if (!closed) { closed = true; try { db.close(); } finally { fileKey?.fill(0); } } } };
  } catch {
    try { db?.close(); } catch {}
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

// Test sandboxes use a separate, random sibling under the same verified OS
// profile. The production entry point never accepts this namespace.
export function openPrivateBotAuthorityTestSandbox(testNamespace) {
  if (!/^[a-f0-9]{32}$/.test(String(testNamespace || ""))) throw unavailable();
  return openAuthority({ testNamespace });
}
