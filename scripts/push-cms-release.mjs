import "../src/core/require-node24.js";
import { createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DEFAULT_CMS_WEBHOOK_URL = "https://localmcp.net/api/cms/release-upsert";
export const DEFAULT_REPO_URL = "https://github.com/ssesweb/local-mcp";
export const DEFAULT_TIMEOUT_MS = 15000;
export const DEFAULT_MAX_RETRIES = 3;
export const DEFAULT_BASE_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 10000;
const MAX_RESPONSE_SNIPPET_CHARS = 240;

const STABLE_TAG_RE = /^v\d+\.\d+\.\d+$/;
const PREVIEW_ARCHIVE_TAG_RE = /^v\d+\.\d+\.\d+-[A-Za-z0-9.-]+$/;

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = "true";
    }
  }
  return out;
}

function isBoolFlag(val) {
  return val === true || val === "true" || val === "1";
}

function guessContentType(keyOrName) {
  const lower = String(keyOrName || "").toLowerCase();
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".txt")) return "text/plain; charset=utf-8";
  if (lower.endsWith(".msi")) return "application/x-msi";
  if (lower.endsWith(".appimage")) return "application/octet-stream";
  if (lower.endsWith(".deb")) return "application/vnd.debian.binary-package";
  if (lower.endsWith(".dmg")) return "application/x-apple-diskimage";
  if (lower.endsWith(".apk")) return "application/vnd.android.package-archive";
  if (lower.endsWith(".zip")) return "application/zip";
  return "application/octet-stream";
}

function mapStableAssetToLatestAlias(name, version) {
  const cleanVer = String(version || "").replace(/^v/i, "").trim();
  const base = path.basename(String(name || ""));
  if (
    base === "SHA256SUMS.txt" ||
    base === "android-version.json" ||
    base === "LocalMCP-win-x64.msi" ||
    base === "LocalMCP-win-x64-portable.zip" ||
    base === "LocalMCP-mac-arm64.dmg" ||
    base === "LocalMCP-mac-arm64.zip" ||
    base === "LocalMCP-linux-x64.AppImage" ||
    base === "LocalMCP-linux-x64.deb" ||
    base === "LocalMCP-android.apk"
  ) {
    return base;
  }
  if (!cleanVer) return "";
  if (base === `LocalMCP-${cleanVer}-mac-arm64.zip`) return "LocalMCP-mac-arm64.zip";
  if (base === `LocalMCP-${cleanVer}-mac-arm64.dmg`) return "LocalMCP-mac-arm64.dmg";
  if (base === `LocalMCP-${cleanVer}-linux-x64.AppImage`) return "LocalMCP-linux-x64.AppImage";
  if (base === `LocalMCP-${cleanVer}-linux-x64.deb`) return "LocalMCP-linux-x64.deb";
  if (base === `LocalMCP-${cleanVer}-win-x64.msi`) return "LocalMCP-win-x64.msi";
  if (base === `LocalMCP-${cleanVer}-win-x64-portable.zip`) return "LocalMCP-win-x64-portable.zip";
  if (base === `LocalMCP-${cleanVer}-android.apk`) return "LocalMCP-android.apk";
  return "";
}

function isUnversionedLatestAliasBinary(name) {
  const base = path.basename(String(name || ""));
  return (
    base === "LocalMCP-win-x64.msi" ||
    base === "LocalMCP-win-x64-portable.zip" ||
    base === "LocalMCP-mac-arm64.dmg" ||
    base === "LocalMCP-mac-arm64.zip" ||
    base === "LocalMCP-linux-x64.AppImage" ||
    base === "LocalMCP-linux-x64.deb" ||
    base === "LocalMCP-android.apk"
  );
}

function shouldSkipLegacyStableAsset(name) {
  const base = path.basename(String(name || ""));
  return (
    base === "LocalMCP-app.zip" ||
    base === "LocalMCP-app-manifest.json" ||
    /^LocalMCP-\d+\.\d+\.\d+-app\.zip$/i.test(base)
  );
}

export function parseSha256SumsMap(text) {
  const map = {};
  for (const rawLine of String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const m = rawLine.trim().match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (m) {
      map[path.basename(m[2].trim())] = m[1].toLowerCase();
    }
  }
  return map;
}

export function extractRelativeReleasePath(rawUrl) {
  const clean = String(rawUrl || "").trim();
  if (!clean) return "";
  if (/^\/?releases\/(?:download\/[^/]+|latest\/download)\/.+/.test(clean)) {
    return clean.replace(/^\/+/, "");
  }
  try {
    const parsed = new URL(clean);
    const p = parsed.pathname || "";
    const idx = p.indexOf("/releases/");
    if (idx >= 0) {
      return p.slice(idx + 1);
    }
  } catch {
    return "";
  }
  return "";
}

export function classifyAsset(name) {
  const base = path.basename(String(name || ""));
  const lower = base.toLowerCase();

  let platform = "common";
  if (lower.includes("win-x64") || lower.endsWith(".msi") || lower === "localmcp-app-manifest.json" || lower.endsWith("-app.zip") || lower === "localmcp-app.zip") {
    platform = "windows";
  } else if (lower.includes("mac-arm64") || lower.endsWith(".dmg")) {
    platform = "macos";
  } else if (lower.includes("linux-x64") || lower.endsWith(".appimage") || lower.endsWith(".deb")) {
    platform = "linux";
  } else if (lower.includes("android") || lower.endsWith(".apk")) {
    platform = "android";
  }

  let kind = "artifact";
  if (lower.endsWith(".msi") || lower.endsWith(".dmg") || lower.endsWith(".appimage") || lower.endsWith(".deb") || lower.endsWith(".apk")) {
    kind = "installer";
  } else if (lower.includes("portable.zip")) {
    kind = "portable";
  } else if (lower.endsWith("-app.zip") || lower === "localmcp-app.zip") {
    kind = "delta";
  } else if (lower === "localmcp-app-manifest.json") {
    kind = "delta_manifest";
  } else if (lower.includes("mac-arm64") && lower.endsWith(".zip")) {
    kind = "archive";
  } else if (lower.startsWith("sha256sums") && lower.endsWith(".txt")) {
    kind = "checksums";
  } else if (lower.endsWith("version.json")) {
    kind = "manifest";
  }

  return { platform, kind };
}

/**
 * Resolve channel-isolated webhook secret.
 * - stable: prefers CMS_STABLE_WEBHOOK_SECRET, falls back to legacy CMS_WEBHOOK_SECRET if unset.
 * - preview: ONLY accepts CMS_PREVIEW_WEBHOOK_SECRET so preview runs can never use the stable secret.
 */
export function resolveCmsWebhookSecret({ channel, explicitSecret = "", env = process.env } = {}) {
  const cleanChannel = String(channel || "").trim().toLowerCase();
  const explicit = String(explicitSecret || "").trim();
  if (cleanChannel === "preview") {
    if (explicit) return { secret: explicit, secretEnvName: "CLI_SECRET" };
    const previewSecret = String(env?.CMS_PREVIEW_WEBHOOK_SECRET || "").trim();
    return { secret: previewSecret, secretEnvName: "CMS_PREVIEW_WEBHOOK_SECRET" };
  }
  if (cleanChannel === "stable") {
    if (explicit) return { secret: explicit, secretEnvName: "CLI_SECRET" };
    const stableSecret = String(env?.CMS_STABLE_WEBHOOK_SECRET || "").trim();
    if (stableSecret) return { secret: stableSecret, secretEnvName: "CMS_STABLE_WEBHOOK_SECRET" };
    const fallbackSecret = String(env?.CMS_WEBHOOK_SECRET || "").trim();
    if (fallbackSecret) return { secret: fallbackSecret, secretEnvName: "CMS_WEBHOOK_SECRET" };
    return { secret: "", secretEnvName: "CMS_STABLE_WEBHOOK_SECRET" };
  }
  throw new Error(`Invalid channel "${channel}"; expected stable or preview`);
}

export function signCmsWebhookRequest({ secret, rawBody, timestamp, nonce } = {}) {
  const cleanSecret = String(secret || "");
  if (!cleanSecret) {
    throw new Error("Cannot sign CMS webhook request with an empty secret");
  }
  const ts = String(timestamp !== undefined && timestamp !== null && String(timestamp).trim() !== ""
    ? timestamp
    : Math.floor(Date.now() / 1000)).trim();
  const nc = String(nonce || randomBytes(16).toString("hex")).trim();
  const bodyStr = typeof rawBody === "string" ? rawBody : Buffer.from(rawBody || "").toString("utf8");
  const digest = createHmac("sha256", cleanSecret)
    .update(`${ts}.${nc}.${bodyStr}`, "utf8")
    .digest("hex");
  const signature = `sha256=${digest}`;
  return {
    timestamp: ts,
    nonce: nc,
    signature,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "User-Agent": "local-mcp-ci-cms-webhook/1.0",
      "X-LocalMCP-CMS-Timestamp": ts,
      "X-LocalMCP-CMS-Nonce": nc,
      "X-LocalMCP-CMS-Signature": signature,
    },
  };
}

export function redactSensitiveText(text, secret = "") {
  let out = String(text || "");
  const cleanSecret = String(secret || "").trim();
  if (cleanSecret) {
    out = out.split(cleanSecret).join("[REDACTED]");
  }
  out = out.replace(/sha256=[0-9a-fA-F]{64}/g, "sha256=[REDACTED]");
  out = out.replace(/([?&](?:token|key|secret|sig|signature)=)[^&\s]+/gi, "$1[REDACTED]");
  if (out.length > MAX_RESPONSE_SNIPPET_CHARS) {
    return `${out.slice(0, MAX_RESPONSE_SNIPPET_CHARS)}...`;
  }
  return out;
}

function normalizeWebhookUrl(rawUrl) {
  const candidate = String(rawUrl || DEFAULT_CMS_WEBHOOK_URL).trim() || DEFAULT_CMS_WEBHOOK_URL;
  const parsed = new URL(candidate);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported CMS webhook URL protocol: ${parsed.protocol}`);
  }
  return {
    href: parsed.toString(),
    safeLabel: `${parsed.origin}${parsed.pathname}`,
  };
}

function normalizePublishedAt(explicitValue, manifest, now = new Date()) {
  const raw = String(explicitValue || manifest?.publishedAt || manifest?.releasedAt || "").trim();
  if (!raw) return now.toISOString();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return `${raw}T00:00:00.000Z`;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return now.toISOString();
  return parsed.toISOString();
}

function parseRetryAfterMs(headerValue) {
  const raw = String(headerValue || "").trim();
  if (!raw) return 0;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(MAX_RETRY_DELAY_MS, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    return Math.min(MAX_RETRY_DELAY_MS, Math.max(0, dateMs - Date.now()));
  }
  return 0;
}

function sortRecordKeys(record) {
  const sorted = {};
  for (const key of Object.keys(record).sort()) {
    sorted[key] = record[key];
  }
  return sorted;
}

function buildGitHubReleaseAssetUrl(repoUrl, relativePath) {
  const cleanRepo = String(repoUrl || DEFAULT_REPO_URL).trim().replace(/\/+$/, "");
  const encodedPath = String(relativePath || "")
    .replace(/^\/+/, "")
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `${cleanRepo}/${encodedPath}`;
}

function sanitizeAssetFileName(name) {
  const base = path.basename(String(name || "").replace(/\\/g, "/")).trim();
  if (!base || base.includes("/") || base.includes("\\")) {
    throw new Error(`Invalid asset filename: "${name}"`);
  }
  return base;
}

function normalizeSha256OrEmpty(value) {
  const hex = String(value || "").trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? hex : "";
}

function normalizeNonNegativeInt(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.trunc(num);
}

function normalizeLocaleStringMap(rawSummary, rawSummaryI18n, notesMap, fallbackNotes = []) {
  const map = {};
  if (rawSummaryI18n && typeof rawSummaryI18n === "object" && !Array.isArray(rawSummaryI18n)) {
    for (const [locale, val] of Object.entries(rawSummaryI18n)) {
      const clean = String(val || "").trim();
      if (clean) map[locale] = clean;
    }
  }
  if (rawSummary && typeof rawSummary === "object" && !Array.isArray(rawSummary)) {
    for (const [locale, val] of Object.entries(rawSummary)) {
      const clean = String(val || "").trim();
      if (clean) map[locale] = clean;
    }
  }
  const single = typeof rawSummary === "string" ? rawSummary.trim() : "";
  if (single) {
    if (!map.zh) map.zh = map.en || single;
    if (!map.en) map.en = map.zh || single;
  }
  for (const [locale, items] of Object.entries(notesMap || {})) {
    if (!map[locale] && Array.isArray(items) && items.length > 0) {
      const first = String(items[0] || "").trim();
      if (first) map[locale] = first;
    }
  }
  const fallback = single || String(fallbackNotes[0] || "").trim();
  if (fallback) {
    if (!map.zh) map.zh = map.en || fallback;
    if (!map.en) map.en = map.zh || fallback;
  } else {
    const anyVal = Object.values(map).find(Boolean) || "";
    if (anyVal) {
      if (!map.zh) map.zh = anyVal;
      if (!map.en) map.en = anyVal;
    }
  }
  return sortRecordKeys(map);
}

function normalizeLocaleArrayMap(rawPrimary, rawI18n, fallbackMap = null) {
  const map = {};
  if (rawI18n && typeof rawI18n === "object" && !Array.isArray(rawI18n)) {
    for (const [locale, items] of Object.entries(rawI18n)) {
      if (Array.isArray(items)) {
        map[locale] = items.map((item) => String(item));
      }
    }
  }
  if (rawPrimary && typeof rawPrimary === "object" && !Array.isArray(rawPrimary)) {
    for (const [locale, items] of Object.entries(rawPrimary)) {
      if (Array.isArray(items)) {
        map[locale] = items.map((item) => String(item));
      }
    }
  }
  const baseArr = Array.isArray(rawPrimary) ? rawPrimary.map((item) => String(item)) : [];
  if (Object.keys(map).length === 0) {
    if (baseArr.length > 0) {
      map.zh = [...baseArr];
      map.en = [...baseArr];
    } else if (fallbackMap && typeof fallbackMap === "object") {
      for (const [locale, items] of Object.entries(fallbackMap)) {
        if (Array.isArray(items)) {
          map[locale] = [...items];
        }
      }
    }
  } else if (baseArr.length > 0) {
    if (!map.zh) map.zh = [...baseArr];
    if (!map.en) map.en = [...baseArr];
  }
  if (map.zh && !map.en) map.en = [...map.zh];
  if (map.en && !map.zh) map.zh = [...map.en];
  return sortRecordKeys(map);
}

function readJsonIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

export async function buildCmsReleasePayload({
  channel,
  variant = "",
  tag,
  assetsDir = "",
  versionJsonPath = "",
  fallbackVersionJsonPath = "",
  sumsPath = "",
  notesFilePath = "",
  commitSha = "",
  shortSha = "",
  publishedAt = "",
  repoUrl = DEFAULT_REPO_URL,
  now = new Date(),
  env = process.env,
} = {}) {
  const cleanChannel = String(channel || "").trim().toLowerCase();
  if (cleanChannel !== "stable" && cleanChannel !== "preview") {
    throw new Error(`Invalid channel "${channel}"; expected stable or preview`);
  }

  const cleanTag = String(tag || "").trim();
  let cleanVariant = String(variant || "").trim().toLowerCase();

  if (cleanChannel === "stable") {
    if (!STABLE_TAG_RE.test(cleanTag)) {
      throw new Error(`Invalid stable tag "${cleanTag}"; expected vX.Y.Z`);
    }
    if (cleanVariant && cleanVariant !== "stable") {
      throw new Error(`Invalid variant "${cleanVariant}" for stable channel`);
    }
    cleanVariant = "stable";
  } else {
    if (!cleanVariant) {
      cleanVariant = cleanTag === "preview" ? "rolling" : "archive";
    }
    if (cleanVariant !== "rolling" && cleanVariant !== "archive") {
      throw new Error(`Invalid preview variant "${cleanVariant}"; expected rolling or archive`);
    }
    if (cleanVariant === "rolling" && cleanTag !== "preview") {
      throw new Error(`Rolling preview payload must use tag "preview" (got "${cleanTag}")`);
    }
    if (cleanVariant === "archive" && !PREVIEW_ARCHIVE_TAG_RE.test(cleanTag)) {
      throw new Error(`Invalid preview archive tag "${cleanTag}"; expected vX.Y.Z-<prerelease>`);
    }
  }

  const manifest = readJsonIfExists(versionJsonPath) || readJsonIfExists(fallbackVersionJsonPath) || {};
  const version = cleanChannel === "stable"
    ? cleanTag.replace(/^v/i, "")
    : String(manifest?.version || cleanTag.replace(/^v/i, "")).trim();
  if (!version) {
    throw new Error(`Unable to determine release version for channel=${cleanChannel} tag=${cleanTag}`);
  }

  const cleanRepoUrl = String(repoUrl || `${env?.GITHUB_SERVER_URL || "https://github.com"}/${env?.GITHUB_REPOSITORY || "ssesweb/local-mcp"}`)
    .trim()
    .replace(/\/+$/, "");

  const resolvedAssetsDir = assetsDir ? path.resolve(assetsDir) : "";
  const defaultSumsName = cleanVariant === "rolling" ? "SHA256SUMS-preview.txt" : "SHA256SUMS.txt";
  const resolvedSumsPath = sumsPath
    ? path.resolve(sumsPath)
    : (resolvedAssetsDir ? path.join(resolvedAssetsDir, defaultSumsName) : "");

  const checksumMap = {};
  if (manifest?.downloads?.sha256 && typeof manifest.downloads.sha256 === "object") {
    for (const [k, v] of Object.entries(manifest.downloads.sha256)) {
      const hex = normalizeSha256OrEmpty(v);
      if (hex) {
        checksumMap[sanitizeAssetFileName(k)] = hex;
      }
    }
  }
  if (resolvedSumsPath && fs.existsSync(resolvedSumsPath)) {
    const fileChecksums = parseSha256SumsMap(await fsp.readFile(resolvedSumsPath, "utf8"));
    Object.assign(checksumMap, fileChecksums);
  }
  const sortedChecksumMap = sortRecordKeys(checksumMap);
  const checksums = Object.keys(sortedChecksumMap).map((filename) => `${sortedChecksumMap[filename]}  ${filename}`);

  const assetByMirrorPath = new Map();
  const claimedLatestAliases = new Set();

  if (resolvedAssetsDir && fs.existsSync(resolvedAssetsDir)) {
    const dirEntries = (await fsp.readdir(resolvedAssetsDir, { withFileTypes: true }))
      .filter((d) => d.isFile())
      .map((d) => d.name)
      .sort();

    const unversionedStableAliases = [];
    for (const rawName of dirEntries) {
      const name = sanitizeAssetFileName(rawName);
      if (cleanChannel === "stable" && shouldSkipLegacyStableAsset(name)) continue;
      if (cleanChannel === "stable" && isUnversionedLatestAliasBinary(name)) {
        unversionedStableAliases.push(name);
        continue;
      }
      const fullPath = path.join(resolvedAssetsDir, rawName);
      const stat = await fsp.stat(fullPath);
      const mirrorPath = `releases/download/${cleanTag}/${name}`;
      const latestAlias = cleanChannel === "stable" ? mapStableAssetToLatestAlias(name, version) : "";
      const latestAliasPath = latestAlias ? `releases/latest/download/${latestAlias}` : null;
      if (latestAliasPath) claimedLatestAliases.add(latestAliasPath);
      const { platform, kind } = classifyAsset(name);
      assetByMirrorPath.set(mirrorPath, {
        name,
        url: buildGitHubReleaseAssetUrl(cleanRepoUrl, mirrorPath),
        mirror_path: mirrorPath,
        latest_alias_path: latestAliasPath,
        platform,
        kind,
        size_bytes: normalizeNonNegativeInt(stat.size),
        sha256: normalizeSha256OrEmpty(sortedChecksumMap[name]),
        content_type: guessContentType(name),
      });
    }

    for (const name of unversionedStableAliases) {
      const latestAliasPath = `releases/latest/download/${name}`;
      if (claimedLatestAliases.has(latestAliasPath)) continue;
      const fullPath = path.join(resolvedAssetsDir, name);
      const stat = await fsp.stat(fullPath);
      const { platform, kind } = classifyAsset(name);
      assetByMirrorPath.set(latestAliasPath, {
        name,
        url: buildGitHubReleaseAssetUrl(cleanRepoUrl, latestAliasPath),
        mirror_path: latestAliasPath,
        latest_alias_path: latestAliasPath,
        platform,
        kind,
        size_bytes: normalizeNonNegativeInt(stat.size),
        sha256: normalizeSha256OrEmpty(sortedChecksumMap[name]),
        content_type: guessContentType(name),
      });
      claimedLatestAliases.add(latestAliasPath);
    }
  }

  if (manifest?.downloads && typeof manifest.downloads === "object") {
    for (const [dlKey, rawUrl] of Object.entries(manifest.downloads)) {
      if (dlKey === "sha256" || typeof rawUrl !== "string") continue;
      const relPath = extractRelativeReleasePath(rawUrl);
      if (!relPath) continue;
      const base = sanitizeAssetFileName(path.basename(relPath));
      if (cleanChannel === "stable" && shouldSkipLegacyStableAsset(base)) continue;
      const latestAlias = cleanChannel === "stable" ? mapStableAssetToLatestAlias(base, version) : "";
      const latestAliasPath = latestAlias ? `releases/latest/download/${latestAlias}` : null;
      if (assetByMirrorPath.has(relPath)) continue;
      if (cleanChannel === "stable" && isUnversionedLatestAliasBinary(base) && latestAliasPath && claimedLatestAliases.has(latestAliasPath)) {
        continue;
      }
      const { platform, kind } = classifyAsset(base);
      assetByMirrorPath.set(relPath, {
        name: base,
        url: buildGitHubReleaseAssetUrl(cleanRepoUrl, relPath),
        mirror_path: relPath,
        latest_alias_path: latestAliasPath,
        platform,
        kind,
        size_bytes: 0,
        sha256: normalizeSha256OrEmpty(sortedChecksumMap[base]),
        content_type: guessContentType(base),
      });
      if (latestAliasPath) claimedLatestAliases.add(latestAliasPath);
    }
  }

  const assets = Array.from(assetByMirrorPath.values()).sort((a, b) => a.mirror_path.localeCompare(b.mirror_path));
  const checksumAsset = assets.find((a) => a.kind === "checksums");
  const checksumsPath = checksumAsset
    ? checksumAsset.mirror_path
    : (extractRelativeReleasePath(manifest?.downloads?.checksums) || `releases/download/${cleanTag}/${defaultSumsName}`);

  const fallbackReleaseUrl = `${cleanRepoUrl}/releases/tag/${cleanTag}`;
  const rawReleasePage = String(manifest?.releasePage || "").trim();
  const releaseUrl = cleanChannel === "stable"
    ? (rawReleasePage && !rawReleasePage.endsWith("/releases/latest") ? rawReleasePage : fallbackReleaseUrl)
    : (rawReleasePage || fallbackReleaseUrl);

  const resolvedCommitSha = String(commitSha || manifest?.commitSha || env?.GITHUB_SHA || "").trim();
  const resolvedShortSha = String(shortSha || manifest?.shortSha || (resolvedCommitSha ? resolvedCommitSha.slice(0, 7) : "")).trim();

  const rawNotesArr = Array.isArray(manifest?.notes) ? manifest.notes.map((n) => String(n)) : [];
  const notes = normalizeLocaleArrayMap(manifest?.notes, manifest?.notesI18n);
  const highlights = normalizeLocaleArrayMap(manifest?.highlights, manifest?.highlightsI18n, notes);
  const summary = normalizeLocaleStringMap(manifest?.summary, manifest?.summaryI18n, notes, rawNotesArr);
  const notesMarkdown = notesFilePath && fs.existsSync(notesFilePath)
    ? (await fsp.readFile(notesFilePath, "utf8")).trim()
    : "";

  const publishedIso = normalizePublishedAt(publishedAt, manifest, now);
  const dateStr = publishedIso.slice(0, 10);
  const titleStr = `LocalMCP ${cleanTag}`;
  const stage = cleanChannel === "preview" ? (String(manifest?.stage || "").trim() || null) : null;
  const archiveTag = cleanChannel === "preview"
    ? (String(manifest?.archiveTag || (cleanVariant === "archive" ? cleanTag : "")).trim() || null)
    : null;
  const sourceVersion = String(manifest?.sourceVersion || version).trim();
  const targets = Array.isArray(manifest?.targets) ? manifest.targets.map((t) => String(t)) : [];
  const platformVersions = manifest?.platformVersions && typeof manifest.platformVersions === "object"
    ? sortRecordKeys({ ...manifest.platformVersions })
    : {};

  const isRollingPreview = cleanChannel === "preview" && cleanVariant === "rolling";
  const isLatestStable = cleanChannel === "stable";
  const isLatestPreview = cleanChannel === "preview" && cleanVariant === "rolling";
  const archived = !(cleanChannel === "preview" && cleanVariant === "rolling");

  return {
    schema_version: 1,
    channel: cleanChannel,
    tag: cleanTag,
    version,
    title: titleStr,
    date: dateStr,
    is_rolling_preview: isRollingPreview,
    is_latest_stable: isLatestStable,
    is_latest_preview: isLatestPreview,
    archived,
    published_at: publishedIso,
    commit_sha: resolvedCommitSha,
    short_sha: resolvedShortSha,
    release_url: releaseUrl,
    summary,
    highlights,
    notes,
    checksums,
    assets,
    build_meta: {
      variant: cleanVariant,
      stage,
      archive_tag: archiveTag,
      source_version: sourceVersion,
      targets,
      platform_versions: platformVersions,
      checksums_path: checksumsPath,
      notes_markdown: notesMarkdown,
    },
  };
}

export function buildDryRunSummary(payload, targetUrl = DEFAULT_CMS_WEBHOOK_URL) {
  const { safeLabel } = normalizeWebhookUrl(targetUrl);
  const variant = payload.build_meta?.variant || "";
  const noteCountEn = Array.isArray(payload.notes?.en) ? payload.notes.en.length : 0;
  const highlightCountEn = Array.isArray(payload.highlights?.en) ? payload.highlights.en.length : 0;
  return {
    dryRun: true,
    targetUrl: safeLabel,
    channel: payload.channel,
    variant,
    tag: payload.tag,
    version: payload.version,
    title: payload.title,
    date: payload.date,
    is_rolling_preview: payload.is_rolling_preview,
    is_latest_stable: payload.is_latest_stable,
    is_latest_preview: payload.is_latest_preview,
    archived: payload.archived,
    published_at: payload.published_at,
    short_sha: payload.short_sha,
    release_url: payload.release_url,
    summaryLocales: Object.keys(payload.summary || {}),
    highlightCountEn,
    noteCountEn,
    notesMarkdownBytes: Buffer.byteLength(payload.build_meta?.notes_markdown || "", "utf8"),
    checksumCount: Array.isArray(payload.checksums) ? payload.checksums.length : 0,
    checksums_path: payload.build_meta?.checksums_path || "",
    assetCount: payload.assets.length,
    assets: payload.assets.map((a) => ({
      name: a.name,
      url: a.url,
      mirror_path: a.mirror_path,
      latest_alias_path: a.latest_alias_path,
      platform: a.platform,
      kind: a.kind,
      size_bytes: a.size_bytes,
      sha256: a.sha256,
    })),
  };
}

export async function pushCmsRelease({
  payload,
  url = "",
  secret = "",
  dryRun = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
  baseDelayMs = DEFAULT_BASE_DELAY_MS,
  env = process.env,
  fetchImpl = globalThis.fetch,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  nowMs = () => Date.now(),
  nonceFn = () => randomBytes(16).toString("hex"),
  log = (msg) => console.log(msg),
} = {}) {
  if (!payload || typeof payload !== "object") {
    throw new Error("pushCmsRelease requires a payload object");
  }
  const resolvedUrl = normalizeWebhookUrl(url || env?.CMS_WEBHOOK_URL || DEFAULT_CMS_WEBHOOK_URL);

  const variant = payload.build_meta?.variant || payload.channel;
  if (dryRun) {
    const summary = buildDryRunSummary(payload, resolvedUrl.href);
    log(`[cms-webhook] DRY-RUN ${payload.channel}/${variant} tag=${payload.tag} assets=${payload.assets.length} target=${resolvedUrl.safeLabel}`);
    return { ok: true, skipped: false, dryRun: true, summary };
  }

  const { secret: resolvedSecret, secretEnvName } = resolveCmsWebhookSecret({
    channel: payload.channel,
    explicitSecret: secret,
    env,
  });
  if (!resolvedSecret) {
    log(`[cms-webhook] SKIP: ${secretEnvName} not configured for channel=${payload.channel} tag=${payload.tag}; skipping POST ${resolvedUrl.safeLabel}.`);
    return {
      ok: true,
      skipped: true,
      reason: "missing_secret",
      channel: payload.channel,
      tag: payload.tag,
      secretEnvName,
    };
  }

  if (typeof fetchImpl !== "function") {
    throw new Error("No fetch implementation available");
  }

  const rawBody = JSON.stringify(payload);
  const safeTimeoutMs = Math.max(50, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);
  const safeMaxRetries = Math.max(0, Math.min(5, Number.isFinite(Number(maxRetries)) ? Number(maxRetries) : DEFAULT_MAX_RETRIES));
  const safeBaseDelayMs = Math.max(0, Number.isFinite(Number(baseDelayMs)) ? Number(baseDelayMs) : DEFAULT_BASE_DELAY_MS);
  const maxAttempts = 1 + safeMaxRetries;

  let lastError = null;
  let lastStatus = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const signed = signCmsWebhookRequest({
      secret: resolvedSecret,
      rawBody,
      timestamp: Math.floor(nowMs() / 1000),
      nonce: nonceFn(),
    });

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`CMS webhook timeout after ${safeTimeoutMs}ms`));
    }, safeTimeoutMs);

    try {
      const res = await fetchImpl(resolvedUrl.href, {
        method: "POST",
        headers: signed.headers,
        body: rawBody,
        signal: controller.signal,
      });
      lastStatus = Number(res?.status || 0);
      const bodyText = typeof res?.text === "function" ? await res.text() : "";
      if (res.ok) {
        log(`[cms-webhook] OK: channel=${payload.channel} variant=${variant} tag=${payload.tag} status=${lastStatus} attempts=${attempt} target=${resolvedUrl.safeLabel}`);
        return {
          ok: true,
          skipped: false,
          status: lastStatus,
          attempts: attempt,
          channel: payload.channel,
          variant,
          tag: payload.tag,
        };
      }

      const snippet = redactSensitiveText(bodyText, resolvedSecret);
      const retryable = lastStatus === 429 || (lastStatus >= 500 && lastStatus <= 599);
      lastError = new Error(`CMS webhook HTTP ${lastStatus}${snippet ? `: ${snippet}` : ""}`);

      if (!retryable || attempt === maxAttempts) {
        log(`[cms-webhook] ERROR: channel=${payload.channel} tag=${payload.tag} status=${lastStatus} attempt=${attempt}/${maxAttempts} retryable=${retryable} target=${resolvedUrl.safeLabel}`);
        return {
          ok: false,
          skipped: false,
          status: lastStatus,
          attempts: attempt,
          retryable,
          error: lastError.message,
        };
      }

      const retryAfterMs = typeof res?.headers?.get === "function"
        ? parseRetryAfterMs(res.headers.get("retry-after"))
        : 0;
      const delayMs = retryAfterMs || Math.min(MAX_RETRY_DELAY_MS, safeBaseDelayMs * (2 ** (attempt - 1)));
      log(`[cms-webhook] RETRY: channel=${payload.channel} tag=${payload.tag} status=${lastStatus} attempt=${attempt}/${maxAttempts} delayMs=${delayMs}`);
      if (delayMs > 0) {
        await sleepImpl(delayMs);
      }
    } catch (err) {
      const safeErrMsg = redactSensitiveText(err?.message || String(err), resolvedSecret);
      lastError = new Error(`CMS webhook request failed: ${safeErrMsg}`);
      if (attempt === maxAttempts) {
        log(`[cms-webhook] ERROR: channel=${payload.channel} tag=${payload.tag} attempt=${attempt}/${maxAttempts} error="${safeErrMsg}" target=${resolvedUrl.safeLabel}`);
        return {
          ok: false,
          skipped: false,
          status: 0,
          attempts: attempt,
          retryable: true,
          error: lastError.message,
        };
      }
      const delayMs = Math.min(MAX_RETRY_DELAY_MS, safeBaseDelayMs * (2 ** (attempt - 1)));
      log(`[cms-webhook] RETRY: channel=${payload.channel} tag=${payload.tag} attempt=${attempt}/${maxAttempts} error="${safeErrMsg}" delayMs=${delayMs}`);
      if (delayMs > 0) {
        await sleepImpl(delayMs);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ok: false,
    skipped: false,
    status: lastStatus,
    attempts: maxAttempts,
    retryable: true,
    error: lastError?.message || "CMS webhook failed",
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dryRun = isBoolFlag(args["dry-run"]);
  const channel = String(args.channel || "").trim().toLowerCase();
  if (!channel) {
    throw new Error("Missing required --channel <stable|preview>");
  }
  const tag = String(args.tag || "").trim();
  if (!tag) {
    throw new Error("Missing required --tag <tag>");
  }

  const versionJsonPath = args["version-json"] ? path.resolve(args["version-json"]) : "";
  const fallbackVersionJsonPath = args["fallback-version-json"]
    ? path.resolve(args["fallback-version-json"])
    : (channel === "stable" ? path.join(REPO_ROOT, "version.json") : "");

  const payload = await buildCmsReleasePayload({
    channel,
    variant: args.variant || "",
    tag,
    assetsDir: args["assets-dir"] || "",
    versionJsonPath,
    fallbackVersionJsonPath,
    sumsPath: args.sums || "",
    notesFilePath: args["notes-file"] ? path.resolve(args["notes-file"]) : "",
    commitSha: args["commit-sha"] || "",
    shortSha: args["short-sha"] || "",
    publishedAt: args["published-at"] || "",
    repoUrl: args["repo-url"] || DEFAULT_REPO_URL,
  });

  const result = await pushCmsRelease({
    payload,
    url: args.url || process.env.CMS_WEBHOOK_URL || DEFAULT_CMS_WEBHOOK_URL,
    secret: args.secret || "",
    dryRun,
    timeoutMs: args["timeout-ms"] ? Number(args["timeout-ms"]) : DEFAULT_TIMEOUT_MS,
    maxRetries: args["max-retries"] !== undefined ? Number(args["max-retries"]) : DEFAULT_MAX_RETRIES,
    baseDelayMs: args["base-delay-ms"] !== undefined ? Number(args["base-delay-ms"]) : DEFAULT_BASE_DELAY_MS,
  });

  if (dryRun) {
    console.log(JSON.stringify(result.summary, null, 2));
    return;
  }

  if (!result.ok) {
    process.exit(1);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((err) => {
    const safeMsg = redactSensitiveText(err?.message || String(err));
    console.error(`[cms-webhook] FATAL: ${safeMsg}`);
    process.exit(1);
  });
}
