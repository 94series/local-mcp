import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, copyFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { isPathInside } from "./config.js";
import { probeSystemEverythingIpc, querySystemEverythingIpc } from "./everything-ipc.js";
import {
  DEFAULT_CONTENT_TEXT_EXTENSIONS,
  DEFAULT_EVERYTHING_PUSHDOWN_SKIP_DIRS,
  DEFAULT_SKIP_DIRS,
  KNOWN_EXTENSIONLESS_TEXT_FILES,
  enrichEntriesMetadata,
  extractStatMetadata,
  getRelativeDepth,
  isSkippedRelativePath,
  matchesDefaultContentTextFile,
  matchesExtensions,
  matchesFilePattern as defaultMatchesFilePattern,
  matchesFilePatternSpec,
  matchesFileType,
  matchesTimeFilters,
  normalizeExtensions,
  normalizeFileType,
  parseFilePatternSpec,
  parseNonNegativeInt,
  resolveActiveSkipDirs,
  sortSearchEntries,
  windowsFileTimeToMs,
} from "./search-filters.js";

const execFileAsync = promisify(execFile);

export const EVERYTHING_VERSION = "1.4.1.1032";
export const EVERYTHING_EMBEDDED_INSTANCE = "LocalMCPIndex";
export const EVERYTHING_DEFAULT_PORT = 22083;
export const DEFAULT_EMBEDDED_EVERYTHING_EXCLUDE_FOLDERS = Object.freeze([
  "WinSxS",
  "SoftwareDistribution",
  "Installer",
  "Temp",
  "node_modules",
  ".pnpm-store",
  "__pycache__",
  ".venv",
  "Cache",
  "Code Cache",
  "GPUCache",
  "$Recycle.Bin",
  "System Volume Information",
]);

export const EMBEDDED_EVERYTHING_STUCK_RETIRE_MS = 3 * 60 * 1000;
export const EMBEDDED_EVERYTHING_STUCK_MIN_FAILURES = 2;

let embeddedEverythingFailures = 0;
let embeddedEverythingCooldownUntil = 0;
let embeddedEverythingUnresponsiveSince = 0;

export function resetEmbeddedEverythingState() {
  embeddedEverythingFailures = 0;
  embeddedEverythingCooldownUntil = 0;
  embeddedEverythingUnresponsiveSince = 0;
}

function recordEmbeddedEverythingFailure(now = Date.now()) {
  embeddedEverythingFailures = Math.min(embeddedEverythingFailures + 1, 6);
  const backoffMs = Math.min(5 * 60 * 1000, 30_000 * Math.pow(2, embeddedEverythingFailures - 1));
  embeddedEverythingCooldownUntil = now + backoffMs;
}

export const EVERYTHING_ASSETS = {
  x64: {
    url: "https://www.voidtools.com/Everything-1.4.1.1032.x64.zip",
    zipSha256: "698df475ec44e638f66f1b6a32d28fea613cec78d3b6310e6abe53431eeb940c",
    exeSha256: "f191f756996a14a11e5445fa7103d302efd510cf2fbf920e6c0c8ed51d512e36",
    archiveEntry: "Everything.exe",
  },
  arm64: {
    url: "https://www.voidtools.com/Everything-1.4.1.1032.ARM64.zip",
    zipSha256: "23dca1a64574bf30c9988bbaf5f1d201a0ec7ee9a15e12270ae92a52183cccc8",
    exeSha256: "",
    archiveEntry: "EverythingARM64.exe",
  },
};

export const EVERYTHING_LICENSE_TEXT = `Everything ${EVERYTHING_VERSION}

Copyright (c) 2026 voidtools

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

Perl-Compatible Regular Expressions
Copyright (c) 1997-2012 University of Cambridge (BSD 3-Clause License)
`;

let provisionPromise = null;
let serviceCheckCache = { checkedAt: 0, running: false };
let posixToolCache = null;
let rgBinCache = null;
let resolvedTempDirsCache = null;
const localHttpProbeFailureCache = new Map();
const LOCAL_HTTP_PROBE_FAIL_TTL_MS = 30_000;

function sha256FileSync(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex").toLowerCase();
}

function isSubPath(rootDir, targetPath) {
  if (!rootDir || !targetPath) return false;
  if (process.platform === "win32") {
    const r = path.resolve(rootDir).toLowerCase();
    const t = path.resolve(targetPath).toLowerCase();
    return t === r || t.startsWith(r.endsWith("\\") ? r : `${r}\\`);
  }
  return isPathInside(rootDir, targetPath);
}

function relativeSubPath(rootDir, targetPath) {
  if (process.platform === "win32") {
    const r = path.resolve(rootDir);
    const t = path.resolve(targetPath);
    if (t.toLowerCase() === r.toLowerCase()) return "";
    const prefixLen = r.endsWith("\\") ? r.length : r.length + 1;
    if (t.toLowerCase().startsWith((r.endsWith("\\") ? r : `${r}\\`).toLowerCase())) {
      return t.slice(prefixLen).replaceAll("\\", "/");
    }
  }
  return path.relative(rootDir, targetPath).replaceAll("\\", "/");
}

function getResolvedTempDirs() {
  if (resolvedTempDirsCache !== null) return resolvedTempDirsCache;
  const dirs = [];
  try {
    const tmp = os.tmpdir();
    if (tmp) {
      dirs.push(tmp);
      try {
        const realTmp = (realpathSync.native ? realpathSync.native(tmp) : realpathSync(tmp));
        if (realTmp && realTmp.toLowerCase() !== tmp.toLowerCase()) {
          dirs.push(realTmp);
        }
      } catch {}
    }
  } catch {}
  resolvedTempDirsCache = dirs;
  return dirs;
}

function isTempPath(targetPath) {
  for (const tmp of getResolvedTempDirs()) {
    if (isSubPath(tmp, targetPath)) return true;
  }
  if (process.platform === "darwin") {
    const norm = String(targetPath || "");
    if (norm.startsWith("/tmp/") || norm.startsWith("/private/tmp/") || norm.startsWith("/private/var/folders/") || norm.startsWith("/var/folders/")) {
      return true;
    }
  }
  return false;
}

function hasDotSegment(relPath) {
  const parts = String(relPath || "").replaceAll("\\", "/").split("/");
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i];
    if (seg && seg.startsWith(".")) return true;
  }
  return false;
}

function hasHiddenOrSkippedSegment(relPath, skipDirs, isDirectory = false, includeHidden = false) {
  if (!includeHidden && hasDotSegment(relPath)) {
    return true;
  }
  return isSkippedRelativePath(relPath, isDirectory, skipDirs);
}

function readIniMap(iniPath) {
  const map = new Map();
  if (!iniPath || !existsSync(iniPath)) return map;
  try {
    const text = readFileSync(iniPath, "utf8").replace(/^\uFEFF/, "");
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith(";") || line.startsWith("[")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      map.set(line.slice(0, eq).trim().toLowerCase(), line.slice(eq + 1).trim());
    }
  } catch {}
  return map;
}

function discoverLocalEverythingHttpUrl() {
  const explicit = String(process.env.EVERYTHING_HTTP_URL || "").trim();
  if (explicit) {
    try {
      const parsed = new URL(explicit);
      if (parsed.protocol === "http:" && ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname)) {
        return `${parsed.origin}/`;
      }
    } catch {}
  }

  const candidates = [];
  if (process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, "Everything", "Everything.ini"));
    candidates.push(path.join(process.env.APPDATA, "Everything", "Everything-1.5a.ini"));
  }
  if (process.env.ProgramFiles) {
    candidates.push(path.join(process.env.ProgramFiles, "Everything", "Everything.ini"));
    candidates.push(path.join(process.env.ProgramFiles, "Everything 1.5a", "Everything-1.5a.ini"));
  }
  if (process.env["ProgramFiles(x86)"]) {
    candidates.push(path.join(process.env["ProgramFiles(x86)"], "Everything", "Everything.ini"));
  }

  for (const iniPath of candidates) {
    const values = readIniMap(iniPath);
    if (values.get("http_server_enabled") !== "1") continue;
    const port = Number(values.get("http_server_port") || "80");
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      return `http://127.0.0.1:${port}/`;
    }
  }
  return "";
}

async function fetchJsonWithTimeout(url, timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function probeEverythingHttp(baseUrl, timeoutMs = 900) {
  const data = await fetchJsonWithTimeout(`${baseUrl}?search=&offset=0&count=1&json=1`, timeoutMs);
  if (!data || typeof data !== "object") return { alive: false, total: 0 };
  return { alive: true, total: Number(data.totalResults) || 0 };
}

function isEverythingServiceRunning() {
  if (process.platform !== "win32") return false;
  const now = Date.now();
  if (now - serviceCheckCache.checkedAt < 60000) {
    return serviceCheckCache.running;
  }
  let running = false;
  try {
    const out = execFileSync("sc.exe", ["query", "Everything"], {
      encoding: "utf8",
      timeout: 2500,
      windowsHide: true,
    });
    running = /RUNNING/i.test(out);
  } catch {
    running = false;
  }
  serviceCheckCache = { checkedAt: now, running };
  return running;
}

export function resolveBundledEverythingExe(artifactDir = "") {
  if (process.platform !== "win32") return "";
  const explicit = String(process.env.LOCAL_MCP_EVERYTHING_BIN || "").trim();
  if (explicit && existsSync(explicit)) return explicit;

  const binDir = String(process.env.LOCAL_MCP_BIN_DIR || "").trim();
  const execResourcesBin = path.join(path.dirname(process.execPath), "resources", "bin", "Everything.exe");
  const managedBin = artifactDir ? path.join(artifactDir, "bin", "Everything.exe") : "";

  for (const candidate of [
    binDir ? path.join(binDir, "Everything.exe") : "",
    execResourcesBin,
    managedBin,
  ]) {
    if (!candidate || !existsSync(candidate)) continue;
    try {
      if (statSync(candidate).size > 200 * 1024) return candidate;
    } catch {}
  }
  return "";
}

export async function ensureManagedEverythingBinary(artifactDir) {
  if (process.platform !== "win32" || !artifactDir) return "";
  const existing = resolveBundledEverythingExe(artifactDir);
  if (existing) return existing;
  if (process.env.LOCAL_MCP_NO_AUTO_DOWNLOAD === "1") return "";

  if (provisionPromise) return provisionPromise;
  provisionPromise = (async () => {
    const archKey = process.arch === "arm64" ? "arm64" : "x64";
    const asset = EVERYTHING_ASSETS[archKey];
    const destDir = path.join(artifactDir, "bin");
    const destExe = path.join(destDir, "Everything.exe");
    const tmpDir = path.join(destDir, `_everything_dl_${process.pid}_${Date.now()}`);
    const zipPath = path.join(tmpDir, "everything.zip");

    mkdirSync(tmpDir, { recursive: true });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(asset.url, { redirect: "follow", signal: controller.signal });
      if (!response.ok) return "";
      const buf = Buffer.from(await response.arrayBuffer());
      const zipHash = createHash("sha256").update(buf).digest("hex").toLowerCase();
      if (asset.zipSha256 && zipHash !== asset.zipSha256) {
        return "";
      }
      writeFileSync(zipPath, buf);
      execFileSync("tar.exe", ["-xf", zipPath, "-C", tmpDir], {
        timeout: 15000,
        windowsHide: true,
      });
      const extracted = path.join(tmpDir, asset.archiveEntry);
      if (!existsSync(extracted)) return "";
      if (asset.exeSha256 && sha256FileSync(extracted) !== asset.exeSha256) {
        return "";
      }
      mkdirSync(destDir, { recursive: true });
      copyFileSync(extracted, destExe);
      writeFileSync(path.join(destDir, "everything-LICENSE.txt"), EVERYTHING_LICENSE_TEXT, "utf8");
      return destExe;
    } catch {
      return "";
    } finally {
      clearTimeout(timer);
      try {
        rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
      provisionPromise = null;
    }
  })();

  return provisionPromise;
}

function isRawDriveRoot(dirPath) {
  return /^[a-zA-Z]:\\$/i.test(String(dirPath || "").trim());
}

export function computeEmbeddedFolderScopes(allowedRoots = []) {
  const scopes = new Set();
  const home = os.homedir();
  if (home && existsSync(home)) {
    const resolvedHome = path.resolve(home);
    if (!isRawDriveRoot(resolvedHome)) scopes.add(resolvedHome);
  }

  for (const raw of allowedRoots) {
    if (!raw || !existsSync(raw)) continue;
    const resolved = path.resolve(raw);
    if (isRawDriveRoot(resolved)) continue;
    scopes.add(resolved);
  }

  const sorted = Array.from(scopes).sort((a, b) => a.length - b.length);
  const deduped = [];
  for (const candidate of sorted) {
    if (deduped.some((parent) => isSubPath(parent, candidate))) continue;
    deduped.push(candidate);
  }
  return deduped;
}

export function buildEmbeddedEverythingIniLines({
  port = EVERYTHING_DEFAULT_PORT,
  serviceRunning = false,
  folders = [],
  excludeFolders = DEFAULT_EMBEDDED_EVERYTHING_EXCLUDE_FOLDERS,
} = {}) {
  const validFolders = Array.isArray(folders)
    ? folders.map((f) => String(f || "").trim()).filter((f) => f && !isRawDriveRoot(f))
    : [];
  const useFolderOnlyMode = !serviceRunning && validFolders.length > 0;
  const escapedExcludes = excludeFolders
    .map((f) => String(f || "").trim())
    .filter(Boolean)
    .map((f) => `"${f.replaceAll("\\", "\\\\")}"`)
    .join(",");

  const iniLines = [
    "[Everything]",
    "app_data=0",
    "run_as_admin=0",
    "show_tray_icon=0",
    "allow_http_server=1",
    "http_server_enabled=1",
    "http_server_bindings=127.0.0.1",
    `http_server_port=${port}`,
    "http_server_allow_file_download=0",
    `auto_include_fixed_volumes=${useFolderOnlyMode ? "0" : "1"}`,
    "exclude_list_enabled=1",
    "exclude_system_files_and_folders=1",
    `exclude_folders=${escapedExcludes}`,
    "fast_size_sort=0",
    "fast_date_modified_sort=0",
    "fast_path_sort=0",
    "fast_extension_sort=0",
    "index_date_created=0",
    "index_attributes=0",
  ];
  if (useFolderOnlyMode) {
    const escaped = validFolders.map((f) => `"${f.replaceAll("\\", "\\\\")}"`).join(",");
    iniLines.push(`folders=${escaped}`);
  }
  return iniLines;
}

function parseEverythingIniList(rawValue = "") {
  const text = String(rawValue || "").trim();
  if (!text) return [];
  const items = [];
  let i = 0;
  while (i < text.length) {
    while (i < text.length && (text[i] === "," || text[i] === " " || text[i] === "\t")) i += 1;
    if (i >= text.length) break;
    if (text[i] === '"') {
      i += 1;
      let val = "";
      while (i < text.length) {
        const ch = text[i];
        if (ch === "\\" && i + 1 < text.length) {
          val += text[i + 1];
          i += 2;
          continue;
        }
        if (ch === '"') {
          i += 1;
          break;
        }
        val += ch;
        i += 1;
      }
      if (val.trim()) items.push(val.trim());
    } else {
      const start = i;
      while (i < text.length && text[i] !== ",") i += 1;
      const val = text.slice(start, i).trim();
      if (val) items.push(val);
    }
  }
  return items;
}

export function inspectEmbeddedEverythingIni(iniPathOrMap, { serviceRunning = false } = {}) {
  const values = iniPathOrMap instanceof Map ? iniPathOrMap : readIniMap(iniPathOrMap);
  if (values.size === 0) {
    return { needsMigration: false, reasons: [] };
  }
  const reasons = [];
  const folders = parseEverythingIniList(values.get("folders"));
  const autoFixed = values.get("auto_include_fixed_volumes");
  const excludeEnabled = values.get("exclude_list_enabled");
  const excludeFolders = parseEverythingIniList(values.get("exclude_folders"));

  if (folders.length > 0 && autoFixed === "1") {
    reasons.push("double_index_volumes_and_folders");
  }
  if (folders.some((f) => isRawDriveRoot(f))) {
    reasons.push("raw_drive_root_folder");
  }
  if (serviceRunning && folders.length > 0) {
    reasons.push("stale_folder_fallback_with_service");
  }
  if (excludeEnabled !== "1" || excludeFolders.length === 0) {
    reasons.push("missing_exclude_list");
  }
  return {
    needsMigration: reasons.length > 0,
    reasons,
  };
}

export function isLocalMcpIndexCommandLine(commandLine, exeName = "") {
  const cleanExe = String(exeName || "").trim();
  if (cleanExe && cleanExe.toLowerCase() !== "everything.exe") return false;
  const cmd = String(commandLine || "").trim();
  if (!cmd) return false;
  if (!cleanExe && !/\beverything\.exe\b/i.test(cmd)) return false;
  return new RegExp(`(?:^|\\s)-instance(?:\\s+|=)["']?${EVERYTHING_EMBEDDED_INSTANCE}["']?(?:\\s|$)`, "i").test(cmd);
}

export function parseLocalMcpIndexPids(stdout = "") {
  const raw = String(stdout || "").trim();
  if (!raw) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const pids = new Set();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const pid = Number(row.ProcessId);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (!isLocalMcpIndexCommandLine(row.CommandLine, row.Name)) continue;
    pids.add(pid);
  }
  return Array.from(pids);
}

export async function findEmbeddedEverythingPids({ execFn = execFileAsync } = {}) {
  if (process.platform !== "win32") return [];
  try {
    const { stdout } = await execFn(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name='Everything.exe'\" | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress",
      ],
      { timeout: 4000, windowsHide: true }
    );
    return parseLocalMcpIndexPids(stdout);
  } catch {
    return [];
  }
}

function findSeedEverythingDb() {
  const candidates = [];
  if (process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, "Everything", "Everything.db"));
  }
  if (process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, "Everything", "Everything.db"));
  }
  for (const p of candidates) {
    try {
      if (existsSync(p) && statSync(p).size > 0) return p;
    } catch {}
  }
  return "";
}

function isRootCoveredByEmbedded(rootDir, meta) {
  if (!meta) return false;
  if (meta.serviceRunning) return /^[a-zA-Z]:\\/.test(rootDir);
  if (!Array.isArray(meta.folders) || meta.folders.length === 0) return false;
  return meta.folders.some((folder) => isSubPath(folder, rootDir));
}

function resolvePersistentEverythingDir(artifactDir = "") {
  if (process.env.LOCAL_MCP_EVERYTHING_RUNTIME_DIR) {
    return path.resolve(process.env.LOCAL_MCP_EVERYTHING_RUNTIME_DIR);
  }
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  if (localAppData) {
    return path.join(localAppData, "local-mcp", "everything");
  }
  return path.join(artifactDir || os.tmpdir(), "everything");
}

export async function ensureEmbeddedEverythingServer({
  artifactDir,
  allowedRoots,
  serverDir: serverDirOverride = "",
  exePath: exePathOverride = "",
  probeFn = probeEverythingHttp,
  findPidsFn = findEmbeddedEverythingPids,
  retireFn = retireRedundantEmbeddedEverything,
  execFn = execFileAsync,
  serviceRunningFn = isEverythingServiceRunning,
  computeFoldersFn = computeEmbeddedFolderScopes,
  nowFn = () => Date.now(),
  stuckRetireMs = EMBEDDED_EVERYTHING_STUCK_RETIRE_MS,
  stuckMinFailures = EMBEDDED_EVERYTHING_STUCK_MIN_FAILURES,
  readinessTimeoutMs = 2200,
  readinessPollMs = 220,
} = {}) {
  if (process.env.LOCAL_MCP_FORCE_FAST_SEARCH !== "1" && !serverDirOverride) {
    if (process.env.CI || (artifactDir && isTempPath(artifactDir))) {
      return null;
    }
  }
  const port = Number(process.env.LOCAL_MCP_EVERYTHING_PORT) || EVERYTHING_DEFAULT_PORT;
  const baseUrl = `http://127.0.0.1:${port}/`;
  const serverDir = serverDirOverride ? path.resolve(serverDirOverride) : resolvePersistentEverythingDir(artifactDir);
  const metaPath = path.join(serverDir, "scope-meta.json");
  const instanceIni = path.join(serverDir, `Everything-${EVERYTHING_EMBEDDED_INSTANCE}.ini`);
  const dbPath = path.join(serverDir, `Everything-${EVERYTHING_EMBEDDED_INSTANCE}.db`);

  const readMeta = () => {
    try {
      return existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : null;
    } catch {
      return null;
    }
  };

  const now = nowFn();
  const serviceRunning = Boolean(serviceRunningFn());
  const folders = computeFoldersFn(allowedRoots);
  const meta = { serviceRunning, folders, port, updatedAt: new Date(now).toISOString() };
  const iniInspection = inspectEmbeddedEverythingIni(instanceIni, { serviceRunning });

  const initialProbe = await probeFn(baseUrl, 600);
  if (initialProbe.alive && initialProbe.total > 0 && !iniInspection.needsMigration) {
    resetEmbeddedEverythingState();
    return { baseUrl, meta: readMeta() || { serviceRunning, folders } };
  }

  if (now < embeddedEverythingCooldownUntil && !initialProbe.alive) {
    return null;
  }

  let shouldLaunch = false;
  if (iniInspection.needsMigration) {
    await retireFn(serverDir, { execFn, findPidsFn, probeFn }).catch(() => {});
    embeddedEverythingUnresponsiveSince = 0;
    const remainingPids = await findPidsFn({ execFn }).catch(() => []);
    if (remainingPids.length > 0) {
      recordEmbeddedEverythingFailure(now);
      return null;
    }
    if (!serviceRunning && folders.length === 0) {
      for (const staleFile of [instanceIni, metaPath]) {
        try {
          if (existsSync(staleFile)) rmSync(staleFile, { force: true });
        } catch {}
      }
      return null;
    }
    shouldLaunch = true;
  } else if (!initialProbe.alive) {
    const existingPids = await findPidsFn({ execFn }).catch(() => []);
    if (existingPids.length === 0) {
      embeddedEverythingUnresponsiveSince = 0;
      if (!serviceRunning && folders.length === 0) {
        return null;
      }
      shouldLaunch = true;
    } else {
      if (embeddedEverythingUnresponsiveSince === 0) {
        embeddedEverythingUnresponsiveSince = now;
      }
      const isStuck =
        now - embeddedEverythingUnresponsiveSince >= stuckRetireMs &&
        embeddedEverythingFailures >= stuckMinFailures;
      if (isStuck) {
        await retireFn(serverDir, { execFn, findPidsFn, probeFn }).catch(() => {});
        embeddedEverythingUnresponsiveSince = 0;
        const remainingPids = await findPidsFn({ execFn }).catch(() => []);
        if (remainingPids.length > 0) {
          recordEmbeddedEverythingFailure(now);
          return null;
        }
        if (!serviceRunning && folders.length === 0) {
          return null;
        }
        shouldLaunch = true;
      }
    }
  } else {
    embeddedEverythingUnresponsiveSince = 0;
  }

  if (shouldLaunch) {
    let exePath = exePathOverride || resolveBundledEverythingExe(artifactDir);
    if (!exePath) {
      exePath = await ensureManagedEverythingBinary(artifactDir);
    }
    if (!exePath) return null;

    mkdirSync(serverDir, { recursive: true });
    const localExePath = path.join(serverDir, "Everything.exe");
    try {
      if (
        path.resolve(localExePath) !== path.resolve(exePath) &&
        (!existsSync(localExePath) || statSync(localExePath).size !== statSync(exePath).size)
      ) {
        copyFileSync(exePath, localExePath);
      }
    } catch {}
    const runExe = existsSync(localExePath) ? localExePath : exePath;

    writeFileSync(
      path.join(serverDir, "Everything.ini"),
      "[Everything]\napp_data=0\nrun_as_admin=0\nallow_http_server=1\n",
      "utf8"
    );

    const iniLines = buildEmbeddedEverythingIniLines({ port, serviceRunning, folders });
    writeFileSync(instanceIni, `${iniLines.join("\n")}\n`, "utf8");
    writeFileSync(metaPath, JSON.stringify(meta, null, 2), "utf8");

    if (!existsSync(dbPath)) {
      const seedDb = findSeedEverythingDb();
      if (seedDb) {
        try {
          copyFileSync(seedDb, dbPath);
        } catch {}
      }
    }

    try {
      // Launch via async Start-Process (bInheritHandles=FALSE) so Everything never blocks the event loop or holds stdio pipes.
      const launchArgs = [
        "-instance",
        EVERYTHING_EMBEDDED_INSTANCE,
        "-startup",
        "-config",
        instanceIni,
        "-db",
        dbPath,
      ];
      await execFn(
        "powershell.exe",
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          buildEverythingLaunchPsCommand(),
        ],
        {
          timeout: 6000,
          windowsHide: true,
          env: {
            ...process.env,
            __MCP_EV_EXE: runExe,
            __MCP_EV_DIR: serverDir,
            __MCP_EV_ARGS: JSON.stringify(launchArgs),
          },
        }
      );
      embeddedEverythingUnresponsiveSince = now;
    } catch {
      recordEmbeddedEverythingFailure(now);
      return null;
    }
  }

  const deadline = nowFn() + readinessTimeoutMs;
  do {
    if (readinessPollMs > 0) {
      await new Promise((r) => setTimeout(r, readinessPollMs));
    }
    const probe = await probeFn(baseUrl, 700);
    if (probe.alive && probe.total > 0) {
      resetEmbeddedEverythingState();
      return { baseUrl, meta };
    }
    if (probe.alive) {
      embeddedEverythingUnresponsiveSince = 0;
    }
  } while (nowFn() < deadline);
  recordEmbeddedEverythingFailure(nowFn());
  return null;
}

const EVERYTHING_BATCH_SIZE = 500;
const MAX_EVERYTHING_SCAN = 10000;
const MAX_EVERYTHING_PAGES = 25;
const EVERYTHING_BUDGET_MS = 4000;
const MAX_STREAM_SCAN_LINES = 20000;
const MAX_CONTENT_CANDIDATES = 4000;
const MAX_SORT_CANDIDATES = 20000;
const MAX_EVERYTHING_PUSHDOWN_EXCLUSIONS = 20;
const MAX_EVERYTHING_PUSHDOWN_QUERY_CHARS = 800;

export function analyzeEverythingPushdown(rootDir, rawPattern, options = {}) {
  const rawRoots = Array.isArray(options?.rootDirs) && options.rootDirs.length > 0
    ? options.rootDirs.filter(Boolean)
    : [rootDir];
  const uniqueRoots = [];
  const seenRootLower = new Set();
  for (const r of rawRoots) {
    const clean = String(r || "").trim();
    if (!clean) continue;
    const key = clean.replace(/[\\/]+$/, "").toLowerCase();
    if (seenRootLower.has(key)) continue;
    seenRootLower.add(key);
    uniqueRoots.push(clean);
  }
  const effectiveRoots = uniqueRoots.length > 0 ? uniqueRoots : [rootDir];
  const rootPrefixes = effectiveRoots.map((r) => (r.endsWith("\\") ? r : `${r}\\`));
  const rootPrefix = rootPrefixes[0];
  const fileType = normalizeFileType(options?.fileType);
  const extensions = normalizeExtensions(options?.extensions);
  const skipSet = options?.skipDirs instanceof Set
    ? options.skipDirs
    : resolveActiveSkipDirs({ filterDirs: options?.filterDirs, excludeDirs: options?.excludeDirs });
  const rootSegs = new Set(
    effectiveRoots.flatMap((r) =>
      String(r || "")
        .split(/[\\/]+/)
        .filter(Boolean)
        .map((s) => s.toLowerCase())
    )
  );
  const rootPrefixLowers = rootPrefixes.map((p) => p.toLowerCase());

  const rootClause = rootPrefixes.length === 1
    ? `"${rootPrefix}"`
    : `<${rootPrefixes.map((p) => `"${p}"`).join("|")}>`;
  const parts = [rootClause];
  if (fileType === "file") {
    parts.push("file:");
  } else if (fileType === "dir") {
    parts.push("folder:");
  }
  if (skipSet.size > 0) {
    const pushedLower = new Set();
    let pushedCount = 0;
    let queryChars = parts.join(" ").length;
    const tryPushDir = (dir) => {
      if (pushedCount >= MAX_EVERYTHING_PUSHDOWN_EXCLUSIONS) return;
      const normDir = String(dir ?? "").trim().replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
      if (!normDir || /["*?\r\n]/.test(normDir)) return;
      const lowerKey = normDir.toLowerCase();
      if (pushedLower.has(lowerKey)) return;

      let token = "";
      if (!normDir.includes("/")) {
        if (rootSegs.has(lowerKey)) return;
        token = /\s/.test(normDir) ? `!"\\${normDir}\\"` : `!\\${normDir}\\`;
      } else {
        if (rootPrefixes.length > 1) return;
        const winDir = normDir.replaceAll("/", "\\");
        if (rootPrefixLowers.some((rp) => rp.includes(`\\${winDir.toLowerCase()}\\`))) return;
        const fullTarget = `${rootPrefix}${winDir}\\`;
        token = /\s/.test(fullTarget) ? `!"${fullTarget}"` : `!${fullTarget}`;
      }
      if (queryChars + 1 + token.length > MAX_EVERYTHING_PUSHDOWN_QUERY_CHARS) return;

      pushedLower.add(lowerKey);
      parts.push(token);
      queryChars += 1 + token.length;
      pushedCount += 1;
    };
    for (const dir of skipSet) {
      if (!DEFAULT_SKIP_DIRS.has(dir)) tryPushDir(dir);
    }
    for (const dir of DEFAULT_EVERYTHING_PUSHDOWN_SKIP_DIRS) {
      if (skipSet.has(dir)) tryPushDir(dir);
    }
    for (const dir of skipSet) {
      tryPushDir(dir);
    }
  }

  let extensionsExact = extensions.length === 0;
  if (extensions.length > 0 && fileType !== "dir") {
    const simpleExts = [];
    let allPushable = true;
    let allSingleDot = true;
    for (const ext of extensions) {
      if (ext.includes(".")) allSingleDot = false;
      const tail = ext.includes(".") ? ext.split(".").pop() : ext;
      if (tail && /^[a-z0-9_-]+$/i.test(tail)) {
        if (!simpleExts.includes(tail)) simpleExts.push(tail);
      } else {
        allPushable = false;
        break;
      }
    }
    if (allPushable && simpleExts.length > 0) {
      parts.push(`ext:${simpleExts.join(";")}`);
      extensionsExact = allSingleDot;
    }
  }

  const patternSpec = options?.patternSpec || parseFilePatternSpec(rawPattern, {
    keywords: options?.keywords,
    isRegex: Boolean(options?.isRegex),
  });
  const termToEverythingToken = (term) => {
    const cleanTerm = String(term || "").replaceAll("\\", "/").trim();
    if (!cleanTerm || cleanTerm === "*" || cleanTerm === "**" || cleanTerm === "**/*") {
      return { token: "", exact: true, safe: true };
    }
    if (cleanTerm.includes('"')) {
      return { token: "", exact: false, safe: false };
    }
    if (!/[*?]/.test(cleanTerm)) {
      const winClean = cleanTerm.replaceAll("/", "\\");
      return {
        token: winClean ? `path:"${winClean}"` : "",
        exact: !cleanTerm.includes("/"),
        safe: true,
      };
    }
    const baseSeg = cleanTerm.split("/").pop() || "";
    if (baseSeg && baseSeg !== "*" && baseSeg !== "**") {
      return {
        token: `"${baseSeg}"`,
        exact: !cleanTerm.includes("/") && !cleanTerm.includes("?"),
        safe: true,
      };
    }
    return { token: "", exact: false, safe: true };
  };

  let patternExact = false;
  let supersetSafe = true;

  for (const kw of patternSpec.keywords) {
    const mapped = termToEverythingToken(kw);
    if (!mapped.safe) supersetSafe = false;
    if (mapped.token) parts.push(mapped.token);
  }

  const pushBranches = patternSpec.pushdownBranches || [];
  if (!patternSpec.hasConcreteNeedle) {
    patternExact = true;
  } else if (patternSpec.regex && pushBranches.length === 0) {
    patternExact = false;
  } else if (pushBranches.length === 1) {
    const br = pushBranches[0];
    let allExact = br.length > 0;
    for (const term of br) {
      const mapped = termToEverythingToken(term);
      if (!mapped.safe) supersetSafe = false;
      if (!mapped.exact) allExact = false;
      if (mapped.token) parts.push(mapped.token);
    }
    patternExact = allExact && patternSpec.keywords.length === 0 && !patternSpec.regex;
  } else if (pushBranches.length > 1) {
    const renderedBranches = [];
    let allPushable = true;
    for (const br of pushBranches) {
      const brTokens = [];
      for (const term of br) {
        const mapped = termToEverythingToken(term);
        if (!mapped.safe) supersetSafe = false;
        if (mapped.token) brTokens.push(mapped.token);
      }
      if (brTokens.length === 0) {
        allPushable = false;
        break;
      }
      renderedBranches.push(brTokens.length === 1 ? brTokens[0] : `<${brTokens.join(" ")}>`);
    }
    if (allPushable && renderedBranches.length > 0) {
      const orExpr = `<${renderedBranches.join("|")}>`;
      if (orExpr.length <= MAX_EVERYTHING_PUSHDOWN_QUERY_CHARS) {
        parts.push(orExpr);
      }
    }
    patternExact = false;
  }

  return {
    query: parts.join(" "),
    supersetSafe,
    patternExact,
    extensionsExact,
  };
}

export function buildEverythingSearchQuery(rootDir, rawPattern, options = {}) {
  return analyzeEverythingPushdown(rootDir, rawPattern, options).query;
}

function mapSortByToEverythingParam(sortBy) {
  if (sortBy === "mtime") return "date_modified";
  if (sortBy === "ctime") return "date_created";
  if (sortBy === "size") return "size";
  if (sortBy === "name") return "name";
  return "";
}

async function createEverythingSession({
  rootDir,
  rootDirs = null,
  pattern,
  keywords = [],
  patternSpec = null,
  fileType = "file",
  extensions = [],
  sortBy = "name",
  sortOrder = "asc",
  skipDirs,
  artifactDir,
  allowedRoots,
}) {
  const isExplicitEnvHttp = Boolean(String(process.env.EVERYTHING_HTTP_URL || "").trim());
  const pushdown = analyzeEverythingPushdown(rootDir, pattern, {
    rootDirs,
    keywords,
    patternSpec,
    fileType,
    extensions,
    skipDirs,
  });
  const query = pushdown.query;
  const ipcDir = resolvePersistentEverythingDir(artifactDir);
  const ipcExpectedSort = (sortBy === "mtime" || sortBy === "ctime" || sortBy === "size" || sortBy === "name")
    ? sortBy
    : null;

  let baseUrl = discoverLocalEverythingHttpUrl();
  let useLocalHttp = false;
  if (baseUrl) {
    const failedAt = !isExplicitEnvHttp ? (localHttpProbeFailureCache.get(baseUrl) || 0) : 0;
    if (failedAt && Date.now() - failedAt < LOCAL_HTTP_PROBE_FAIL_TTL_MS) {
      baseUrl = "";
    } else {
      const probe = await probeEverythingHttp(baseUrl, 700);
      if (probe.alive && probe.total > 0) {
        localHttpProbeFailureCache.delete(baseUrl);
        useLocalHttp = true;
      } else {
        if (!isExplicitEnvHttp) {
          localHttpProbeFailureCache.set(baseUrl, Date.now());
        }
        baseUrl = "";
      }
    }
  }

  if (!useLocalHttp) {
    const probeIpc = await probeSystemEverythingIpc(ipcDir);
    if (probeIpc) {
      return {
        engine: "everything",
        isIpc: true,
        pushdown,
        engineSortedBy: ipcExpectedSort,
        async fetchPage(pageOffset, pageCount) {
          return querySystemEverythingIpc({
            query,
            maxResults: pageCount,
            offset: pageOffset,
            fileType,
            sortBy,
            sortOrder,
            baseDir: ipcDir,
          });
        },
      };
    }
  }

  if (!useLocalHttp) {
    if (process.env.LOCAL_MCP_ALLOW_EMBEDDED_EVERYTHING !== "1") {
      return null;
    }
    const embedded = await ensureEmbeddedEverythingServer({ artifactDir, allowedRoots });
    if (!embedded) return null;
    if (!isRootCoveredByEmbedded(rootDir, embedded.meta)) {
      return null;
    }
    baseUrl = embedded.baseUrl;
  }

  const evSort = mapSortByToEverythingParam(sortBy);
  return {
    engine: "everything",
    isIpc: false,
    pushdown,
    engineSortedBy: evSort ? sortBy : null,
    async fetchPage(pageOffset, pageCount) {
      const params = new URLSearchParams({
        search: query,
        offset: String(Math.max(0, Math.trunc(pageOffset || 0))),
        count: String(Math.max(1, Math.trunc(pageCount || 300))),
        json: "1",
        path_column: "1",
        size_column: "1",
        date_modified_column: "1",
        date_created_column: "1",
      });
      if (evSort) {
        params.set("sort", evSort);
        params.set("ascending", sortOrder === "desc" ? "0" : "1");
      }
      const payload = await fetchJsonWithTimeout(`${baseUrl}?${params.toString()}`, 3500);
      if (!payload || !Array.isArray(payload.results)) return null;

      const items = [];
      for (const item of payload.results) {
        if (!item) continue;
        const isDirectory = item.type === "folder";
        if (!matchesFileType(isDirectory, fileType)) continue;
        const name = String(item.name || "");
        const parent = String(item.path || "");
        if (!name) continue;
        const fullPath = parent ? path.join(parent, name) : name;
        items.push({
          fullPath,
          isDirectory,
          mtimeMs: windowsFileTimeToMs(item.date_modified),
          birthtimeMs: windowsFileTimeToMs(item.date_created),
          size: isDirectory ? 0 : parseNonNegativeInt(item.size),
        });
      }

      const parsedTotal = Number(payload.totalResults);
      return {
        engine: "everything",
        paths: items.map((entry) => entry.fullPath),
        items,
        rawTotal: Number.isFinite(parsedTotal) && parsedTotal >= 0 ? parsedTotal : null,
        rawFetchedCount: payload.results.length,
        authoritativeZero: pushdown.supersetSafe,
        engineSortedBy: evSort ? sortBy : null,
      };
    },
  };
}

async function searchViaEverything(opts) {
  const session = await createEverythingSession(opts);
  if (!session) return null;
  return session.fetchPage(0, opts.fetchLimit);
}

function formatMdfindIso(ms, roundUp = false) {
  const secMs = roundUp ? Math.ceil(ms / 1000) * 1000 : Math.floor(ms / 1000) * 1000;
  return new Date(secMs).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function extractPatternMdfindClause(rawPattern, options = {}) {
  const sanitize = (s) => s.replace(/["\\]/g, "");
  const spec = options?.patternSpec || parseFilePatternSpec(rawPattern, {
    keywords: options?.keywords,
    isRegex: Boolean(options?.isRegex),
  });

  if (spec.isMultiTerm) {
    const terms = [];
    for (const kw of spec.allKeywords) {
      const clean = sanitize(kw.split("/").pop() || kw);
      if (clean && !terms.includes(clean)) terms.push(clean);
    }
    if (terms.length === 0) return null;
    const predicates = terms.slice(0, 12).map((t) => `kMDItemFSName == "*${t}*"c`);
    return {
      predicate: predicates.length === 1 ? predicates[0] : `(${predicates.join(" || ")})`,
      authoritativeZero: false,
    };
  }

  const pattern = String(rawPattern || "").replaceAll("\\", "/").trim();
  if (!pattern || pattern === "*" || pattern === "**" || pattern === "**/*") {
    return null;
  }

  if (!/[*?]/.test(pattern)) {
    const base = sanitize(pattern.split("/").pop() || pattern);
    if (!base) return null;
    const hasExt = base.includes(".") && !base.startsWith(".");
    return {
      predicate: `kMDItemFSName == "*${base}*"c`,
      authoritativeZero: !pattern.includes("/") && hasExt,
    };
  }

  const base = sanitize(pattern.split("/").pop() || "");
  if (!base || base === "*" || base === "**" || base.includes("?")) {
    return null;
  }
  return {
    predicate: `kMDItemFSName == "${base}"c`,
    authoritativeZero: !pattern.includes("/") || pattern.startsWith("**/"),
  };
}

export function extractMdfindSpec(rawPattern, options = {}) {
  const patternSpec = extractPatternMdfindClause(rawPattern, options);
  const extensions = normalizeExtensions(options?.extensions);
  const hasExplicitFileType = options?.fileType !== undefined && options?.fileType !== null && options?.fileType !== "";
  const fileType = normalizeFileType(options?.fileType);
  const modifiedAfterMs = Number.isFinite(options?.modifiedAfterMs) ? options.modifiedAfterMs : null;
  const modifiedBeforeMs = Number.isFinite(options?.modifiedBeforeMs) ? options.modifiedBeforeMs : null;
  const createdAfterMs = Number.isFinite(options?.createdAfterMs) ? options.createdAfterMs : null;
  const createdBeforeMs = Number.isFinite(options?.createdBeforeMs) ? options.createdBeforeMs : null;
  const hasTimeFilter = modifiedAfterMs !== null
    || modifiedBeforeMs !== null
    || createdAfterMs !== null
    || createdBeforeMs !== null;

  const hasExtendedOptions = extensions.length > 0
    || (hasExplicitFileType && fileType !== "file")
    || hasTimeFilter;

  const normalizedRawPattern = String(rawPattern || "").replaceAll("\\", "/").trim();
  const hasUnpushedRawPattern = Boolean(normalizedRawPattern)
    && !["*", "**", "**/*"].includes(normalizedRawPattern)
    && !patternSpec;

  if (!hasExtendedOptions) {
    return patternSpec;
  }

  const clauses = [];
  let authoritativeZero = patternSpec ? patternSpec.authoritativeZero : !hasUnpushedRawPattern;

  if (patternSpec) {
    clauses.push(patternSpec.predicate);
  }
  if (extensions.length > 0) {
    const sanitize = (s) => s.replace(/["\\]/g, "");
    const extClauses = extensions
      .map((ext) => sanitize(ext))
      .filter(Boolean)
      .map((ext) => `kMDItemFSName == "*.${ext}"c`);
    if (extClauses.length === 1) {
      clauses.push(extClauses[0]);
    } else if (extClauses.length > 1) {
      clauses.push(`(${extClauses.join(" || ")})`);
    }
  }
  if (fileType === "dir") {
    clauses.push('kMDItemContentType == "public.folder"');
    authoritativeZero = false;
  } else if (fileType === "any") {
    authoritativeZero = false;
  } else if (hasExplicitFileType) {
    clauses.push('kMDItemContentType != "public.folder"');
  }

  if (modifiedAfterMs !== null) {
    clauses.push(`kMDItemFSContentChangeDate >= $time.iso(${formatMdfindIso(modifiedAfterMs, false)})`);
    authoritativeZero = false;
  }
  if (modifiedBeforeMs !== null) {
    clauses.push(`kMDItemFSContentChangeDate <= $time.iso(${formatMdfindIso(modifiedBeforeMs, true)})`);
    authoritativeZero = false;
  }
  if (createdAfterMs !== null) {
    clauses.push(`kMDItemFSCreationDate >= $time.iso(${formatMdfindIso(createdAfterMs, false)})`);
    authoritativeZero = false;
  }
  if (createdBeforeMs !== null) {
    clauses.push(`kMDItemFSCreationDate <= $time.iso(${formatMdfindIso(createdBeforeMs, true)})`);
    authoritativeZero = false;
  }

  if (clauses.length === 0) return null;
  return {
    predicate: clauses.join(" && "),
    authoritativeZero,
  };
}

function streamSpawnLines(bin, args, { cwd = undefined, timeoutMs = 4000, maxLines = MAX_STREAM_SCAN_LINES, onLine }) {
  return new Promise((resolve) => {
    let settled = false;
    let linesRead = 0;
    let stoppedEarly = false;
    let hitLineCap = false;
    let timedOut = false;
    let spawnError = null;
    let stderrText = "";
    let remainder = "";

    let child;
    try {
      child = spawn(bin, args, {
        ...(cwd ? { cwd } : {}),
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({
        linesRead: 0,
        stoppedEarly: false,
        hitLineCap: false,
        timedOut: false,
        exitCode: 1,
        stderr: err instanceof Error ? err.message : String(err),
        spawnError: err,
      });
      return;
    }

    const terminateChild = () => {
      try { child.kill("SIGTERM"); } catch {}
      setTimeout(() => {
        try { if (!child.killed) child.kill("SIGKILL"); } catch {}
      }, 200).unref?.();
    };

    const finish = (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        linesRead,
        stoppedEarly,
        hitLineCap,
        timedOut,
        exitCode,
        stderr: stderrText,
        spawnError,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminateChild();
    }, timeoutMs);
    timer.unref?.();

    const processLine = (line) => {
      if (!line || stoppedEarly || hitLineCap || timedOut) return;
      linesRead += 1;
      const keepGoing = onLine(line);
      if (keepGoing === false) {
        stoppedEarly = true;
        terminateChild();
        return;
      }
      if (linesRead >= maxLines) {
        hitLineCap = true;
        terminateChild();
      }
    };

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      if (stoppedEarly || hitLineCap || timedOut) return;
      remainder += chunk;
      const parts = remainder.split(/\r?\n/);
      remainder = parts.pop() || "";
      for (const line of parts) {
        processLine(line);
        if (stoppedEarly || hitLineCap || timedOut) break;
      }
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk) => {
      if (stderrText.length < 4096) {
        stderrText += chunk.slice(0, 4096 - stderrText.length);
      }
    });

    child.once("error", (err) => {
      spawnError = err;
      finish(1);
    });

    child.once("close", (code) => {
      if (remainder && !stoppedEarly && !hitLineCap && !timedOut) {
        processLine(remainder);
      }
      finish(typeof code === "number" ? code : 1);
    });
  });
}

async function searchViaMdfind({
  rootDir,
  pattern,
  fileType = "file",
  extensions = [],
  modifiedAfterMs = null,
  modifiedBeforeMs = null,
  createdAfterMs = null,
  createdBeforeMs = null,
  fetchLimit = 300,
  streamFilter = null,
}) {
  const mdfindBin = "/usr/bin/mdfind";
  if (!existsSync(mdfindBin)) return null;
  const spec = extractMdfindSpec(pattern, {
    fileType,
    extensions,
    modifiedAfterMs,
    modifiedBeforeMs,
    createdAfterMs,
    createdBeforeMs,
  });
  if (!spec) return null;

  if (!streamFilter) {
    try {
      const { stdout } = await execFileAsync(mdfindBin, ["-onlyin", rootDir, spec.predicate], {
        maxBuffer: 16 * 1024 * 1024,
        timeout: 4000,
        windowsHide: true,
      });
      const lines = stdout.split(/\r?\n/).filter(Boolean);
      const items = [];
      let inspectedLines = 0;
      for (const line of lines) {
        if (items.length >= fetchLimit) break;
        inspectedLines += 1;
        try {
          const info = statSync(line);
          const meta = extractStatMetadata(info);
          if (!matchesFileType(meta.isDirectory, fileType)) continue;
          items.push({ fullPath: line, ...meta });
        } catch {}
      }
      return {
        engine: "mdfind",
        paths: items.map((entry) => entry.fullPath),
        items,
        rawTotal: lines.length,
        rawFetchedCount: inspectedLines,
        authoritativeZero: spec.authoritativeZero,
        engineSortedBy: null,
      };
    } catch {
      return null;
    }
  }

  const items = [];
  let unreadableFiles = 0;
  let hitCollectCap = false;
  const maxLines = streamFilter.maxLines ?? MAX_STREAM_SCAN_LINES;
  const res = await streamSpawnLines(mdfindBin, ["-onlyin", rootDir, spec.predicate], {
    timeoutMs: 4000,
    maxLines,
    onLine: (line) => {
      const candidateMeta = streamFilter.prefilterPath(line);
      if (!candidateMeta) return true;
      let info;
      try {
        info = statSync(line);
      } catch (err) {
        if (err && err.code && err.code !== "ENOENT") unreadableFiles += 1;
        return true;
      }
      const meta = extractStatMetadata(info);
      if (!matchesFileType(meta.isDirectory, fileType)) return true;
      if (hasHiddenOrSkippedSegment(candidateMeta.relPath, streamFilter.skipDirs, meta.isDirectory, Boolean(streamFilter.includeHidden))) {
        return true;
      }
      if (!streamFilter.matchesTime(meta)) return true;
      items.push({
        path: candidateMeta.relPath,
        fullPath: line,
        ...meta,
      });
      if (!streamFilter.collectAll && items.length >= streamFilter.targetCount) {
        return false;
      }
      if (streamFilter.collectAll && items.length >= streamFilter.maxCollect) {
        hitCollectCap = true;
        return false;
      }
      return true;
    },
  });

  if (res.spawnError || res.timedOut) return null;
  if (!res.stoppedEarly && !res.hitLineCap && !hitCollectCap && res.exitCode !== 0) {
    return null;
  }
  const exhausted = !res.stoppedEarly && !res.hitLineCap && !hitCollectCap;
  if (!exhausted && (streamFilter.collectAll || items.length < streamFilter.targetCount)) {
    return null;
  }
  return {
    engine: "mdfind",
    items,
    exhausted,
    unreadableFiles,
    authoritativeZero: Boolean(spec.authoritativeZero && exhausted),
    engineSortedBy: null,
  };
}

function detectLinuxLocateBin() {
  if (posixToolCache !== null) return posixToolCache;
  for (const bin of ["/usr/bin/plocate", "/bin/plocate", "/usr/local/bin/plocate", "/usr/bin/locate"]) {
    if (existsSync(bin)) {
      posixToolCache = bin;
      return bin;
    }
  }
  posixToolCache = "";
  return "";
}

export async function searchViaLocate({
  rootDir,
  fileType = "file",
  fetchLimit = 300,
  bin = detectLinuxLocateBin(),
  streamFilter = null,
}) {
  if (!bin) return null;
  const prefix = rootDir.endsWith("/") ? rootDir : `${rootDir}/`;

  if (!streamFilter) {
    try {
      // Ask for one extra row so truncation is detectable: locate filters by
      // path prefix only, while pattern/extension/time filters run afterwards.
      // Without the extra row a capped result looked complete (rawTotal equaled
      // the fetched count) and matches past the cap were silently lost.
      const { stdout } = await execFileAsync(bin, ["-i", "-l", String(fetchLimit + 1), "--", prefix], {
        maxBuffer: 16 * 1024 * 1024,
        timeout: 4000,
        windowsHide: true,
      });
      const allLines = stdout.split(/\r?\n/).filter(Boolean);
      const lines = allLines.slice(0, fetchLimit);
      const items = [];
      for (const line of lines) {
        if (!isPathInside(rootDir, line)) continue;
        try {
          const info = statSync(line);
          const meta = extractStatMetadata(info);
          if (!matchesFileType(meta.isDirectory, fileType)) continue;
          items.push({ fullPath: line, ...meta });
        } catch {}
      }
      return {
        engine: path.basename(bin),
        paths: items.map((entry) => entry.fullPath),
        items,
        rawTotal: allLines.length,
        rawFetchedCount: lines.length,
        authoritativeZero: false,
        engineSortedBy: null,
      };
    } catch {
      return null;
    }
  }

  const items = [];
  let unreadableFiles = 0;
  let hitCollectCap = false;
  const maxLines = streamFilter.maxLines ?? MAX_STREAM_SCAN_LINES;
  const res = await streamSpawnLines(bin, ["-i", "-l", String(maxLines + 1), "--", prefix], {
    timeoutMs: 4000,
    maxLines,
    onLine: (line) => {
      if (!isPathInside(rootDir, line)) return true;
      const candidateMeta = streamFilter.prefilterPath(line);
      if (!candidateMeta) return true;
      let info;
      try {
        info = statSync(line);
      } catch (err) {
        if (err && err.code && err.code !== "ENOENT") unreadableFiles += 1;
        return true;
      }
      const meta = extractStatMetadata(info);
      if (!matchesFileType(meta.isDirectory, fileType)) return true;
      if (hasHiddenOrSkippedSegment(candidateMeta.relPath, streamFilter.skipDirs, meta.isDirectory, Boolean(streamFilter.includeHidden))) {
        return true;
      }
      if (!streamFilter.matchesTime(meta)) return true;
      items.push({
        path: candidateMeta.relPath,
        fullPath: line,
        ...meta,
      });
      if (!streamFilter.collectAll && items.length >= streamFilter.targetCount) {
        return false;
      }
      if (streamFilter.collectAll && items.length >= streamFilter.maxCollect) {
        hitCollectCap = true;
        return false;
      }
      return true;
    },
  });

  if (res.spawnError || res.timedOut) return null;
  // plocate/locate exits 1 with empty stderr when 0 entries match the prefix.
  if (!res.stoppedEarly && !res.hitLineCap && !hitCollectCap && res.exitCode !== 0 && res.stderr.trim().length > 0) {
    return null;
  }
  const exhausted = !res.stoppedEarly && !res.hitLineCap && !hitCollectCap;
  if (!exhausted && (streamFilter.collectAll || items.length < streamFilter.targetCount)) {
    return null;
  }
  return {
    engine: path.basename(bin),
    items,
    exhausted,
    unreadableFiles,
    authoritativeZero: false,
    engineSortedBy: null,
  };
}

export async function fastSearchCandidateFiles({
  rootDir,
  rootDirs = null,
  pattern,
  keywords = [],
  patternSpec = null,
  includeHidden = false,
  hasExplicitIncludeHidden = false,
  maxResults = 150,
  offset = 0,
  forContentScan = false,
  fileType = "file",
  extensions = [],
  modifiedAfterMs = null,
  modifiedBeforeMs = null,
  createdAfterMs = null,
  createdBeforeMs = null,
  maxDepth = null,
  sortBy = "name",
  sortOrder = "asc",
  needsFullSort = false,
  assertPublicPath,
  matchesFilePattern,
  skipDirs,
  filterDirs = true,
  excludeDirs = [],
  artifactDir = "",
  allowedRoots = [],
}) {
  if (process.env.LOCAL_MCP_DISABLE_FAST_SEARCH === "1") return null;
  const effectiveRoots = Array.isArray(rootDirs) && rootDirs.length > 0
    ? rootDirs.filter(Boolean)
    : [rootDir];
  const isMultiRoot = effectiveRoots.length > 1;
  if (process.env.LOCAL_MCP_FORCE_FAST_SEARCH !== "1" && effectiveRoots.every((r) => isTempPath(r))) return null;
  if (maxDepth !== null && maxDepth <= 2 && process.env.LOCAL_MCP_FORCE_FAST_SEARCH !== "1") {
    return null;
  }

  const effectivePatternSpec = patternSpec || parseFilePatternSpec(pattern, { keywords });
  const matchPatternFn = typeof matchesFilePattern === "function"
    ? (relPath, fileName) => matchesFilePattern(relPath, fileName, patternSpec ? effectivePatternSpec : pattern)
    : (relPath, fileName) => matchesFilePatternSpec(relPath, fileName, effectivePatternSpec);

  const activeSkipDirs = skipDirs instanceof Set
    ? skipDirs
    : resolveActiveSkipDirs({ filterDirs, excludeDirs });
  const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0));
  const normalizedFileType = normalizeFileType(fileType);
  const normalizedExtensions = normalizeExtensions(extensions);
  const hasTimeFilter = modifiedAfterMs !== null
    || modifiedBeforeMs !== null
    || createdAfterMs !== null
    || createdBeforeMs !== null;
  const timeFilters = {
    hasTimeFilter,
    modifiedAfterMs,
    modifiedBeforeMs,
    createdAfterMs,
    createdBeforeMs,
  };
  const needsStatBeforeSlice = hasTimeFilter
    || sortBy === "mtime"
    || sortBy === "ctime"
    || sortBy === "size";
  const allowHiddenFallback = !includeHidden
    && !hasExplicitIncludeHidden
    && !forContentScan
    && Boolean(effectivePatternSpec?.hasConcreteNeedle);

  const prefilterPath = (candidatePath, isDirectoryHint = null) => {
    const matchedRoot = effectiveRoots.find((r) => isSubPath(r, candidatePath));
    if (!matchedRoot) return null;
    const relFromRoot = relativeSubPath(matchedRoot, candidatePath);
    if (!relFromRoot || relFromRoot.startsWith("..")) return null;
    if (maxDepth !== null && getRelativeDepth(relFromRoot) > maxDepth) return null;
    if (isDirectoryHint !== null && !matchesFileType(isDirectoryHint, normalizedFileType)) return null;
    if (isSkippedRelativePath(relFromRoot, Boolean(isDirectoryHint), activeSkipDirs)) return null;
    const isHiddenPath = hasDotSegment(relFromRoot);
    if (isHiddenPath && !includeHidden && !allowHiddenFallback) return null;
    try {
      assertPublicPath(candidatePath);
    } catch {
      return null;
    }
    const fileName = path.basename(candidatePath);
    if (!matchPatternFn(relFromRoot, fileName)) return null;
    if (!matchesExtensions(fileName, normalizedExtensions)) return null;
    const displayPath = isMultiRoot ? candidatePath.replaceAll("\\", "/") : relFromRoot;
    return { relPath: displayPath, fileName, isHiddenFallback: isHiddenPath && !includeHidden };
  };

  if (process.platform === "win32") {
    const session = await createEverythingSession({
      rootDir,
      rootDirs: effectiveRoots,
      pattern,
      keywords,
      patternSpec: effectivePatternSpec,
      fileType: normalizedFileType,
      extensions: normalizedExtensions,
      sortBy,
      sortOrder,
      skipDirs: activeSkipDirs,
      artifactDir,
      allowedRoots,
    });
    if (!session) return null;

    // Everything sort=name sorts by basename rather than relPath, so it
    // cannot substitute for global relPath sorting when needsFullSort is true.
    let everythingOrderMatches = session.engineSortedBy === sortBy
      && sortBy !== "name"
      && sortBy !== "relevance";
    let collectAll = forContentScan || (needsFullSort && !everythingOrderMatches);
    const targetCount = forContentScan ? MAX_CONTENT_CANDIDATES + 1 : safeOffset + maxResults + 1;

    let candidates = [];
    let hiddenFallbackCandidates = [];
    const MAX_HIDDEN_FALLBACK = 2000;
    let rawOffset = 0;
    let rawScanned = 0;
    let pages = 0;
    let exhausted = false;
    let prevSignature = "";
    const startedAt = Date.now();

    while (pages < MAX_EVERYTHING_PAGES && rawScanned < MAX_EVERYTHING_SCAN && Date.now() - startedAt < EVERYTHING_BUDGET_MS) {
      const remainingScan = MAX_EVERYTHING_SCAN - rawScanned;
      const batchSize = Math.min(EVERYTHING_BATCH_SIZE, remainingScan);
      if (batchSize <= 0) break;

      const page = await session.fetchPage(rawOffset, batchSize);
      if (!page) {
        if (pages === 0) return null;
        break;
      }
      pages += 1;
      if (session.isIpc && everythingOrderMatches && page.engineSortedBy !== sortBy) {
        // IPC fell back to v1 without native sorting; collect all matches for accurate client-side sort.
        everythingOrderMatches = false;
        collectAll = true;
      }

      const rawItems = Array.isArray(page.items)
        ? page.items
        : (page.paths || []).map((fullPath) => ({
            fullPath,
            isDirectory: normalizedFileType === "dir",
            mtimeMs: null,
            birthtimeMs: null,
            size: normalizedFileType === "dir" ? 0 : null,
          }));
      const batchFetched = Number.isFinite(page.rawFetchedCount) ? page.rawFetchedCount : rawItems.length;
      const rawTotal = Number.isFinite(page.rawTotal) ? page.rawTotal : null;

      const firstPath = rawItems[0]?.fullPath || "";
      const lastPath = rawItems[rawItems.length - 1]?.fullPath || "";
      const pageSig = `${batchFetched}:${firstPath}:${lastPath}`;
      if (rawOffset > 0 && batchFetched > 0 && pageSig === prevSignature) {
        // Server ignored offset and repeated the previous page; cannot advance safely.
        break;
      }
      prevSignature = pageSig;

      let batchCandidates = [];
      let batchHidden = [];
      for (const item of rawItems) {
        const metaPath = prefilterPath(item.fullPath, Boolean(item.isDirectory));
        if (!metaPath) continue;
        const entry = {
          path: metaPath.relPath,
          fullPath: item.fullPath,
          isDirectory: Boolean(item.isDirectory),
          mtimeMs: item.mtimeMs ?? null,
          birthtimeMs: item.birthtimeMs ?? null,
          size: item.size ?? null,
        };
        if (metaPath.isHiddenFallback) {
          if (hiddenFallbackCandidates.length + batchHidden.length < MAX_HIDDEN_FALLBACK) {
            batchHidden.push(entry);
          }
        } else {
          batchCandidates.push(entry);
        }
      }

      if (needsStatBeforeSlice && batchCandidates.length > 0) {
        batchCandidates = await enrichEntriesMetadata(batchCandidates, { concurrency: 16 });
        if (hasTimeFilter) {
          batchCandidates = batchCandidates.filter((entry) => matchesTimeFilters(entry, timeFilters));
        }
      }

      for (const entry of batchHidden) {
        hiddenFallbackCandidates.push(entry);
      }

      for (const entry of batchCandidates) {
        candidates.push(entry);
        if (!collectAll && candidates.length >= targetCount) {
          break;
        }
        if (forContentScan && candidates.length > MAX_CONTENT_CANDIDATES) {
          return null;
        }
        if (collectAll && candidates.length >= MAX_SORT_CANDIDATES) {
          break;
        }
      }

      rawScanned += batchFetched;
      rawOffset += batchFetched;

      const pageExhausted = rawTotal !== null
        ? rawOffset >= rawTotal
        : batchFetched < batchSize;
      if (pageExhausted) {
        exhausted = true;
        break;
      }

      if (batchFetched === 0 || batchFetched < batchSize) {
        // Server returned fewer rows than requested while rawTotal still reports more.
        break;
      }

      if (!collectAll && candidates.length >= targetCount) {
        break;
      }
      if (collectAll && candidates.length >= MAX_SORT_CANDIDATES) {
        break;
      }
    }

    let includedHiddenFallback = false;
    if (candidates.length === 0 && hiddenFallbackCandidates.length > 0 && exhausted) {
      if (needsStatBeforeSlice) {
        hiddenFallbackCandidates = await enrichEntriesMetadata(hiddenFallbackCandidates, { concurrency: 16 });
        if (hasTimeFilter) {
          hiddenFallbackCandidates = hiddenFallbackCandidates.filter((entry) => matchesTimeFilters(entry, timeFilters));
        }
      }
      if (hiddenFallbackCandidates.length > 0) {
        candidates = hiddenFallbackCandidates;
        includedHiddenFallback = true;
      }
    }

    if (forContentScan && !exhausted) {
      return null;
    }
    if (collectAll && !exhausted) {
      return null;
    }
    if (!collectAll && !exhausted && candidates.length < targetCount) {
      return null;
    }

    if (exhausted || needsFullSort) {
      candidates = sortSearchEntries(candidates, {
        sortBy,
        sortOrder,
        pattern,
        patternSpec: effectivePatternSpec,
      });
    }

    const paged = forContentScan ? candidates : candidates.slice(safeOffset, safeOffset + maxResults);
    const hasMore = !forContentScan && (!exhausted || candidates.length > safeOffset + maxResults);

    const enriched = !forContentScan && !needsStatBeforeSlice && paged.length > 0
      ? await enrichEntriesMetadata(paged, { concurrency: 16 })
      : paged;

    return {
      engine: session.engine,
      matches: enriched,
      truncated: hasMore,
      hasMore,
      nextOffset: hasMore ? safeOffset + enriched.length : null,
      includedHiddenFallback,
      authoritativeZero: Boolean(
        safeOffset === 0
        && candidates.length === 0
        && exhausted
        && session.pushdown.supersetSafe
        && !hasTimeFilter
        && maxDepth === null
      ),
      unreadableFiles: 0,
    };
  }

  // macOS Spotlight (mdfind) does not index dot-prefixed hidden directories; fall back to walk only on darwin.
  if (process.platform === "darwin" && includeHidden) {
    return null;
  }

  const collectAll = forContentScan || needsFullSort;
  const targetCount = forContentScan ? MAX_CONTENT_CANDIDATES + 1 : safeOffset + maxResults + 1;
  const maxCollect = forContentScan ? MAX_CONTENT_CANDIDATES + 1 : MAX_SORT_CANDIDATES;
  const streamFilter = {
    skipDirs: activeSkipDirs,
    includeHidden,
    collectAll,
    targetCount,
    maxCollect,
    maxLines: MAX_STREAM_SCAN_LINES,
    prefilterPath: (line) => {
      const res = prefilterPath(line, null);
      if (!res || res.isHiddenFallback) return null;
      return res;
    },
    matchesTime: (meta) => !hasTimeFilter || matchesTimeFilters(meta, timeFilters),
  };

  let raw = null;
  if (process.platform === "darwin") {
    raw = await searchViaMdfind({
      rootDir,
      pattern,
      fileType: normalizedFileType,
      extensions: normalizedExtensions,
      modifiedAfterMs,
      modifiedBeforeMs,
      createdAfterMs,
      createdBeforeMs,
      streamFilter,
    });
  } else if (process.platform === "linux") {
    raw = await searchViaLocate({
      rootDir,
      fileType: normalizedFileType,
      streamFilter,
    });
  }
  if (!raw) return null;

  let candidates = raw.items || [];
  if (forContentScan && (!raw.exhausted || candidates.length > MAX_CONTENT_CANDIDATES)) {
    return null;
  }

  if (raw.exhausted || needsFullSort) {
    candidates = sortSearchEntries(candidates, {
      sortBy,
      sortOrder,
      pattern,
      patternSpec: effectivePatternSpec,
    });
  }

  const paged = forContentScan ? candidates : candidates.slice(safeOffset, safeOffset + maxResults);
  const hasMore = !forContentScan && (!raw.exhausted || candidates.length > safeOffset + maxResults);

  return {
    engine: raw.engine,
    matches: paged,
    truncated: hasMore,
    hasMore,
    nextOffset: hasMore ? safeOffset + paged.length : null,
    includedHiddenFallback: false,
    authoritativeZero: Boolean(
      safeOffset === 0
      && candidates.length === 0
      && raw.authoritativeZero
      && raw.exhausted
      && !hasTimeFilter
      && maxDepth === null
    ),
    unreadableFiles: raw.unreadableFiles || 0,
  };
}

const RG_TIMEOUT_MS = 10_000;
const MAX_RG_STREAM_LINES = 200_000;
const RG_DEFAULT_TEXT_EXT_GLOB = `*.{${Array.from(DEFAULT_CONTENT_TEXT_EXTENSIONS).join(",")}}`;
const RG_DEFAULT_EXTENSIONLESS_GLOBS = Array.from(KNOWN_EXTENSIONLESS_TEXT_FILES);

export function detectRipgrepBin() {
  const override = String(process.env.LOCAL_MCP_RG_BIN || "").trim();
  if (override) return override;
  if (rgBinCache !== null) return rgBinCache;
  try {
    execFileSync("rg", ["--version"], {
      timeout: 1500,
      windowsHide: true,
      stdio: "ignore",
    });
    rgBinCache = "rg";
  } catch {
    rgBinCache = "";
  }
  return rgBinCache;
}

export function buildRipgrepArgs({
  query,
  isRegex = false,
  caseSensitive = false,
  pattern = "",
  extensions = [],
  applyDefaultContentTextFilter = false,
  includeHidden = false,
  maxDepth = null,
  maxFileBytes = 2 * 1024 * 1024,
  skipDirs = DEFAULT_SKIP_DIRS,
} = {}) {
  const args = [
    "--json",
    "--sort",
    "path",
    "--no-ignore",
    "--no-ignore-dot",
    "--no-ignore-vcs",
    "--no-follow",
    "--max-filesize",
    String(Math.max(1, Number(maxFileBytes) || 2 * 1024 * 1024)),
  ];
  if (includeHidden) {
    args.push("--hidden");
  }
  if (maxDepth !== null && Number.isFinite(Number(maxDepth)) && Number(maxDepth) >= 1) {
    args.push("--max-depth", String(Math.trunc(Number(maxDepth))));
  }
  if (!isRegex) {
    args.push("--fixed-strings");
  }
  args.push(caseSensitive ? "--case-sensitive" : "--ignore-case");

  // Positive include globs must come BEFORE negative exclude globs so excludes always take precedence in ripgrep.
  const normExts = normalizeExtensions(extensions);
  if (normExts.length > 0) {
    for (const ext of normExts) {
      const cleanExt = ext.replace(/^\.+/, "");
      if (cleanExt) args.push("--iglob", `*.${cleanExt}`);
    }
  } else if (applyDefaultContentTextFilter) {
    args.push("--iglob", RG_DEFAULT_TEXT_EXT_GLOB);
    for (const baseName of RG_DEFAULT_EXTENSIONLESS_GLOBS) {
      args.push("--iglob", baseName);
    }
  } else {
    const cleanPat = String(pattern || "").replaceAll("\\", "/").trim();
    if (
      cleanPat &&
      /[*?]/.test(cleanPat) &&
      !cleanPat.includes("/") &&
      !cleanPat.includes("|") &&
      !/[[\]{}!]/.test(cleanPat)
    ) {
      args.push("--iglob", cleanPat);
    }
  }

  const activeSkipDirs = skipDirs instanceof Set ? skipDirs : new Set(Array.isArray(skipDirs) ? skipDirs : []);
  for (const rawSkip of activeSkipDirs) {
    const clean = String(rawSkip || "").replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
    if (!clean || /[*?[\]{}!]/.test(clean)) continue;
    if (clean.includes("/")) {
      args.push("--glob", `!/${clean}/**`, "--glob", `!/${clean}`);
    } else {
      args.push("--glob", `!**/${clean}/**`, "--glob", `!${clean}/**`);
    }
  }

  args.push("--", String(query || ""), ".");
  return args;
}

export async function fastSearchContentWithRipgrep({
  rootDir,
  query,
  isRegex = false,
  caseSensitive = false,
  pattern = "",
  keywords = [],
  patternSpec = null,
  extensions = [],
  applyDefaultContentTextFilter = false,
  includeHidden = false,
  maxDepth = null,
  maxResults = 150,
  offset = 0,
  maxFileBytes = 2 * 1024 * 1024,
  skipDirs,
  filterDirs = true,
  excludeDirs = [],
  assertPublicPath,
  matchesFilePattern,
  bin = detectRipgrepBin(),
  timeoutMs = RG_TIMEOUT_MS,
} = {}) {
  if (process.env.LOCAL_MCP_DISABLE_FAST_SEARCH === "1" || process.env.LOCAL_MCP_DISABLE_RG === "1") {
    return null;
  }
  if (!bin || !rootDir) return null;
  const queryStr = String(query || "");
  if (!queryStr || queryStr.includes("\n") || queryStr.includes("\r")) return null;

  const activeSkipDirs =
    skipDirs instanceof Set ? skipDirs : resolveActiveSkipDirs({ filterDirs, excludeDirs });
  const normExts = normalizeExtensions(extensions);
  const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0));
  const safeMaxResults = Math.max(1, Math.min(500, Math.trunc(Number(maxResults) || 150)));
  const effectiveSpec = patternSpec || parseFilePatternSpec(pattern, { keywords });
  const args = buildRipgrepArgs({
    query: queryStr,
    isRegex,
    caseSensitive,
    pattern,
    extensions: normExts,
    applyDefaultContentTextFilter,
    includeHidden,
    maxDepth,
    maxFileBytes,
    skipDirs: activeSkipDirs,
  });

  const rawMatches = [];
  const uniqueMatchedFiles = new Set();
  const pathDecisionCache = new Map();
  let hitsSeen = 0;
  let truncated = false;
  let summarySearches = 0;
  let sawSummary = false;

  const evaluatePath = (rawRel) => {
    if (pathDecisionCache.has(rawRel)) return pathDecisionCache.get(rawRel);
    const fullPath = path.resolve(rootDir, rawRel);
    let decision = null;
    if (isSubPath(rootDir, fullPath)) {
      const relPath = relativeSubPath(rootDir, fullPath);
      if (
        relPath &&
        !relPath.startsWith("..") &&
        (maxDepth === null || getRelativeDepth(relPath) <= maxDepth) &&
        !hasHiddenOrSkippedSegment(relPath, activeSkipDirs, false, includeHidden)
      ) {
        let publicOk = true;
        if (typeof assertPublicPath === "function") {
          try {
            assertPublicPath(fullPath);
          } catch {
            publicOk = false;
          }
        }
        if (publicOk) {
          const fileName = path.basename(fullPath);
          const patternOk = typeof matchesFilePattern === "function"
            ? matchesFilePattern(relPath, fileName, patternSpec ? effectiveSpec : pattern)
            : defaultMatchesFilePattern(relPath, fileName, effectiveSpec);
          const extOk = normExts.length > 0
            ? matchesExtensions(fileName, normExts)
            : (!applyDefaultContentTextFilter || matchesDefaultContentTextFile(fileName));
          if (patternOk && extOk) {
            decision = { fullPath, relPath };
          }
        }
      }
    }
    if (pathDecisionCache.size > 4096) pathDecisionCache.clear();
    pathDecisionCache.set(rawRel, decision);
    return decision;
  };

  const run = await streamSpawnLines(bin, args, {
    cwd: rootDir,
    timeoutMs,
    maxLines: MAX_RG_STREAM_LINES,
    onLine: (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return true;
      }
      if (!msg || typeof msg !== "object") return true;
      if (msg.type === "summary") {
        sawSummary = true;
        summarySearches = Number(msg.data?.stats?.searches || 0);
        return true;
      }
      if (msg.type !== "match") return true;
      const rawRel = msg.data?.path?.text;
      if (!rawRel) return true;
      const evaluated = evaluatePath(rawRel);
      if (!evaluated) return true;
      const lineTextRaw = msg.data?.lines?.text;
      if (typeof lineTextRaw !== "string") return true;

      hitsSeen += 1;
      if (hitsSeen <= safeOffset) return true;
      if (rawMatches.length >= safeMaxResults) {
        truncated = true;
        return false;
      }
      const lineText = lineTextRaw.replace(/\r?\n$/, "");
      uniqueMatchedFiles.add(evaluated.fullPath);
      rawMatches.push({
        path: evaluated.relPath,
        fullPath: evaluated.fullPath,
        line: Number(msg.data?.line_number) || 1,
        text: lineText.length > 300 ? `${lineText.slice(0, 300)}...` : lineText,
      });
      return true;
    },
  });

  if (run.spawnError) {
    return null;
  }
  if (!run.timedOut && !run.stoppedEarly && run.exitCode !== 0 && run.exitCode !== 1) {
    const stderrLower = String(run.stderr || "").toLowerCase();
    const isFatalRgError =
      stderrLower.includes("regex parse error") ||
      stderrLower.includes("error parsing") ||
      stderrLower.includes("unrecognized") ||
      (!sawSummary && rawMatches.length === 0);
    if (isFatalRgError) {
      return null;
    }
  }
  if ((run.hitLineCap || run.timedOut) && !truncated) {
    truncated = true;
  }

  const fileList = Array.from(uniqueMatchedFiles).map((fullPath) => ({ fullPath }));
  const enrichedFiles = fileList.length > 0 ? await enrichEntriesMetadata(fileList, { concurrency: 16 }) : [];
  const metaByFullPath = new Map();
  for (const item of enrichedFiles) {
    metaByFullPath.set(item.fullPath, item);
  }

  const matches = rawMatches.map((m) => {
    const meta = metaByFullPath.get(m.fullPath) || { isDirectory: false, mtimeMs: null, birthtimeMs: null, size: null };
    return {
      path: m.path,
      line: m.line,
      text: m.text,
      isDirectory: false,
      mtimeMs: meta.mtimeMs ?? null,
      birthtimeMs: meta.birthtimeMs ?? null,
      size: meta.size ?? null,
    };
  });

  return {
    engine: "ripgrep",
    matches,
    truncated,
    timedOut: Boolean(run.timedOut),
    filesScanned: summarySearches > 0 ? summarySearches : uniqueMatchedFiles.size,
  };
}

export function buildEverythingLaunchPsCommand() {
  return [
    "$raw = $env:__MCP_EV_ARGS | ConvertFrom-Json -ErrorAction Stop;",
    "$q = New-Object 'System.Collections.Generic.Queue[object]';",
    "if ($null -ne $raw) { $q.Enqueue($raw) };",
    "$l = New-Object 'System.Collections.Generic.List[string]';",
    "while ($q.Count -gt 0) {",
    "  $x = $q.Dequeue();",
    "  if ($null -eq $x) { continue };",
    "  if ($x -is [string]) {",
    "    if ($x -eq '') { $l.Add('\"\"') }",
    "    elseif ($x -match '[\\s\"]') {",
    "      $esc = [regex]::Replace([regex]::Replace($x, '(\\\\*)\"', '$1$1\\\"'), '(\\\\+)$', '$1$1');",
    "      $l.Add('\"' + $esc + '\"')",
    "    } else { $l.Add($x) }",
    "  } elseif ($x -is [System.Collections.IEnumerable]) {",
    "    foreach ($s in $x) { if ($null -ne $s) { $q.Enqueue($s) } }",
    "  } else { $l.Add([string]$x) }",
    "};",
    "if ($l.Count -gt 0) { Start-Process -FilePath $env:__MCP_EV_EXE -ArgumentList ($l.ToArray() -join ' ') -WorkingDirectory $env:__MCP_EV_DIR -WindowStyle Hidden }",
  ].join(" ");
}

export async function retireRedundantEmbeddedEverything(
  serverDir = "",
  {
    execFn = execFileAsync,
    findPidsFn = findEmbeddedEverythingPids,
    probeFn = probeEverythingHttp,
    gracePolls = 4,
    graceIntervalMs = 350,
  } = {}
) {
  if (process.platform !== "win32" || !serverDir) {
    return { quitAttempted: false, terminatedPids: [], removedDb: false };
  }
  const dirExists = existsSync(serverDir);
  const dbPath = path.join(serverDir, `Everything-${EVERYTHING_EMBEDDED_INSTANCE}.db`);
  const tmpDbPath = `${dbPath}.tmp`;
  const localExePath = path.join(serverDir, "Everything.exe");
  const port = Number(process.env.LOCAL_MCP_EVERYTHING_PORT) || EVERYTHING_DEFAULT_PORT;
  const probe = await probeFn(`http://127.0.0.1:${port}/`, 350).catch(() => ({ alive: false }));
  const hasDb = dirExists && (existsSync(dbPath) || existsSync(tmpDbPath));
  const runningPids = await findPidsFn({ execFn }).catch(() => []);

  let quitAttempted = false;
  if ((probe.alive || hasDb || runningPids.length > 0) && dirExists && existsSync(localExePath)) {
    quitAttempted = true;
    try {
      await execFn(localExePath, ["-instance", EVERYTHING_EMBEDDED_INSTANCE, "-exit"], {
        timeout: 2500,
        windowsHide: true,
      });
    } catch {
      try {
        await execFn(localExePath, ["-instance", EVERYTHING_EMBEDDED_INSTANCE, "-quit"], {
          timeout: 2500,
          windowsHide: true,
        });
      } catch {}
    }
  }

  const terminatedPids = [];
  if (runningPids.length > 0) {
    let remainingPids = runningPids;
    const polls = quitAttempted ? Math.max(1, gracePolls) : 1;
    for (let i = 0; i < polls; i += 1) {
      if (i > 0 || quitAttempted) {
        await new Promise((r) => setTimeout(r, graceIntervalMs));
      }
      remainingPids = await findPidsFn({ execFn }).catch(() => []);
      if (remainingPids.length === 0) break;
    }
    const allowedKillSet = new Set(runningPids);
    for (const pid of remainingPids) {
      if (!allowedKillSet.has(pid) || !Number.isInteger(pid) || pid <= 0) continue;
      try {
        await execFn("taskkill.exe", ["/PID", String(pid), "/F"], {
          timeout: 2500,
          windowsHide: true,
        });
        terminatedPids.push(pid);
      } catch {}
    }
  }

  let removedDb = false;
  if (dirExists) {
    const maxAttempts = quitAttempted || terminatedPids.length > 0 ? 12 : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, 350));
      }
      let stillPresent = false;
      for (const target of [dbPath, tmpDbPath]) {
        if (!existsSync(target)) continue;
        try {
          rmSync(target, { force: true });
          if (!existsSync(target)) {
            removedDb = true;
          } else {
            stillPresent = true;
          }
        } catch {
          stillPresent = true;
        }
      }
      if (!stillPresent) break;
    }
  }
  return { quitAttempted, terminatedPids, removedDb };
}

export function warmFastSearchIndex({ artifactDir = "", allowedRoots = [] } = {}) {
  if (process.platform !== "win32" || !artifactDir) return;
  if (process.env.LOCAL_MCP_DISABLE_FAST_SEARCH === "1") return;
  if (process.env.NODE_TEST_CONTEXT || process.env.CI || isTempPath(artifactDir)) return;
  setTimeout(async () => {
    const serverDir = resolvePersistentEverythingDir(artifactDir);
    const localHttp = discoverLocalEverythingHttpUrl();
    if (localHttp) {
      await retireRedundantEmbeddedEverything(serverDir).catch(() => {});
      return;
    }
    if (await probeSystemEverythingIpc(serverDir)) {
      await retireRedundantEmbeddedEverything(serverDir).catch(() => {});
      return;
    }
    if (process.env.LOCAL_MCP_ALLOW_EMBEDDED_EVERYTHING !== "1") {
      await retireRedundantEmbeddedEverything(serverDir).catch(() => {});
      return;
    }
    void ensureEmbeddedEverythingServer({ artifactDir, allowedRoots }).catch(() => {});
  }, 800).unref?.();
}
