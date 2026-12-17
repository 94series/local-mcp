import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createWriteStream, existsSync } from "node:fs";
import { appendFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { isPathInside } from "../core/config.js";

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MiB
export const MAX_ATTACHMENTS_PER_MESSAGE = 12;
export const WORKSPACE_UPLOADS_DIRNAME = ".local-mcp-uploads";
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

const MIME_EXT_MAP = {
  "image/webp": ".webp",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/gif": ".gif",
  "image/avif": ".avif",
  "image/bmp": ".bmp",
  "image/svg+xml": ".svg",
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
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".pdf": "application/pdf",
};

const SAFE_INLINE_IMAGE_MIMES = new Set([
  "image/webp",
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/avif",
  "image/bmp",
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
  return SAFE_INLINE_IMAGE_MIMES.has(mime);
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
    if (!record?.id || !record?.path || !record?.workspaceDir) return;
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

  function registerSavedRecord(meta, { sessionId = "", size = 0 }) {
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
      persistIndexRecord(record);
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

  return {
    rootDir,
    saveAttachment,
    saveAttachmentStream,
    getAttachment,
    resolveAttachments,
  };
}
