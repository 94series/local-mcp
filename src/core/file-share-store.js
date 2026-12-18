import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";

import { collectLocalNetworkCandidates } from "../peers/transport.js";
import { classifyExtensionMedia } from "../ui/file-sniff.js";

const STORE_VERSION = 1;
const MAX_ACTIVE_FILE_SHARES = 200;
const MIN_TTL_MINUTES = 1;
const DEFAULT_TTL_MINUTES = 60;
const MAX_TTL_MINUTES = 30 * 24 * 60; // 30 days
const DOWNLOAD_SESSION_DEDUP_MS = 30 * 60 * 1000;
const MAX_SEEN_DOWNLOAD_IDS = 256;
const PRUNE_INTERVAL_MS = 30_000;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

export const FILE_SHARE_TTL_PRESETS_MIN = Object.freeze({
  "15m": 15,
  "1h": 60,
  "6h": 360,
  "24h": 1440,
  "7d": 10080,
});

export const FILE_SHARE_CHUNK_BYTES = 65536;

const EXTRA_MIME_BY_EXT = Object.freeze({
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".ts": "text/typescript; charset=utf-8",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tar": "application/x-tar",
  ".7z": "application/x-7z-compressed",
  ".rar": "application/vnd.rar",
  ".apk": "application/vnd.android.package-archive",
  ".dmg": "application/x-apple-diskimage",
  ".msi": "application/x-msi",
  ".exe": "application/vnd.microsoft.portable-executable",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
});

function safeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function sanitizeDisplayFilename(raw) {
  const base = path.basename(String(raw || "file")).replace(/[\r\n\t\0<>:"/\\|?*]+/g, "_").trim();
  return (base || "file").slice(0, 180);
}

function guessFileMime(filePath) {
  const media = classifyExtensionMedia(filePath);
  if (media?.mime) return media.mime;
  const ext = path.extname(String(filePath || "")).toLowerCase();
  return EXTRA_MIME_BY_EXT[ext] || "application/octet-stream";
}

function stripWindowsVerbatimPrefix(p) {
  const s = String(p || "");
  if (process.platform !== "win32") return s;
  if (s.startsWith("\\\\?\\UNC\\")) return "\\\\" + s.slice(8);
  if (s.startsWith("\\\\?\\")) return s.slice(4);
  return s;
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
  renameSync(tmpPath, filePath);
}

export function normalizeFileShareTtlMinutes({ ttlMinutes, ttlKey } = {}) {
  const key = String(ttlKey || "").trim().toLowerCase();
  if (key && Object.hasOwn(FILE_SHARE_TTL_PRESETS_MIN, key)) {
    return FILE_SHARE_TTL_PRESETS_MIN[key];
  }
  const num = Number(ttlMinutes);
  if (Number.isFinite(num) && num > 0) {
    return Math.min(MAX_TTL_MINUTES, Math.max(MIN_TTL_MINUTES, Math.round(num)));
  }
  return DEFAULT_TTL_MINUTES;
}

export function normalizeMaxDownloads(raw) {
  if (raw === null || raw === undefined || raw === "" || raw === 0 || raw === "0") {
    return null;
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1) {
    throw new Error("maxDownloads must be a positive integer or omitted.");
  }
  return Math.min(100_000, num);
}

export function isValidFileShareToken(raw) {
  return typeof raw === "string" && TOKEN_RE.test(raw);
}

/**
 * Parse a single HTTP Range header against a known file size.
 * Returns { kind: "none" } | { kind: "range", start, end } | { kind: "unsatisfiable" }.
 */
export function parseByteRange(rangeHeader, totalSize) {
  const raw = String(rangeHeader || "").trim();
  if (!raw) return { kind: "none" };
  const size = Number(totalSize);
  if (!Number.isFinite(size) || size < 0) return { kind: "unsatisfiable" };
  const m = raw.match(/^bytes=(\d*)-(\d*)$/i);
  if (!m) return { kind: "unsatisfiable" };
  const [, startStr, endStr] = m;
  if (!startStr && !endStr) return { kind: "unsatisfiable" };
  if (size === 0) return { kind: "unsatisfiable" };

  let start;
  let end;
  if (!startStr && endStr) {
    const suffixLen = Number(endStr);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return { kind: "unsatisfiable" };
    start = Math.max(0, size - suffixLen);
    end = size - 1;
  } else {
    start = Number(startStr);
    end = endStr ? Number(endStr) : size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size) {
      return { kind: "unsatisfiable" };
    }
    end = Math.min(end, size - 1);
    if (end < start) return { kind: "unsatisfiable" };
  }
  return { kind: "range", start, end };
}

/**
 * Streamingly compute SHA-256 hex digest without buffering the entire file in memory.
 */
export function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath, { highWaterMark: FILE_SHARE_CHUNK_BYTES });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

export function buildFileContentDisposition(name, inline = false) {
  const safeName = sanitizeDisplayFilename(name);
  const asciiFallback = safeName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "file";
  const mode = inline ? "inline" : "attachment";
  return `${mode}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(safeName)}`;
}

export function createFileShareStore({
  config,
  storeDir = "",
  now = () => Date.now(),
  edgeOffloadResolver = null,
  lanCandidatesProvider = null,
} = {}) {
  const resolvedDir =
    String(storeDir || "").trim() ||
    (config?.state?.artifactDir ? path.join(config.state.artifactDir, "file-shares") : "");
  const storeFilePath = resolvedDir ? path.join(resolvedDir, "file-shares.json") : "";

  const entriesByToken = new Map();
  const tokenByShareId = new Map();
  const seenDownloadsByToken = new Map();

  let pruneTimer = null;

  function persist() {
    if (!storeFilePath) return;
    try {
      const items = [];
      for (const entry of entriesByToken.values()) {
        items.push({
          shareId: entry.shareId,
          token: entry.token,
          filePath: entry.filePath,
          name: entry.name,
          size: entry.size,
          mime: entry.mime,
          sha256: entry.sha256 || "",
          sha256Size: entry.sha256Size ?? -1,
          sha256MtimeMs: entry.sha256MtimeMs ?? -1,
          createdAtMs: entry.createdAtMs,
          expiresAtMs: entry.expiresAtMs,
          maxDownloads: entry.maxDownloads,
          downloadCount: entry.downloadCount,
          lastTransport: entry.lastTransport || "",
          lastAccessedAtMs: entry.lastAccessedAtMs || null,
        });
      }
      atomicWriteJson(storeFilePath, { version: STORE_VERSION, items });
    } catch {
      // Fall back to in-memory registry if disk is read-only
    }
  }

  function loadFromDisk() {
    if (!storeFilePath || !existsSync(storeFilePath)) return;
    try {
      const raw = JSON.parse(readFileSync(storeFilePath, "utf8"));
      const items = Array.isArray(raw?.items) ? raw.items : [];
      const currentMs = now();
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const token = String(item.token || "").trim();
        const shareId = String(item.shareId || "").trim();
        const filePath = String(item.filePath || "").trim();
        const expiresAtMs = Number(item.expiresAtMs || 0);
        if (!isValidFileShareToken(token) || !shareId || !filePath || !Number.isFinite(expiresAtMs)) continue;
        if (expiresAtMs <= currentMs) continue;
        const entry = {
          shareId,
          token,
          filePath,
          name: sanitizeDisplayFilename(item.name || path.basename(filePath)),
          size: Math.max(0, Number(item.size || 0)),
          mime: String(item.mime || guessFileMime(filePath)),
          sha256: String(item.sha256 || ""),
          sha256Size: Number.isFinite(Number(item.sha256Size)) ? Number(item.sha256Size) : -1,
          sha256MtimeMs: Number.isFinite(Number(item.sha256MtimeMs)) ? Number(item.sha256MtimeMs) : -1,
          createdAtMs: Number(item.createdAtMs || currentMs),
          expiresAtMs,
          maxDownloads: item.maxDownloads === null || item.maxDownloads === undefined ? null : Math.max(1, Number(item.maxDownloads)),
          downloadCount: Math.max(0, Number(item.downloadCount || 0)),
          lastTransport: ["lan", "p2p", "tunnel"].includes(item.lastTransport) ? item.lastTransport : "",
          lastAccessedAtMs: Number.isFinite(Number(item.lastAccessedAtMs)) ? Number(item.lastAccessedAtMs) : null,
        };
        entriesByToken.set(token, entry);
        tokenByShareId.set(shareId, token);
      }
    } catch {
      // Ignore corrupt persisted index
    }
  }

  function removeMappingOnly(entry) {
    if (!entry) return false;
    entriesByToken.delete(entry.token);
    tokenByShareId.delete(entry.shareId);
    seenDownloadsByToken.delete(entry.token);
    return true;
  }

  function syncPruneTimer() {
    if (entriesByToken.size === 0) {
      if (pruneTimer) {
        clearInterval(pruneTimer);
        pruneTimer = null;
      }
      return;
    }
    if (!pruneTimer) {
      pruneTimer = setInterval(() => {
        pruneExpired();
      }, PRUNE_INTERVAL_MS);
      pruneTimer.unref?.();
    }
  }

  function pruneExpired(currentMs = now()) {
    let removed = 0;
    for (const entry of Array.from(entriesByToken.values())) {
      if (entry.expiresAtMs <= currentMs) {
        removeMappingOnly(entry);
        removed += 1;
      }
    }
    if (removed > 0) {
      persist();
      syncPruneTimer();
    }
    return removed;
  }

  function findEntryByIdOrToken(idOrToken) {
    const raw = String(idOrToken || "").trim();
    if (!raw) return null;
    const mappedToken = tokenByShareId.get(raw);
    if (mappedToken && entriesByToken.has(mappedToken)) {
      return entriesByToken.get(mappedToken);
    }
    for (const [tok, entry] of entriesByToken.entries()) {
      if (safeEqualStr(tok, raw)) return entry;
    }
    return null;
  }

  async function validateBoundSingleFilePath(inputPath) {
    if (typeof inputPath !== "string" || !inputPath.trim()) {
      throw new Error("filePath is required.");
    }
    if (inputPath.includes("\0")) {
      throw new Error("Invalid filePath: null byte forbidden.");
    }
    let resolvedReal;
    if (typeof config?.resolveAllowedPath === "function") {
      resolvedReal = await config.resolveAllowedPath(inputPath, { mustExist: true, accessMode: "read" });
    } else {
      const abs = path.resolve(inputPath);
      resolvedReal = stripWindowsVerbatimPrefix(await realpath(abs));
    }
    const verifiedReal = stripWindowsVerbatimPrefix(await realpath(resolvedReal));
    if (verifiedReal !== resolvedReal) {
      throw new Error("Path failed realpath canonicalization check.");
    }
    const st = await stat(verifiedReal);
    if (!st.isFile()) {
      throw new Error("Only a single regular file can be shared.");
    }
    return { realPath: verifiedReal, stat: st };
  }

  async function verifyEntrySourceFile(entry) {
    const currentReal = stripWindowsVerbatimPrefix(await realpath(entry.filePath));
    if (currentReal !== entry.filePath) {
      throw new Error("Shared file symlink target changed.");
    }
    if (typeof config?.resolveAllowedPath === "function") {
      const checked = await config.resolveAllowedPath(entry.filePath, { mustExist: true, accessMode: "read" });
      if (checked !== entry.filePath) {
        throw new Error("Shared file is no longer within authorized roots.");
      }
    }
    const st = await stat(entry.filePath);
    if (!st.isFile()) {
      throw new Error("Shared target is no longer a regular file.");
    }
    entry.size = st.size;
    return st;
  }

  async function ensureEntrySha256(entry, st = null) {
    const fileStat = st || (await verifyEntrySourceFile(entry));
    if (
      entry.sha256 &&
      entry.sha256Size === fileStat.size &&
      Math.abs(entry.sha256MtimeMs - fileStat.mtimeMs) < 1
    ) {
      return entry.sha256;
    }
    const digest = await computeFileSha256(entry.filePath);
    entry.sha256 = digest;
    entry.sha256Size = fileStat.size;
    entry.sha256MtimeMs = fileStat.mtimeMs;
    persist();
    return digest;
  }

  function buildLanDownloadUrls(token) {
    const port = Number(config?.state?.port || 0);
    if (!port || port <= 0) return [];
    let candidates = [];
    try {
      candidates =
        typeof lanCandidatesProvider === "function"
          ? lanCandidatesProvider(port)
          : collectLocalNetworkCandidates({ listenPort: port, includeIpv6: false });
    } catch {
      candidates = [];
    }
    const seen = new Set();
    const urls = [];
    for (const cand of Array.isArray(candidates) ? candidates : []) {
      const ip = String(cand?.ip || "").trim();
      const kind = String(cand?.kind || "").trim().toLowerCase();
      if (!ip || (kind !== "lan" && kind !== "local")) continue;
      if (kind === "local" && config?.state?.connectionMode !== "local") continue;
      const host = ip.includes(":") ? `[${ip}]` : ip;
      const candidatePort = Number(cand?.port || port);
      const url = `http://${host}:${candidatePort}/api/file-share/${encodeURIComponent(token)}/download?via=lan`;
      if (seen.has(url)) continue;
      seen.add(url);
      urls.push(url);
      if (urls.length >= 6) break;
    }
    return urls;
  }

  function buildExtensionsDescriptor(entry) {
    const edge =
      typeof edgeOffloadResolver === "function"
        ? edgeOffloadResolver({
            shareId: entry.shareId,
            token: entry.token,
            name: entry.name,
            size: entry.size,
            mime: entry.mime,
            sha256: entry.sha256,
            expiresAtMs: entry.expiresAtMs,
          }) || null
        : null;
    return {
      rangeStream: {
        supported: true,
        chunkSize: FILE_SHARE_CHUNK_BYTES,
        swRangeScope: `/f/${encodeURIComponent(entry.token)}`,
      },
      edgeOffload: edge && edge.presignedUrl
        ? {
            enabled: true,
            provider: String(edge.provider || "edge"),
            presignedUrl: String(edge.presignedUrl),
          }
        : {
            enabled: false,
            provider: null,
            presignedUrl: null,
          },
    };
  }

  function isExhausted(entry) {
    return entry.maxDownloads !== null && entry.downloadCount >= entry.maxDownloads;
  }

  function formatOwnerSummary(entry, currentMs = now()) {
    const remainingMs = Math.max(0, entry.expiresAtMs - currentMs);
    return {
      shareId: entry.shareId,
      token: entry.token,
      path: `/f/${encodeURIComponent(entry.token)}`,
      name: entry.name,
      size: entry.size,
      mime: entry.mime,
      sha256: entry.sha256 || "",
      createdAt: new Date(entry.createdAtMs).toISOString(),
      expiresAt: new Date(entry.expiresAtMs).toISOString(),
      expiresAtMs: entry.expiresAtMs,
      remainingMs,
      downloadCount: entry.downloadCount,
      maxDownloads: entry.maxDownloads,
      exhausted: isExhausted(entry),
      lastTransport: entry.lastTransport || "",
      lastAccessedAt: entry.lastAccessedAtMs ? new Date(entry.lastAccessedAtMs).toISOString() : null,
      lanUrls: buildLanDownloadUrls(entry.token),
    };
  }

  function formatPublicMeta(entry, currentMs = now()) {
    const remainingMs = Math.max(0, entry.expiresAtMs - currentMs);
    // Strict security boundary: NEVER include entry.filePath or host directory names.
    return {
      token: entry.token,
      name: entry.name,
      size: entry.size,
      mime: entry.mime,
      sha256: entry.sha256 || "",
      createdAt: new Date(entry.createdAtMs).toISOString(),
      expiresAt: new Date(entry.expiresAtMs).toISOString(),
      remainingMs,
      downloadCount: entry.downloadCount,
      maxDownloads: entry.maxDownloads,
      remainingDownloads:
        entry.maxDownloads === null ? null : Math.max(0, entry.maxDownloads - entry.downloadCount),
      lastTransport: entry.lastTransport || "",
      lanUrls: buildLanDownloadUrls(entry.token),
      extensions: buildExtensionsDescriptor(entry),
    };
  }

  function pruneSeenDownloadIds(token, currentMs) {
    const map = seenDownloadsByToken.get(token);
    if (!map) return null;
    for (const [dlId, ts] of map.entries()) {
      if (currentMs - ts > DOWNLOAD_SESSION_DEDUP_MS) {
        map.delete(dlId);
      }
    }
    if (map.size > MAX_SEEN_DOWNLOAD_IDS) {
      const excess = map.size - MAX_SEEN_DOWNLOAD_IDS;
      let i = 0;
      for (const key of map.keys()) {
        map.delete(key);
        i += 1;
        if (i >= excess) break;
      }
    }
    return map;
  }

  async function createShare({ filePath, ttlMinutes, ttlKey, maxDownloads } = {}) {
    pruneExpired();
    if (entriesByToken.size >= MAX_ACTIVE_FILE_SHARES) {
      throw new Error(`Maximum active temporary file shares (${MAX_ACTIVE_FILE_SHARES}) reached.`);
    }
    const { realPath, stat: st } = await validateBoundSingleFilePath(filePath);
    const resolvedTtlMin = normalizeFileShareTtlMinutes({ ttlMinutes, ttlKey });
    const resolvedMaxDownloads = normalizeMaxDownloads(maxDownloads);
    const currentMs = now();
    const token = randomBytes(24).toString("base64url");
    const shareId = `fsh_${randomBytes(6).toString("hex")}`;
    const sha256 = await computeFileSha256(realPath);

    const entry = {
      shareId,
      token,
      filePath: realPath,
      name: sanitizeDisplayFilename(path.basename(realPath)),
      size: st.size,
      mime: guessFileMime(realPath),
      sha256,
      sha256Size: st.size,
      sha256MtimeMs: st.mtimeMs,
      createdAtMs: currentMs,
      expiresAtMs: currentMs + resolvedTtlMin * 60_000,
      maxDownloads: resolvedMaxDownloads,
      downloadCount: 0,
      lastTransport: "",
      lastAccessedAtMs: null,
    };

    entriesByToken.set(token, entry);
    tokenByShareId.set(shareId, token);
    persist();
    syncPruneTimer();
    return formatOwnerSummary(entry, currentMs);
  }

  function listShares() {
    pruneExpired();
    const currentMs = now();
    return Array.from(entriesByToken.values())
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .map((entry) => formatOwnerSummary(entry, currentMs));
  }

  function getOwnerShare(idOrToken) {
    pruneExpired();
    const entry = findEntryByIdOrToken(idOrToken);
    if (!entry) return null;
    return formatOwnerSummary(entry, now());
  }

  function extendShare(idOrToken, { addMinutes, ttlMinutes, ttlKey } = {}) {
    pruneExpired();
    const entry = findEntryByIdOrToken(idOrToken);
    if (!entry) return null;
    const currentMs = now();
    let nextExpiresAtMs;
    if (ttlKey || ttlMinutes !== undefined) {
      const mins = normalizeFileShareTtlMinutes({ ttlMinutes, ttlKey });
      nextExpiresAtMs = currentMs + mins * 60_000;
    } else {
      const addMin = Math.min(
        MAX_TTL_MINUTES,
        Math.max(MIN_TTL_MINUTES, Math.round(Number(addMinutes) || DEFAULT_TTL_MINUTES))
      );
      nextExpiresAtMs = Math.max(currentMs, entry.expiresAtMs) + addMin * 60_000;
    }
    const hardCapMs = currentMs + MAX_TTL_MINUTES * 60_000;
    entry.expiresAtMs = Math.min(hardCapMs, nextExpiresAtMs);
    persist();
    return formatOwnerSummary(entry, currentMs);
  }

  function revokeShare(idOrToken) {
    pruneExpired();
    const entry = findEntryByIdOrToken(idOrToken);
    if (!entry) return { revoked: false };
    // Safety invariant: ONLY remove token mapping; NEVER unlink/delete entry.filePath!
    removeMappingOnly(entry);
    persist();
    syncPruneTimer();
    return { revoked: true, shareId: entry.shareId };
  }

  function revokeAllShares() {
    const count = entriesByToken.size;
    // Safety invariant: ONLY clear mappings; NEVER delete any source files!
    entriesByToken.clear();
    tokenByShareId.clear();
    seenDownloadsByToken.clear();
    persist();
    syncPruneTimer();
    return { revoked: count > 0, count };
  }

  async function resolvePublicMeta(token) {
    pruneExpired();
    if (!isValidFileShareToken(token)) {
      return { ok: false, reason: "not_found", statusCode: 404 };
    }
    const entry = findEntryByIdOrToken(token);
    if (!entry) {
      return { ok: false, reason: "not_found", statusCode: 404 };
    }
    const currentMs = now();
    if (entry.expiresAtMs <= currentMs) {
      removeMappingOnly(entry);
      persist();
      syncPruneTimer();
      return { ok: false, reason: "expired", statusCode: 410 };
    }
    if (isExhausted(entry)) {
      return { ok: false, reason: "exhausted", statusCode: 410 };
    }
    let st;
    try {
      st = await verifyEntrySourceFile(entry);
      await ensureEntrySha256(entry, st);
    } catch {
      return { ok: false, reason: "unavailable", statusCode: 410 };
    }
    return {
      ok: true,
      meta: formatPublicMeta(entry, currentMs),
    };
  }

  async function openForTransfer(token, { transport = "", dlId = "", countDownload = true } = {}) {
    pruneExpired();
    if (!isValidFileShareToken(token)) {
      return { ok: false, reason: "not_found", statusCode: 404 };
    }
    const entry = findEntryByIdOrToken(token);
    if (!entry) {
      return { ok: false, reason: "not_found", statusCode: 404 };
    }
    const currentMs = now();
    if (entry.expiresAtMs <= currentMs) {
      removeMappingOnly(entry);
      persist();
      syncPruneTimer();
      return { ok: false, reason: "expired", statusCode: 410 };
    }

    const cleanDlId = String(dlId || "").trim().slice(0, 96);
    const seenMap = pruneSeenDownloadIds(entry.token, currentMs);
    const alreadyCountedSession = Boolean(cleanDlId && seenMap && seenMap.has(cleanDlId));

    if (!alreadyCountedSession && isExhausted(entry)) {
      return { ok: false, reason: "exhausted", statusCode: 410 };
    }

    let st;
    try {
      st = await verifyEntrySourceFile(entry);
      await ensureEntrySha256(entry, st);
    } catch {
      return { ok: false, reason: "unavailable", statusCode: 410 };
    }

    let mutated = false;
    if (countDownload && !alreadyCountedSession) {
      entry.downloadCount += 1;
      entry.lastAccessedAtMs = currentMs;
      if (cleanDlId) {
        let map = seenDownloadsByToken.get(entry.token);
        if (!map) {
          map = new Map();
          seenDownloadsByToken.set(entry.token, map);
        }
        map.set(cleanDlId, currentMs);
      }
      mutated = true;
    }
    const normTransport = String(transport || "").trim().toLowerCase();
    if (["lan", "p2p", "tunnel"].includes(normTransport) && entry.lastTransport !== normTransport) {
      entry.lastTransport = normTransport;
      mutated = true;
    }
    if (mutated) persist();

    return {
      ok: true,
      filePath: entry.filePath,
      stat: st,
      meta: formatPublicMeta(entry, currentMs),
    };
  }

  function recordTransport(token, transport) {
    const entry = findEntryByIdOrToken(token);
    if (!entry) return false;
    const norm = String(transport || "").trim().toLowerCase();
    if (!["lan", "p2p", "tunnel"].includes(norm)) return false;
    entry.lastTransport = norm;
    entry.lastAccessedAtMs = now();
    persist();
    return true;
  }

  function getStats() {
    pruneExpired();
    return {
      activeCount: entriesByToken.size,
      maxActive: MAX_ACTIVE_FILE_SHARES,
    };
  }

  function dispose() {
    if (pruneTimer) {
      clearInterval(pruneTimer);
      pruneTimer = null;
    }
  }

  loadFromDisk();
  syncPruneTimer();

  return {
    createShare,
    listShares,
    getOwnerShare,
    extendShare,
    revokeShare,
    revokeAllShares,
    resolvePublicMeta,
    openForTransfer,
    recordTransport,
    pruneExpired,
    getStats,
    dispose,
  };
}
