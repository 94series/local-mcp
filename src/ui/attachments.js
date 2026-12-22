import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { isPathInside } from "../core/config.js";

export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
export const MAX_JSON_ATTACHMENT_BYTES = 20 * 1024 * 1024; // 20 MiB cap for legacy Base64 JSON payloads
export const MAX_CHUNK_BYTES = 16 * 1024 * 1024; // 16 MiB per chunk safety cap
export const MAX_ATTACHMENTS_PER_MESSAGE = 12;
export const WORKSPACE_UPLOADS_DIRNAME = ".local-mcp-uploads";
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const CHUNK_BUCKET_DIR = "_chunks";

const MIME_EXT_MAP = {
  "image/webp": ".webp",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/gif": ".gif",
  "image/avif": ".avif",
  "image/bmp": ".bmp",
  "image/svg+xml": ".svg",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "video/x-matroska": ".mkv",
  "video/x-msvideo": ".avi",
  "video/ogg": ".ogv",
  "audio/mpeg": ".mp3",
  "audio/mp4": ".m4a",
  "audio/wav": ".wav",
  "audio/ogg": ".ogg",
  "audio/webm": ".weba",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "application/json": ".json",
  "application/pdf": ".pdf",
};

const EXT_MIME_MAP = {
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".ogv": "video/ogg",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".pdf": "application/pdf",
};

const SAFE_INLINE_MEDIA_MIMES = new Set([
  "image/webp",
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/avif",
  "image/bmp",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/ogg",
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
  "audio/ogg",
  "audio/opus",
  "audio/flac",
  "audio/aac",
]);

const gitExcludeLocks = new Map();

export async function resolveGitExcludePath(workspaceDir) {
  const cleanDir = String(workspaceDir || "").trim();
  if (!cleanDir) return "";
  const dotGitPath = path.join(cleanDir, ".git");
  const st = await stat(dotGitPath).catch(() => null);
  if (!st) return "";
  if (st.isDirectory()) {
    return path.join(dotGitPath, "info", "exclude");
  }
  if (st.isFile()) {
    const content = await readFile(dotGitPath, "utf8").catch(() => "");
    const match = content.match(/^gitdir:\s*(.+)$/mi);
    if (!match) return "";
    const gitDir = path.resolve(cleanDir, match[1].trim());
    const gitDirSt = await stat(gitDir).catch(() => null);
    if (!gitDirSt || !gitDirSt.isDirectory()) return "";
    const commonDirFile = path.join(gitDir, "commondir");
    if (existsSync(commonDirFile)) {
      const relCommon = (await readFile(commonDirFile, "utf8").catch(() => "")).trim();
      if (relCommon) {
        const commonDir = path.resolve(gitDir, relCommon);
        if (existsSync(commonDir)) {
          return path.join(commonDir, "info", "exclude");
        }
      }
    }
    return path.join(gitDir, "info", "exclude");
  }
  return "";
}

export async function ensureGitExcludeEntry(workspaceDir, entry = `${WORKSPACE_UPLOADS_DIRNAME}/`) {
  const excludePath = await resolveGitExcludePath(workspaceDir);
  if (!excludePath) return { ok: false, updated: false, excludePath: "" };

  const prevLock = gitExcludeLocks.get(excludePath) || Promise.resolve();
  const nextLock = prevLock
    .catch(() => {})
    .then(async () => {
      const normalizedTarget = String(entry || "").trim().replace(/\/+$/, "");
      const existing = await readFile(excludePath, "utf8").catch(() => "");
      const hasEntry = existing
        .split(/\r?\n/)
        .some((line) => {
          const trimmed = line.trim().replace(/\/+$/, "");
          return trimmed === normalizedTarget;
        });
      if (hasEntry) {
        return { ok: true, updated: false, excludePath };
      }
      await mkdir(path.dirname(excludePath), { recursive: true });
      const prefix = existing && !existing.endsWith("\n") ? "\n" : "";
      await appendFile(excludePath, `${prefix}${entry}\n`, "utf8");
      return { ok: true, updated: true, excludePath };
    });
  gitExcludeLocks.set(excludePath, nextLock);
  try {
    return await nextLock;
  } finally {
    if (gitExcludeLocks.get(excludePath) === nextLock) {
      gitExcludeLocks.delete(excludePath);
    }
  }
}

export function sanitizeSessionBucket(sessionId) {
  const raw = String(sessionId || "").trim() || "default";
  const slug = raw
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24) || "session";
  const hash = createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 12);
  return `${slug}-${hash}`;
}

export function sanitizeAttachmentFileName(rawName, mimeType = "") {
  const normalized = String(rawName || "").replace(/\\/g, "/");
  const base = path.posix.basename(normalized).trim();
  const stripped = base
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/^\.+/, "");
  const cleanMime = String(mimeType || "").split(";")[0].trim().toLowerCase();
  const fallbackExt = MIME_EXT_MAP[cleanMime] || "";
  if (!stripped || /^\.?env(?:\.|$)/i.test(stripped)) {
    return `attachment${fallbackExt || ".bin"}`;
  }
  const parsed = path.posix.parse(stripped);
  const ext = parsed.ext.slice(0, 16) || fallbackExt;
  const stem = (parsed.name || "attachment").slice(0, 64);
  const combined = `${stem}${ext}`;
  return /^\.?env(?:\.|$)/i.test(combined) ? `file_${combined}` : combined;
}

export function classifyAttachmentKind(mimeType = "", fileName = "") {
  const mime = String(mimeType || "").split(";")[0].trim().toLowerCase();
  const ext = path.extname(String(fileName || "")).toLowerCase();
  if (mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(ext)) {
    return "image";
  }
  return "file";
}

export function isSafeInlinePreviewMime(mimeType = "") {
  const mime = String(mimeType || "").split(";")[0].trim().toLowerCase();
  return SAFE_INLINE_MEDIA_MIMES.has(mime);
}

export function createAttachmentStore({
  homeDir = os.homedir(),
  attachmentsDir = "",
  maxBytes = MAX_ATTACHMENT_BYTES,
  ttlMs = DEFAULT_TTL_MS,
  getWorkspaceDirs = null,
  isWorkspaceAllowed = null,
} = {}) {
  const rootDir = path.resolve(attachmentsDir || path.join(homeDir || os.homedir(), ".local-mcp", "attachments"));
  const indexFilePath = path.join(rootDir, "index.json");
  const MAX_PERSISTED_INDEX_ENTRIES = 2000;
  const MAX_SUBDIR_SCAN_ENTRIES = 200;
  const registry = new Map();
  const knownWorkspaceDirs = new Set();
  let persistedIndex = null;
  let persistWriteChain = Promise.resolve();
  let lastPruneAt = 0;

  async function loadPersistedIndex() {
    if (persistedIndex) return persistedIndex;
    persistedIndex = new Map();
    try {
      if (!existsSync(indexFilePath)) return persistedIndex;
      const raw = await readFile(indexFilePath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (/^att_[a-f0-9]{16}$/.test(k) && v && typeof v === "object" && typeof v.path === "string") {
            persistedIndex.set(k, v);
          }
        }
      }
    } catch {}
    return persistedIndex;
  }

  function persistIndexRecord(record) {
    if (!record?.id || !record?.path || !record?.workspaceDir) return Promise.resolve();
    persistWriteChain = persistWriteChain
      .catch(() => {})
      .then(async () => {
        const map = await loadPersistedIndex();
        map.delete(record.id);
        map.set(record.id, {
          path: record.path,
          workspaceDir: record.workspaceDir,
          name: record.name,
          mimeType: record.mimeType,
          size: record.size,
          kind: record.kind,
          relativePath: record.relativePath || "",
          createdAt: record.createdAt || Date.now(),
        });
        while (map.size > MAX_PERSISTED_INDEX_ENTRIES) {
          const oldest = map.keys().next().value;
          if (!oldest) break;
          map.delete(oldest);
        }
        await mkdir(rootDir, { recursive: true });
        const payload = JSON.stringify(Object.fromEntries(map.entries()));
        await writeFile(indexFilePath, payload, "utf8");
      })
      .catch(() => {});
    return persistWriteChain;
  }

  async function pruneExpiredIfNeeded() {
    const now = Date.now();
    if (now - lastPruneAt < 10 * 60 * 1000) return;
    lastPruneAt = now;
    try {
      if (!existsSync(rootDir)) return;
      const buckets = await readdir(rootDir, { withFileTypes: true });
      for (const b of buckets) {
        if (!b.isDirectory()) continue;
        const bPath = path.join(rootDir, b.name);
        if (!isPathInside(rootDir, bPath)) continue;
        try {
          const entries = await readdir(bPath, { withFileTypes: true });
          let remaining = entries.length;
          for (const ent of entries) {
            const fPath = path.join(bPath, ent.name);
            const st = await stat(fPath).catch(() => null);
            if (st && now - st.mtimeMs > ttlMs) {
              await rm(fPath, { recursive: true, force: true }).catch(() => {});
              remaining -= 1;
            }
          }
          if (remaining <= 0) {
            await rm(bPath, { recursive: true, force: true }).catch(() => {});
          }
        } catch {}
      }
    } catch {}
  }

  function prepareTarget({ sessionId = "", workspaceDir = "", name = "", mimeType = "application/octet-stream" }) {
    const bucket = sanitizeSessionBucket(sessionId);
    const rawMime =
      String(mimeType || "application/octet-stream").split(";")[0].trim().toLowerCase() || "application/octet-stream";
    const safeName = sanitizeAttachmentFileName(name, rawMime);
    const extMime = EXT_MIME_MAP[path.extname(safeName).toLowerCase()] || "";
    const cleanMime =
      rawMime === "application/octet-stream" && extMime ? extMime : rawMime;
    const id = `att_${randomBytes(8).toString("hex")}`;
    const cleanWorkspace = String(workspaceDir || "").trim();

    if (cleanWorkspace) {
      const wsRoot = path.resolve(cleanWorkspace);
      const uploadsDir = path.resolve(wsRoot, WORKSPACE_UPLOADS_DIRNAME);
      const fileName = `${id}-${safeName}`;
      const targetPath = path.resolve(uploadsDir, fileName);
      if (!isPathInside(wsRoot, uploadsDir) || !isPathInside(uploadsDir, targetPath)) {
        const err = new Error("Attachment path escapes workspace sandbox.");
        err.statusCode = 403;
        throw err;
      }
      knownWorkspaceDirs.add(wsRoot);
      return {
        id,
        bucket,
        cleanMime,
        safeName,
        targetDir: uploadsDir,
        targetPath,
        workspaceDir: wsRoot,
        relativePath: `${WORKSPACE_UPLOADS_DIRNAME}/${fileName}`,
      };
    }

    const targetDir = path.resolve(rootDir, bucket);
    const targetPath = path.resolve(targetDir, `${id}-${safeName}`);
    if (!isPathInside(rootDir, targetDir) || !isPathInside(rootDir, targetPath)) {
      const err = new Error("Attachment path escapes sandbox.");
      err.statusCode = 403;
      throw err;
    }
    return {
      id,
      bucket,
      cleanMime,
      safeName,
      targetDir,
      targetPath,
      workspaceDir: "",
      relativePath: "",
    };
  }

  async function registerSavedRecord(meta, { sessionId = "", size = 0 }) {
    const kind = classifyAttachmentKind(meta.cleanMime, meta.safeName);
    const record = {
      id: meta.id,
      sessionId: String(sessionId || ""),
      bucket: meta.bucket,
      name: meta.safeName,
      mimeType: meta.cleanMime,
      size,
      kind,
      path: meta.targetPath,
      ...(meta.workspaceDir ? { workspaceDir: meta.workspaceDir, relativePath: meta.relativePath } : {}),
      previewUrl: `/api/ui/attachments/file?id=${encodeURIComponent(meta.id)}`,
      createdAt: Date.now(),
    };
    registry.set(meta.id, record);
    if (meta.workspaceDir) {
      await persistIndexRecord(record);
    }
    return record;
  }

  async function saveAttachment({
    sessionId = "",
    workspaceDir = "",
    name = "",
    mimeType = "application/octet-stream",
    buffer,
  }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new Error("Attachment payload is empty.");
    }
    if (buffer.length > maxBytes) {
      const err = new RangeError(`Attachment exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
      err.statusCode = 413;
      throw err;
    }

    const meta = prepareTarget({ sessionId, workspaceDir, name, mimeType });
    await mkdir(meta.targetDir, { recursive: true });
    if (meta.workspaceDir) {
      await ensureGitExcludeEntry(meta.workspaceDir).catch(() => {});
    }
    await writeFile(meta.targetPath, buffer);
    if (!meta.workspaceDir) void pruneExpiredIfNeeded();
    return registerSavedRecord(meta, { sessionId, size: buffer.length });
  }

  async function saveAttachmentStream({
    sessionId = "",
    workspaceDir = "",
    name = "",
    mimeType = "application/octet-stream",
    stream,
    contentLength = 0,
  }) {
    if (!stream || typeof stream[Symbol.asyncIterator] !== "function") {
      throw new Error("Missing attachment stream.");
    }
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      const err = new RangeError(`Attachment exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
      err.statusCode = 413;
      throw err;
    }

    const meta = prepareTarget({ sessionId, workspaceDir, name, mimeType });
    await mkdir(meta.targetDir, { recursive: true });
    const excludePromise = meta.workspaceDir
      ? ensureGitExcludeEntry(meta.workspaceDir).catch(() => {})
      : Promise.resolve();

    const ws = createWriteStream(meta.targetPath, { flags: "wx" });
    const openErrorPromise = new Promise((_, reject) => {
      ws.once("error", reject);
    });
    let totalBytes = 0;

    try {
      for await (const rawChunk of stream) {
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        if (chunk.length === 0) continue;
        totalBytes += chunk.length;
        if (totalBytes > maxBytes) {
          const err = new RangeError(`Attachment exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
          err.statusCode = 413;
          throw err;
        }
        if (!ws.write(chunk)) {
          await Promise.race([once(ws, "drain"), openErrorPromise]);
        }
      }
      if (totalBytes === 0) {
        throw new Error("Attachment payload is empty.");
      }
      ws.end();
      await Promise.race([once(ws, "finish"), openErrorPromise]);
      await excludePromise;
      if (!meta.workspaceDir) void pruneExpiredIfNeeded();
      return registerSavedRecord(meta, { sessionId, size: totalBytes });
    } catch (err) {
      try { ws.destroy(); } catch {}
      await rm(meta.targetPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  function isAllowedCachedAttachmentPath(cached) {
    if (!cached?.path || !existsSync(cached.path)) return false;
    if (isPathInside(rootDir, cached.path)) return true;
    if (cached.workspaceDir) {
      const uploadsDir = path.resolve(cached.workspaceDir, WORKSPACE_UPLOADS_DIRNAME);
      if (isPathInside(uploadsDir, cached.path)) return true;
    }
    return false;
  }

  async function findInDirectoryById(dirPath, id, { workspaceDir = "", bucket = "" } = {}) {
    if (!existsSync(dirPath)) return null;
    const prefix = `${id}-`;
    const files = await readdir(dirPath, { withFileTypes: true }).catch(() => []);
    for (const f of files) {
      if (!f.isFile() || !f.name.startsWith(prefix)) continue;
      const full = path.resolve(dirPath, f.name);
      if (!isPathInside(dirPath, full)) continue;
      const st = await stat(full).catch(() => null);
      if (!st) continue;
      const name = f.name.slice(prefix.length) || "attachment";
      const ext = path.extname(name).toLowerCase();
      const inferredMime = EXT_MIME_MAP[ext] || "application/octet-stream";
      const kind = classifyAttachmentKind(inferredMime, name);
      const rec = {
        id,
        sessionId: "",
        bucket,
        name,
        mimeType: inferredMime,
        size: st.size,
        kind,
        path: full,
        ...(workspaceDir
          ? { workspaceDir, relativePath: `${WORKSPACE_UPLOADS_DIRNAME}/${f.name}` }
          : {}),
        previewUrl: `/api/ui/attachments/file?id=${encodeURIComponent(id)}`,
        createdAt: st.mtimeMs,
      };
      registry.set(id, rec);
      return rec;
    }
    return null;
  }

  function isAllowedWorkspaceDir(wsDir) {
    if (!wsDir) return false;
    if (typeof isWorkspaceAllowed === "function") {
      try {
        return Boolean(isWorkspaceAllowed(wsDir));
      } catch {
        return false;
      }
    }
    return true;
  }

  async function getAttachment(rawId, { extraWorkspaceDirs = [] } = {}) {
    const id = String(rawId || "").trim();
    if (!/^att_[a-f0-9]{16}$/.test(id)) return null;
    const cached = registry.get(id);
    if (isAllowedCachedAttachmentPath(cached)) {
      return cached;
    }

    if (existsSync(rootDir)) {
      const buckets = await readdir(rootDir, { withFileTypes: true }).catch(() => []);
      for (const b of buckets) {
        if (!b.isDirectory()) continue;
        const bPath = path.resolve(rootDir, b.name);
        if (!isPathInside(rootDir, bPath)) continue;
        const found = await findInDirectoryById(bPath, id, { bucket: b.name });
        if (found) return found;
      }
    }

    const extraDirs = typeof getWorkspaceDirs === "function" ? getWorkspaceDirs() : [];
    const candidateWs = new Set(knownWorkspaceDirs);
    for (const d of [
      ...(Array.isArray(extraWorkspaceDirs) ? extraWorkspaceDirs : []),
      ...(Array.isArray(extraDirs) ? extraDirs : []),
    ]) {
      const clean = String(d || "").trim();
      if (clean) candidateWs.add(path.resolve(clean));
    }
    for (const wsRoot of candidateWs) {
      const uploadsDir = path.resolve(wsRoot, WORKSPACE_UPLOADS_DIRNAME);
      if (!isPathInside(wsRoot, uploadsDir)) continue;
      const found = await findInDirectoryById(uploadsDir, id, { workspaceDir: wsRoot });
      if (found) {
        knownWorkspaceDirs.add(wsRoot);
        return found;
      }
    }

    // Check persisted workspace attachment index across restarts/reloads
    const idxMap = await loadPersistedIndex();
    const indexed = idxMap.get(id);
    if (indexed?.path && indexed?.workspaceDir) {
      const wsRoot = path.resolve(String(indexed.workspaceDir));
      const uploadsDir = path.resolve(wsRoot, WORKSPACE_UPLOADS_DIRNAME);
      const targetPath = path.resolve(String(indexed.path));
      const baseName = path.basename(targetPath);
      if (
        isAllowedWorkspaceDir(wsRoot) &&
        isPathInside(wsRoot, uploadsDir) &&
        isPathInside(uploadsDir, targetPath) &&
        baseName.startsWith(`${id}-`) &&
        existsSync(targetPath)
      ) {
        const st = await stat(targetPath).catch(() => null);
        if (st && st.isFile()) {
          const name = baseName.slice(`${id}-`.length) || indexed.name || "attachment";
          const ext = path.extname(name).toLowerCase();
          const storedMime = String(indexed.mimeType || "").split(";")[0].trim().toLowerCase();
          const inferredMime =
            storedMime && storedMime !== "application/octet-stream"
              ? storedMime
              : EXT_MIME_MAP[ext] || "application/octet-stream";
          const rec = {
            id,
            sessionId: "",
            bucket: "",
            name,
            mimeType: inferredMime,
            size: st.size,
            kind: classifyAttachmentKind(inferredMime, name),
            path: targetPath,
            workspaceDir: wsRoot,
            relativePath: `${WORKSPACE_UPLOADS_DIRNAME}/${baseName}`,
            previewUrl: `/api/ui/attachments/file?id=${encodeURIComponent(id)}`,
            createdAt: st.mtimeMs,
          };
          knownWorkspaceDirs.add(wsRoot);
          registry.set(id, rec);
          return rec;
        }
      }
    }

    // Bounded 1-level child workspace scan (handles parent allowedRoots like ~/Documents/GitHub)
    let scannedSubdirs = 0;
    for (const parentRoot of candidateWs) {
      if (scannedSubdirs >= MAX_SUBDIR_SCAN_ENTRIES) break;
      if (!existsSync(parentRoot)) continue;
      const children = await readdir(parentRoot, { withFileTypes: true }).catch(() => []);
      for (const ch of children) {
        if (scannedSubdirs >= MAX_SUBDIR_SCAN_ENTRIES) break;
        if (!ch.isDirectory()) continue;
        if (ch.name.startsWith(".") || ch.name === "node_modules") continue;
        scannedSubdirs += 1;
        const childWs = path.resolve(parentRoot, ch.name);
        if (!isPathInside(parentRoot, childWs) || candidateWs.has(childWs)) continue;
        const uploadsDir = path.resolve(childWs, WORKSPACE_UPLOADS_DIRNAME);
        if (!existsSync(uploadsDir) || !isPathInside(childWs, uploadsDir)) continue;
        const found = await findInDirectoryById(uploadsDir, id, { workspaceDir: childWs });
        if (found) {
          knownWorkspaceDirs.add(childWs);
          persistIndexRecord(found);
          return found;
        }
      }
    }

    return null;
  }

  async function resolveAttachments(items) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const resolved = [];
    const seen = new Set();
    for (const item of items.slice(0, MAX_ATTACHMENTS_PER_MESSAGE)) {
      const id = typeof item === "string" ? item.trim() : String(item?.id || "").trim();
      if (!id || seen.has(id)) continue;
      const rec = await getAttachment(id);
      if (!rec) continue;
      seen.add(id);
      resolved.push(rec);
    }
    return resolved;
  }

  async function resolveChunkUploadDir(uploadId) {
    const cleanId = String(uploadId || "").trim();
    if (!/^up_[a-f0-9]{16,32}$/.test(cleanId)) {
      throw new Error("Invalid chunk upload ID.");
    }
    const chunksRoot = path.resolve(rootDir, CHUNK_BUCKET_DIR);
    const dir = path.resolve(chunksRoot, cleanId);
    if (!isPathInside(chunksRoot, dir)) {
      const err = new Error("Chunk upload path escapes sandbox.");
      err.statusCode = 403;
      throw err;
    }
    return { cleanId, chunksRoot, dir };
  }

  function expectedChunkSize(meta, chunkIndex) {
    if (chunkIndex === meta.totalChunks - 1) {
      return meta.totalSize - chunkIndex * meta.chunkSize;
    }
    return meta.chunkSize;
  }

  async function listCompletedChunkIndices(dir, meta) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const indices = [];
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const m = /^chunk_(\d+)\.part$/.exec(ent.name);
      if (!m) continue;
      const idx = Number(m[1]);
      if (!Number.isInteger(idx) || idx < 0 || idx >= meta.totalChunks) continue;
      const st = await stat(path.join(dir, ent.name)).catch(() => null);
      if (st && st.size === expectedChunkSize(meta, idx)) {
        indices.push(idx);
      }
    }
    indices.sort((a, b) => a - b);
    return indices;
  }

  async function initChunkUpload({
    sessionId = "",
    workspaceDir = "",
    name = "",
    mimeType = "application/octet-stream",
    totalSize = 0,
    chunkSize = 2 * 1024 * 1024,
    fingerprint = "",
  }) {
    const cleanTotal = Number(totalSize);
    const cleanChunk = Number(chunkSize);
    if (!Number.isFinite(cleanTotal) || cleanTotal <= 0) {
      throw new Error("Attachment payload is empty.");
    }
    if (cleanTotal > maxBytes) {
      const err = new RangeError(`Attachment exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
      err.statusCode = 413;
      throw err;
    }
    if (!Number.isFinite(cleanChunk) || cleanChunk <= 0 || cleanChunk > MAX_CHUNK_BYTES) {
      throw new Error("Invalid chunk size.");
    }
    const bucket = sanitizeSessionBucket(sessionId);
    const rawMime =
      String(mimeType || "application/octet-stream").split(";")[0].trim().toLowerCase() || "application/octet-stream";
    const safeName = sanitizeAttachmentFileName(name, rawMime);
    const extMime = EXT_MIME_MAP[path.extname(safeName).toLowerCase()] || "";
    const cleanMime = rawMime === "application/octet-stream" && extMime ? extMime : rawMime;
    const totalChunks = Math.ceil(cleanTotal / cleanChunk);
    const cleanFp = String(fingerprint || "").trim();
    const uploadId = cleanFp
      ? `up_${createHash("sha256").update(`${bucket}\0${String(workspaceDir || "").trim()}\0${cleanFp}`, "utf8").digest("hex").slice(0, 24)}`
      : `up_${randomBytes(12).toString("hex")}`;
    const { dir } = await resolveChunkUploadDir(uploadId);
    const metaPath = path.join(dir, "meta.json");

    if (existsSync(metaPath)) {
      try {
        const existing = JSON.parse(await readFile(metaPath, "utf8"));
        if (
          existing &&
          existing.bucket === bucket &&
          existing.totalSize === cleanTotal &&
          existing.chunkSize === cleanChunk &&
          existing.totalChunks === totalChunks
        ) {
          const receivedChunks = await listCompletedChunkIndices(dir, existing);
          return {
            uploadId,
            chunkSize: cleanChunk,
            totalChunks,
            totalSize: cleanTotal,
            receivedChunks,
            resumed: true,
          };
        }
      } catch {}
    }

    await rm(dir, { recursive: true, force: true }).catch(() => {});
    await mkdir(dir, { recursive: true });
    const meta = {
      uploadId,
      sessionId: String(sessionId || ""),
      bucket,
      workspaceDir: String(workspaceDir || "").trim(),
      name: safeName,
      mimeType: cleanMime,
      totalSize: cleanTotal,
      chunkSize: cleanChunk,
      totalChunks,
      createdAt: Date.now(),
    };
    await writeFile(metaPath, JSON.stringify(meta), "utf8");
    return {
      uploadId,
      chunkSize: cleanChunk,
      totalChunks,
      totalSize: cleanTotal,
      receivedChunks: [],
      resumed: false,
    };
  }

  async function saveUploadChunk({ uploadId = "", chunkIndex = -1, stream, contentLength = 0 }) {
    if (!stream || typeof stream[Symbol.asyncIterator] !== "function") {
      throw new Error("Missing chunk stream.");
    }
    const idx = Number(chunkIndex);
    const { dir } = await resolveChunkUploadDir(uploadId);
    const metaPath = path.join(dir, "meta.json");
    if (!existsSync(metaPath)) {
      const err = new Error("Chunk upload session not found.");
      err.statusCode = 404;
      throw err;
    }
    const meta = JSON.parse(await readFile(metaPath, "utf8"));
    if (!Number.isInteger(idx) || idx < 0 || idx >= meta.totalChunks) {
      throw new Error("Invalid chunk index.");
    }
    const expected = expectedChunkSize(meta, idx);
    if (Number.isFinite(contentLength) && contentLength > 0 && contentLength > expected) {
      const err = new RangeError("Chunk exceeds expected size.");
      err.statusCode = 413;
      throw err;
    }

    const partPath = path.join(dir, `chunk_${idx}.part`);
    const tmpPath = path.join(dir, `chunk_${idx}.tmp.${randomBytes(4).toString("hex")}`);
    const ws = createWriteStream(tmpPath, { flags: "wx" });
    const openErrorPromise = new Promise((_, reject) => {
      ws.once("error", reject);
    });
    let received = 0;

    try {
      for await (const rawChunk of stream) {
        const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        if (buf.length === 0) continue;
        received += buf.length;
        if (received > expected) {
          const err = new RangeError("Chunk exceeds expected size.");
          err.statusCode = 413;
          throw err;
        }
        if (!ws.write(buf)) {
          await Promise.race([once(ws, "drain"), openErrorPromise]);
        }
      }
      ws.end();
      await Promise.race([once(ws, "finish"), openErrorPromise]);
      if (received !== expected) {
        throw new Error(`Incomplete chunk: expected ${expected} bytes, got ${received}.`);
      }
      await rename(tmpPath, partPath);
      return { ok: true, uploadId, chunkIndex: idx, size: received };
    } catch (err) {
      try { ws.destroy(); } catch {}
      await rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  async function completeChunkUpload({ uploadId = "", sessionId = "", workspaceDir = "" }) {
    const { dir } = await resolveChunkUploadDir(uploadId);
    const metaPath = path.join(dir, "meta.json");
    if (!existsSync(metaPath)) {
      const err = new Error("Chunk upload session not found.");
      err.statusCode = 404;
      throw err;
    }
    const meta = JSON.parse(await readFile(metaPath, "utf8"));
    const targetSessionId = String(sessionId || meta.sessionId || "").trim();
    const targetWorkspace = String(workspaceDir || meta.workspaceDir || "").trim();
    const target = prepareTarget({
      sessionId: targetSessionId,
      workspaceDir: targetWorkspace,
      name: meta.name,
      mimeType: meta.mimeType,
    });
    await mkdir(target.targetDir, { recursive: true });
    const excludePromise = target.workspaceDir
      ? ensureGitExcludeEntry(target.workspaceDir).catch(() => {})
      : Promise.resolve();

    const ws = createWriteStream(target.targetPath, { flags: "wx" });
    const openErrorPromise = new Promise((_, reject) => {
      ws.once("error", reject);
    });
    let mergedBytes = 0;

    try {
      for (let i = 0; i < meta.totalChunks; i += 1) {
        const partPath = path.join(dir, `chunk_${i}.part`);
        const expected = expectedChunkSize(meta, i);
        const st = await stat(partPath).catch(() => null);
        if (!st || st.size !== expected) {
          throw new Error(`Missing or incomplete chunk ${i}.`);
        }
        const rs = createReadStream(partPath, { highWaterMark: 256 * 1024 });
        for await (const buf of rs) {
          mergedBytes += buf.length;
          if (!ws.write(buf)) {
            await Promise.race([once(ws, "drain"), openErrorPromise]);
          }
        }
      }
      if (mergedBytes !== meta.totalSize) {
        throw new Error(`Merged size mismatch: expected ${meta.totalSize}, got ${mergedBytes}.`);
      }
      ws.end();
      await Promise.race([once(ws, "finish"), openErrorPromise]);
      await excludePromise;
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      if (!target.workspaceDir) void pruneExpiredIfNeeded();
      return registerSavedRecord(target, { sessionId: targetSessionId, size: mergedBytes });
    } catch (err) {
      try { ws.destroy(); } catch {}
      await rm(target.targetPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  return {
    rootDir,
    saveAttachment,
    saveAttachmentStream,
    initChunkUpload,
    saveUploadChunk,
    completeChunkUpload,
    getAttachment,
    resolveAttachments,
  };
}
