import { createHash } from "node:crypto";
import { execFile as nodeExecFile, spawn as nodeSpawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export const TAILREMOTE_VERSION = "v2.4.0";
export const TAILREMOTE_LICENSE = "AGPL-3.0";
export const TAILREMOTE_REPO_URL = "https://github.com/LewisOrton/tailremote";
export const TAILREMOTE_ALLOWED_DOWNLOAD_PREFIX = "https://github.com/LewisOrton/tailremote/releases/download/";
export const TAILREMOTE_ALLOWED_REDIRECT_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

export const TAILREMOTE_PORTS = Object.freeze({
  tailscaleTcp: 7443,
  directTcp: 7444,
  webrtcUdp: "ephemeral",
});

export const TAILREMOTE_RELEASE_ASSETS = Object.freeze({
  "win32-x64": Object.freeze({
    key: "win32-x64",
    platform: "win32",
    arch: "x64",
    fileName: "TailRemote-2.4.0-windows-x64.zip",
    url: "https://github.com/LewisOrton/tailremote/releases/download/v2.4.0/TailRemote-2.4.0-windows-x64.zip",
    sha256: "867fedf89a83e7e9f906d4d49406c1862885c2a6c01bf905266729f38850b4b7",
    size: 694784,
    format: "zip",
    executableCandidates: Object.freeze(["TailRemote.exe", "tailremote.exe"]),
  }),
  "darwin-arm64": Object.freeze({
    key: "darwin-arm64",
    platform: "darwin",
    arch: "arm64",
    fileName: "TailRemote-2.4.0-arm64.zip",
    url: "https://github.com/LewisOrton/tailremote/releases/download/v2.4.0/TailRemote-2.4.0-arm64.zip",
    sha256: "840174782f361fb695e504085a437ce91e584723ff2380f19f5cef2cf3a4099f",
    size: 767890,
    format: "zip",
    executableCandidates: Object.freeze([
      "TailRemote.app/Contents/MacOS/TailRemote",
      "tailremote",
    ]),
  }),
  "linux-x64": Object.freeze({
    key: "linux-x64",
    platform: "linux",
    arch: "x64",
    fileName: "tailremote_2.4.0_amd64.deb",
    url: "https://github.com/LewisOrton/tailremote/releases/download/v2.4.0/tailremote_2.4.0_amd64.deb",
    sha256: "82552b7eae902438a5749015465cfbee616db0644bb5092aa12c9f8a95084102",
    size: 312088,
    format: "deb",
    requiresWayland: true,
    executableCandidates: Object.freeze(["usr/bin/tailremote", "tailremote"]),
  }),
  "linux-arm64": Object.freeze({
    key: "linux-arm64",
    platform: "linux",
    arch: "arm64",
    fileName: "tailremote_2.4.0_arm64.deb",
    url: "https://github.com/LewisOrton/tailremote/releases/download/v2.4.0/tailremote_2.4.0_arm64.deb",
    sha256: "d872bf67ad8b94488fc1b507507b32d23b606301e0391f0781429410a954cbde",
    size: 299784,
    format: "deb",
    requiresWayland: true,
    executableCandidates: Object.freeze(["usr/bin/tailremote", "tailremote"]),
  }),
});

export function redactSensitiveText(input) {
  let text = String(input ?? "");
  if (!text) return "";
  text = text.replace(/([?&]token=)[^&\s"'<>)]+/gi, "$1<redacted>");
  text = text.replace(/(Authorization\s*:\s*Bearer\s+)[^\s"'<>]+/gi, "$1<redacted>");
  text = text.replace(/(\b(?:token|secret|password|api[_-]?key)\s*[:=]\s*)[^\s&,;"'<>]+/gi, "$1<redacted>");
  return text;
}

export function isOfficialTailRemoteUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || "").trim());
    if (parsed.protocol !== "https:") return false;
    if (parsed.hostname.toLowerCase() !== "github.com") return false;
    if (!parsed.pathname.startsWith("/LewisOrton/tailremote/releases/download/")) return false;
    return true;
  } catch {
    return false;
  }
}

function isAllowedRedirectUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || "").trim());
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (TAILREMOTE_ALLOWED_REDIRECT_HOSTS.has(host)) return true;
    return false;
  } catch {
    return false;
  }
}

export function resolveTailRemoteAsset({
  platform = process.platform,
  arch = process.arch,
  env = process.env,
} = {}) {
  const key = `${platform}-${arch}`;
  const asset = TAILREMOTE_RELEASE_ASSETS[key] || null;
  if (!asset) {
    return {
      supported: false,
      code: "UNSUPPORTED_PLATFORM",
      reason: `TailRemote ${TAILREMOTE_VERSION} does not provide an official prebuilt binary for ${platform}/${arch}.`,
      asset: null,
    };
  }
  if (asset.requiresWayland) {
    const sessionType = String(env?.XDG_SESSION_TYPE || "").trim().toLowerCase();
    const waylandDisplay = String(env?.WAYLAND_DISPLAY || "").trim();
    const isWayland = sessionType === "wayland" || waylandDisplay.length > 0;
    if (!isWayland) {
      return {
        supported: false,
        code: "LINUX_WAYLAND_REQUIRED",
        reason: "TailRemote on Linux requires a Wayland session (X11 is not supported).",
        asset: null,
      };
    }
  }
  return {
    supported: true,
    code: "",
    reason: "",
    asset,
  };
}

export function parseTailRemoteStatusOutput(rawText) {
  const text = String(rawText || "");
  const out = {
    url: "",
    mode: "lan_tailscale",
    displays: null,
    running: false,
  };
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z][A-Za-z0-9 _-]{0,32}):\s*(.+?)\s*$/);
    if (!match) continue;
    const key = match[1].trim().toLowerCase();
    const val = match[2].trim();
    if ((key === "url" || key === "direct url" || key === "address") && /^https?:\/\//i.test(val)) {
      if (!out.url) out.url = val;
    } else if (key === "mode" || key === "network") {
      if (/direct/i.test(val)) out.mode = "direct_lan";
      else if (/tailscale/i.test(val)) out.mode = "tailscale";
    } else if (key === "displays") {
      const n = Number.parseInt(val, 10);
      if (Number.isFinite(n)) out.displays = n;
    } else if (key === "status" || key === "state") {
      if (/running|active|online|listening/i.test(val)) out.running = true;
    }
  }
  return out;
}

function defaultExecFileAsync(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    nodeExecFile(
      file,
      args,
      { ...options, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          error.stdout = stdout;
          error.stderr = stderr;
          reject(error);
          return;
        }
        resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
      }
    );
  });
}

function findFileRecursive(rootDir, candidateNames, maxDepth = 4) {
  if (!rootDir || !existsSync(rootDir)) return "";
  const lowerCandidates = new Set(candidateNames.map((n) => n.toLowerCase()));
  for (const rel of candidateNames) {
    const direct = path.join(rootDir, rel);
    if (existsSync(direct)) {
      try {
        if (statSync(direct).isFile()) return direct;
      } catch {}
    }
  }
  const queue = [{ dir: rootDir, depth: 0 }];
  while (queue.length > 0) {
    const { dir, depth } = queue.shift();
    if (depth > maxDepth) continue;
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && lowerCandidates.has(entry.name.toLowerCase())) {
        return full;
      }
      if (entry.isDirectory()) {
        queue.push({ dir: full, depth: depth + 1 });
      }
    }
  }
  return "";
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex").toLowerCase();
}

export function createTailRemoteManager({
  dataDir = "",
  platform = process.platform,
  arch = process.arch,
  env = process.env,
  fetchImpl = globalThis.fetch,
  spawnImpl = nodeSpawn,
  execFileImpl = defaultExecFileAsync,
  renderQr = null,
  log = () => {},
} = {}) {
  const safeDataDir = dataDir ? path.resolve(dataDir) : "";
  const statePath = safeDataDir ? path.join(safeDataDir, "state.json") : "";
  const installDir = safeDataDir ? path.join(safeDataDir, "bin", TAILREMOTE_VERSION) : "";

  let persisted = loadPersistedStateSync();
  let childProc = null;
  let runtimeState = persisted.enabled ? "stopped" : "disabled";
  let progress = "";
  let connectUrl = "";
  let lastError = "";
  let operationLock = null;

  function loadPersistedStateSync() {
    const fallback = {
      enabled: false,
      version: TAILREMOTE_VERSION,
      installedBinary: "",
      sha256: "",
      mode: "lan_tailscale",
      updatedAt: "",
    };
    if (!statePath || !existsSync(statePath)) return fallback;
    try {
      const raw = JSON.parse(readFileSync(statePath, "utf8"));
      return {
        enabled: Boolean(raw?.enabled),
        version: String(raw?.version || TAILREMOTE_VERSION),
        installedBinary: String(raw?.installedBinary || ""),
        sha256: String(raw?.sha256 || ""),
        mode: String(raw?.mode || "lan_tailscale"),
        updatedAt: String(raw?.updatedAt || ""),
      };
    } catch {
      return fallback;
    }
  }

  async function savePersistedState() {
    if (!statePath) return;
    await mkdir(safeDataDir, { recursive: true });
    persisted.updatedAt = new Date().toISOString();
    const tmp = `${statePath}.tmp`;
    await writeFile(tmp, JSON.stringify(persisted, null, 2), "utf8");
    await rename(tmp, statePath);
  }

  function safeLog(msg) {
    try {
      log(redactSensitiveText(msg));
    } catch {}
  }

  function resolveInstalledBinary() {
    if (persisted.installedBinary && existsSync(persisted.installedBinary)) {
      return persisted.installedBinary;
    }
    const check = resolveTailRemoteAsset({ platform, arch, env });
    if (!check.supported || !installDir || !existsSync(installDir)) return "";
    return findFileRecursive(installDir, check.asset.executableCandidates);
  }

  function buildQrSvg(url) {
    if (!url || typeof renderQr !== "function") return "";
    try {
      return renderQr(url, { size: 180 });
    } catch {
      return "";
    }
  }

  function getStatus() {
    const platformCheck = resolveTailRemoteAsset({ platform, arch, env });
    const binaryPath = resolveInstalledBinary();
    const installed = Boolean(binaryPath);
    const running = Boolean(childProc && !childProc.killed && childProc.exitCode === null);
    let effectiveState = runtimeState;
    if (!platformCheck.supported && !installed) {
      effectiveState = "unsupported";
    } else if (running) {
      effectiveState = "running";
    } else if (!persisted.enabled && effectiveState !== "downloading" && effectiveState !== "verifying" && effectiveState !== "starting" && effectiveState !== "error") {
      effectiveState = "disabled";
    }
    return {
      enabled: Boolean(persisted.enabled),
      state: effectiveState,
      supported: platformCheck.supported,
      unsupportedCode: platformCheck.code,
      unsupportedReason: platformCheck.reason,
      version: TAILREMOTE_VERSION,
      license: TAILREMOTE_LICENSE,
      sourceUrl: TAILREMOTE_REPO_URL,
      installed,
      running,
      pid: running ? (childProc?.pid || null) : null,
      mode: persisted.mode || "lan_tailscale",
      exposure: "lan_tailscale_only",
      publicTunnelExposed: false,
      ports: { ...TAILREMOTE_PORTS },
      progress,
      connectUrl: running ? connectUrl : "",
      qrSvg: running && connectUrl ? buildQrSvg(connectUrl) : "",
      error: lastError ? redactSensitiveText(lastError) : "",
      assetFileName: platformCheck.asset?.fileName || "",
      assetSha256: platformCheck.asset?.sha256 || "",
    };
  }

  async function downloadWithRedirectGuard(url, maxRedirects = 5) {
    if (!isOfficialTailRemoteUrl(url)) {
      const err = new Error(`Refusing non-official TailRemote download URL: ${redactSensitiveText(url)}`);
      err.code = "UNTRUSTED_DOWNLOAD_URL";
      throw err;
    }
    if (typeof fetchImpl !== "function") {
      const err = new Error("Fetch API is not available for downloading TailRemote.");
      err.code = "FETCH_UNAVAILABLE";
      throw err;
    }
    let currentUrl = url;
    for (let i = 0; i <= maxRedirects; i += 1) {
      const res = await fetchImpl(currentUrl, {
        redirect: "manual",
        headers: { "User-Agent": "local-mcp-tailremote-manager" },
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers?.get?.("location") || "";
        if (!loc) {
          const err = new Error(`Redirect response ${res.status} missing Location header.`);
          err.code = "DOWNLOAD_REDIRECT_INVALID";
          throw err;
        }
        const nextUrl = new URL(loc, currentUrl).toString();
        if (!isAllowedRedirectUrl(nextUrl)) {
          const err = new Error(`Refusing untrusted redirect host: ${redactSensitiveText(nextUrl)}`);
          err.code = "UNTRUSTED_REDIRECT_URL";
          throw err;
        }
        currentUrl = nextUrl;
        continue;
      }
      if (!res.ok) {
        const err = new Error(`Failed to download TailRemote release (HTTP ${res.status}).`);
        err.code = "DOWNLOAD_HTTP_ERROR";
        throw err;
      }
      const ab = await res.arrayBuffer();
      return Buffer.from(ab);
    }
    const err = new Error("Too many redirects while downloading TailRemote.");
    err.code = "DOWNLOAD_TOO_MANY_REDIRECTS";
    throw err;
  }

  async function extractAsset(archivePath, asset, targetDir) {
    const tmpDir = `${targetDir}.extract-${Date.now()}`;
    await mkdir(tmpDir, { recursive: true });
    try {
      if (asset.format === "zip") {
        if (platform === "win32") {
          await execFileImpl(
            "powershell.exe",
            [
              "-NoLogo",
              "-NoProfile",
              "-NonInteractive",
              "-ExecutionPolicy",
              "Bypass",
              "-Command",
              `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${tmpDir.replace(/'/g, "''")}' -Force`,
            ],
            { windowsHide: true, timeout: 60000 }
          );
        } else {
          await execFileImpl("unzip", ["-o", archivePath, "-d", tmpDir], {
            windowsHide: true,
            timeout: 60000,
          });
        }
      } else if (asset.format === "deb") {
        await execFileImpl("dpkg-deb", ["-x", archivePath, tmpDir], {
          windowsHide: true,
          timeout: 60000,
        });
      } else {
        const err = new Error(`Unsupported TailRemote archive format: ${asset.format}`);
        err.code = "UNSUPPORTED_ARCHIVE_FORMAT";
        throw err;
      }

      if (existsSync(targetDir)) {
        await rm(targetDir, { recursive: true, force: true });
      }
      await mkdir(path.dirname(targetDir), { recursive: true });
      await rename(tmpDir, targetDir);
    } catch (err) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  }

  async function ensureInstalled(asset) {
    const existing = resolveInstalledBinary();
    if (existing && persisted.sha256 === asset.sha256) {
      return existing;
    }
    if (!safeDataDir) {
      const err = new Error("TailRemote data directory is not configured.");
      err.code = "MISSING_DATA_DIR";
      throw err;
    }
    await mkdir(safeDataDir, { recursive: true });
    const tmpArchive = path.join(safeDataDir, `.download-${asset.fileName}.tmp`);
    try {
      runtimeState = "downloading";
      progress = "downloading";
      safeLog(`[tailremote] downloading ${asset.fileName}`);
      const buffer = await downloadWithRedirectGuard(asset.url);

      runtimeState = "verifying";
      progress = "verifying";
      const actualHash = sha256Hex(buffer);
      if (actualHash !== asset.sha256.toLowerCase()) {
        await rm(tmpArchive, { force: true }).catch(() => {});
        const err = new Error(
          `SHA-256 verification failed for ${asset.fileName}: expected ${asset.sha256}, got ${actualHash}`
        );
        err.code = "SHA256_MISMATCH";
        throw err;
      }

      await writeFile(tmpArchive, buffer);
      progress = "extracting";
      await extractAsset(tmpArchive, asset, installDir);
      await rm(tmpArchive, { force: true }).catch(() => {});

      const binPath = findFileRecursive(installDir, asset.executableCandidates);
      if (!binPath) {
        const err = new Error(`TailRemote executable not found after extracting ${asset.fileName}.`);
        err.code = "BINARY_NOT_FOUND";
        throw err;
      }
      persisted.version = TAILREMOTE_VERSION;
      persisted.installedBinary = binPath;
      persisted.sha256 = asset.sha256.toLowerCase();
      await savePersistedState();
      return binPath;
    } catch (err) {
      await rm(tmpArchive, { force: true }).catch(() => {});
      throw err;
    }
  }

  function stopProcessSyncOrAsync() {
    const proc = childProc;
    childProc = null;
    connectUrl = "";
    if (!proc || proc.killed || proc.exitCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {}
        done();
      }, 2500);
      timer.unref?.();
      proc.once("exit", () => {
        clearTimeout(timer);
        done();
      });
      try {
        proc.kill("SIGTERM");
      } catch {
        clearTimeout(timer);
        done();
      }
    });
  }

  async function spawnHostProcess(binPath) {
    await stopProcessSyncOrAsync();
    runtimeState = "starting";
    progress = "starting";
    const args = platform === "linux" ? ["up"] : ["start"];
    const proc = spawnImpl(binPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: false,
      env: { ...env },
    });
    childProc = proc;
    let combinedOutput = "";

    const handleOutput = (chunk) => {
      const text = String(chunk || "");
      combinedOutput += text;
      if (combinedOutput.length > 8192) {
        combinedOutput = combinedOutput.slice(-8192);
      }
      const parsed = parseTailRemoteStatusOutput(combinedOutput);
      if (parsed.url) connectUrl = parsed.url;
      if (parsed.mode && parsed.mode !== "lan_tailscale") persisted.mode = parsed.mode;
    };

    proc.stdout?.on?.("data", handleOutput);
    proc.stderr?.on?.("data", (chunk) => {
      handleOutput(chunk);
      safeLog(`[tailremote:stderr] ${String(chunk || "").trim()}`);
    });
    proc.on?.("error", (err) => {
      lastError = redactSensitiveText(err?.message || String(err));
      runtimeState = "error";
      progress = "";
      if (childProc === proc) childProc = null;
      safeLog(`[tailremote] process error: ${lastError}`);
    });
    proc.on?.("exit", (code) => {
      if (childProc === proc) childProc = null;
      if (persisted.enabled && runtimeState === "running") {
        runtimeState = code === 0 ? "stopped" : "error";
        if (code && code !== 0 && !lastError) {
          lastError = `TailRemote exited with code ${code}.`;
        }
      } else if (!persisted.enabled) {
        runtimeState = "disabled";
      }
      progress = "";
    });

    runtimeState = "running";
    progress = "";
  }

  async function runExclusive(fn) {
    if (operationLock) return operationLock;
    operationLock = Promise.resolve()
      .then(fn)
      .finally(() => {
        operationLock = null;
      });
    return operationLock;
  }

  async function enable() {
    return runExclusive(async () => {
      lastError = "";
      const platformCheck = resolveTailRemoteAsset({ platform, arch, env });
      if (!platformCheck.supported) {
        runtimeState = "unsupported";
        progress = "";
        lastError = platformCheck.reason;
        const err = new Error(platformCheck.reason);
        err.code = platformCheck.code;
        throw err;
      }
      try {
        const binPath = await ensureInstalled(platformCheck.asset);
        persisted.enabled = true;
        persisted.mode = "lan_tailscale";
        await savePersistedState();
        await spawnHostProcess(binPath);
        return getStatus();
      } catch (err) {
        progress = "";
        runtimeState = "error";
        lastError = redactSensitiveText(err?.message || String(err));
        safeLog(`[tailremote] enable failed: ${lastError}`);
        throw err;
      }
    });
  }

  async function disable() {
    return runExclusive(async () => {
      lastError = "";
      progress = "";
      await stopProcessSyncOrAsync();
      persisted.enabled = false;
      runtimeState = "disabled";
      await savePersistedState();
      return getStatus();
    });
  }

  async function uninstall() {
    return runExclusive(async () => {
      lastError = "";
      progress = "";
      await stopProcessSyncOrAsync();
      if (safeDataDir && existsSync(path.join(safeDataDir, "bin"))) {
        await rm(path.join(safeDataDir, "bin"), { recursive: true, force: true });
      }
      persisted.enabled = false;
      persisted.installedBinary = "";
      persisted.sha256 = "";
      runtimeState = "disabled";
      await savePersistedState();
      return getStatus();
    });
  }

  async function close() {
    await stopProcessSyncOrAsync();
  }

  return {
    getStatus,
    enable,
    disable,
    uninstall,
    close,
  };
}
