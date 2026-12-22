"use strict";

const DEFAULT_RELEASE_MIRROR_ORIGIN = "https://dl.localmcp.net";
const GITHUB_RELEASE_REPO = "ssesweb/local-mcp";
const GITHUB_RELEASE_PATH_PREFIX = `/${GITHUB_RELEASE_REPO}/releases/`;
const GITHUB_RAW_MAIN_PREFIX = `/${GITHUB_RELEASE_REPO}/main/`;
const DISABLED_MIRROR_TOKENS = new Set(["none", "off", "false", "0", "disabled", "disable"]);

const MIRROR_ROOT_FILES = new Set([
  "/version.json",
  "/scripts/install.ps1",
  "/scripts/install.sh",
  "/scripts/cli.ps1",
  "/scripts/cli.sh",
]);

function hasUnsafeUrlPath(raw) {
  const text = String(raw || "");
  if (!text || text.length > 2048) return true;
  if (text.includes("\\")) return true;
  if (/(?:^|[/?#])\.\.(?:[/?#]|$)/.test(text)) return true;
  if (/%2e%2e|%2e\.|\.%2e|%5c/i.test(text)) return true;
  return false;
}

function normalizeMirrorOrigin(raw, { allowLoopback = false } = {}) {
  if (raw === null || raw === undefined) return DEFAULT_RELEASE_MIRROR_ORIGIN;
  const trimmed = String(raw).trim();
  if (!trimmed) return DEFAULT_RELEASE_MIRROR_ORIGIN;
  if (DISABLED_MIRROR_TOKENS.has(trimmed.toLowerCase())) return "";
  if (hasUnsafeUrlPath(trimmed)) return "";
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "";
  }
  if (parsed.username || parsed.password) return "";
  if (parsed.search || parsed.hash) return "";
  const cleanPath = (parsed.pathname || "/").replace(/\/+$/, "");
  if (cleanPath !== "") return "";

  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol === "https:") {
    if (parsed.port && parsed.port !== "443") return "";
    return `https://${host}`;
  }
  if (allowLoopback && parsed.protocol === "http:" && (host === "127.0.0.1" || host === "localhost")) {
    return parsed.origin;
  }
  return "";
}

function resolveReleaseMirrorOrigin({ mirrorOrigin, env = process.env, allowLoopback = false } = {}) {
  if (mirrorOrigin !== undefined) {
    return normalizeMirrorOrigin(mirrorOrigin, { allowLoopback });
  }
  const envRaw = env && typeof env === "object" ? env.LOCAL_MCP_RELEASE_MIRROR_ORIGIN : undefined;
  if (envRaw !== undefined && String(envRaw).trim() !== "") {
    return normalizeMirrorOrigin(envRaw, { allowLoopback });
  }
  return DEFAULT_RELEASE_MIRROR_ORIGIN;
}

function isTrustedReleaseMirrorUrl(
  rawUrl,
  { mirrorOrigin, env = process.env, allowLoopback = false, allowRootFiles = false } = {}
) {
  const input = String(rawUrl || "").trim();
  if (!input || hasUnsafeUrlPath(input)) return false;
  const origin = resolveReleaseMirrorOrigin({ mirrorOrigin, env, allowLoopback });
  if (!origin) return false;

  let parsed;
  let originParsed;
  try {
    parsed = new URL(input);
    originParsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.origin.toLowerCase() !== originParsed.origin.toLowerCase()) return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.protocol === "https:" && parsed.port && parsed.port !== "443") return false;

  const pathname = parsed.pathname || "";
  if (hasUnsafeUrlPath(pathname)) return false;
  if (pathname.startsWith("/releases/") && pathname.length > "/releases/".length) {
    return true;
  }
  if (allowRootFiles && MIRROR_ROOT_FILES.has(pathname)) {
    return true;
  }
  return false;
}

function toMirrorReleaseUrl(rawUrl, options = {}) {
  const input = String(rawUrl || "").trim();
  if (!input || hasUnsafeUrlPath(input)) return "";
  const origin = resolveReleaseMirrorOrigin(options);
  if (!origin) return "";

  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return "";
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return "";
  if (parsed.port && parsed.port !== "443") return "";

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname || "";
  if (hasUnsafeUrlPath(pathname)) return "";

  if (host === "github.com" && pathname.startsWith(GITHUB_RELEASE_PATH_PREFIX)) {
    const rest = pathname.slice(GITHUB_RELEASE_PATH_PREFIX.length);
    if (!rest) return "";
    return `${origin}/releases/${rest}`;
  }
  if (host === "raw.githubusercontent.com" && pathname.startsWith(GITHUB_RAW_MAIN_PREFIX)) {
    const rel = `/${pathname.slice(GITHUB_RAW_MAIN_PREFIX.length)}`;
    if (MIRROR_ROOT_FILES.has(rel)) {
      return `${origin}${rel}`;
    }
  }
  return "";
}

function toGitHubReleaseUrl(rawUrl, options = {}) {
  const input = String(rawUrl || "").trim();
  if (!input || hasUnsafeUrlPath(input)) return "";
  if (!isTrustedReleaseMirrorUrl(input, { ...options, allowRootFiles: true })) return "";

  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return "";
  }
  const pathname = parsed.pathname || "";
  if (pathname.startsWith("/releases/")) {
    return `https://github.com/${GITHUB_RELEASE_REPO}${pathname}`;
  }
  if (MIRROR_ROOT_FILES.has(pathname)) {
    return `https://raw.githubusercontent.com/${GITHUB_RELEASE_REPO}/main${pathname}`;
  }
  return "";
}

function buildReleaseDownloadCandidates(
  primaryUrl,
  { mirrorOrigin, env = process.env, preferMirror = true, allowLoopback = false } = {}
) {
  const clean = String(primaryUrl || "").trim();
  if (!clean) return [];

  const opts = { mirrorOrigin, env, allowLoopback };
  const mirrorUrl = toMirrorReleaseUrl(clean, opts);
  if (mirrorUrl && mirrorUrl !== clean) {
    return preferMirror ? [mirrorUrl, clean] : [clean, mirrorUrl];
  }

  const ghFallback = toGitHubReleaseUrl(clean, opts);
  if (ghFallback && ghFallback !== clean) {
    return [clean, ghFallback];
  }

  return [clean];
}

/**
 * Concurrently race multiple release download candidate URLs with lightweight HEAD probes
 * and return them ordered fastest-first (healthy 2xx sources first by RTT, failed/slow last).
 * Never blocks on a hanging mirror: once the first healthy candidate responds, remaining
 * probes get at most `graceMs` before being aborted.
 */
async function rankReleaseDownloadCandidates(
  candidates,
  {
    fetchImpl = globalThis.fetch,
    signal = null,
    timeoutMs = 2500,
    graceMs = 300,
    userAgent = "LocalMCP/1.0",
  } = {}
) {
  const unique = Array.from(
    new Set((Array.isArray(candidates) ? candidates : []).map((u) => String(u || "").trim()).filter(Boolean))
  );
  if (unique.length <= 1 || typeof fetchImpl !== "function") {
    return { urls: unique, probes: [] };
  }

  const probeTimeout = Math.max(200, Number(timeoutMs) || 2500);
  const settleGrace = Math.max(0, Number(graceMs) >= 0 ? Number(graceMs) : 300);
  const raceCtrl = new AbortController();
  const onParentAbort = () => {
    try {
      raceCtrl.abort(signal?.reason || new Error("Probe aborted"));
    } catch {}
  };
  if (signal) {
    if (signal.aborted) {
      return { urls: unique, probes: [] };
    }
    signal.addEventListener("abort", onParentAbort, { once: true });
  }

  let hardTimer = null;
  let graceTimer = null;
  hardTimer = setTimeout(() => {
    try {
      raceCtrl.abort(new Error("Race probe timeout"));
    } catch {}
  }, probeTimeout);
  hardTimer.unref?.();

  let winnerCount = 0;
  const probes = await Promise.all(
    unique.map(async (url, index) => {
      const startedAt = Date.now();
      try {
        const res = await fetchImpl(url, {
          method: "HEAD",
          redirect: "follow",
          signal: raceCtrl.signal,
          headers: { "User-Agent": userAgent },
        });
        const latencyMs = Date.now() - startedAt;
        const ok = Boolean(res?.ok);
        const contentLength = Number(res?.headers?.get?.("content-length") || 0);
        try {
          await res?.body?.cancel?.();
        } catch {}
        if (ok) {
          winnerCount += 1;
          if (winnerCount === 1 && !graceTimer) {
            graceTimer = setTimeout(() => {
              try {
                raceCtrl.abort(new Error("Race grace elapsed"));
              } catch {}
            }, settleGrace);
            graceTimer.unref?.();
          }
        }
        return {
          url,
          index,
          ok,
          status: Number(res?.status || 0),
          latencyMs,
          contentLength: Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0,
        };
      } catch (err) {
        return {
          url,
          index,
          ok: false,
          status: 0,
          latencyMs: Date.now() - startedAt,
          contentLength: 0,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    })
  );

  if (hardTimer) clearTimeout(hardTimer);
  if (graceTimer) clearTimeout(graceTimer);
  if (signal) {
    signal.removeEventListener("abort", onParentAbort);
  }

  const healthy = probes
    .filter((p) => p.ok)
    .sort((a, b) => (a.latencyMs !== b.latencyMs ? a.latencyMs - b.latencyMs : a.index - b.index));
  if (healthy.length === 0) {
    return { urls: unique, probes };
  }

  const unhealthy = probes.filter((p) => !p.ok).sort((a, b) => a.index - b.index);
  return {
    urls: [...healthy.map((p) => p.url), ...unhealthy.map((p) => p.url)],
    probes,
  };
}

module.exports = {
  DEFAULT_RELEASE_MIRROR_ORIGIN,
  GITHUB_RELEASE_REPO,
  MIRROR_ROOT_FILES,
  normalizeMirrorOrigin,
  resolveReleaseMirrorOrigin,
  isTrustedReleaseMirrorUrl,
  toMirrorReleaseUrl,
  toGitHubReleaseUrl,
  buildReleaseDownloadCandidates,
  rankReleaseDownloadCandidates,
};
