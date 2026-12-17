"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { Readable } = require("node:stream");
const { pathToFileURL } = require("node:url");

const LOCAL_APP_SCHEME = "localmcp-app";
const LOCAL_APP_HOST = "app";
const LOCAL_APP_ORIGIN = `${LOCAL_APP_SCHEME}://${LOCAL_APP_HOST}`;

const LOCAL_APP_PRIVILEGES = Object.freeze({
  standard: true,
  secure: true,
  supportFetchAPI: true,
  corsEnabled: true,
  stream: true,
  codeCache: true,
});

const MIME_BY_EXT = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
});

const FAVICON_ROUTE_PATHS = new Set([
  "/favicon.ico",
  "/favicon.png",
  "/apple-touch-icon.png",
  "/apple-touch-icon-precomposed.png",
  "/favicon.svg",
]);

const STATIC_ASSET_EXT_RE = /\.(?:js|mjs|cjs|css|map|svg|png|jpg|jpeg|webp|gif|ico|json|webmanifest|woff2|woff|ttf|otf|wasm)$/i;
const HASHED_ASSET_RE = /(?:^|\/)[A-Za-z0-9._-]+-[A-Za-z0-9_-]{6,}\.(?:js|css|woff2|woff|webp|png|jpg|svg)$/i;

const HOP_BY_HOP_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
]);

const PROXY_SPOOF_HEADERS = new Set([
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "cf-connecting-ip",
  "x-real-ip",
  "forwarded",
]);

const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
]);

const BASE_SECURITY_HEADERS = Object.freeze({
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
});

function registerLocalAppScheme(protocolApi) {
  if (!protocolApi || typeof protocolApi.registerSchemesAsPrivileged !== "function") {
    return false;
  }
  protocolApi.registerSchemesAsPrivileged([
    {
      scheme: LOCAL_APP_SCHEME,
      privileges: { ...LOCAL_APP_PRIVILEGES },
    },
  ]);
  return true;
}

function getMimeType(filePath) {
  const ext = path.extname(String(filePath || "")).toLowerCase();
  return MIME_BY_EXT[ext] || "application/octet-stream";
}

function normalizePathForCompare(p) {
  const resolved = path.resolve(String(p || ""));
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isPathInsideDir(parentDir, childPath) {
  const parentNorm = normalizePathForCompare(parentDir);
  const childNorm = normalizePathForCompare(childPath);
  if (!parentNorm || !childNorm || childNorm === parentNorm) return false;
  const prefix = parentNorm.endsWith(path.sep) ? parentNorm : `${parentNorm}${path.sep}`;
  return childNorm.startsWith(prefix);
}

function extractRawUrlPathname(rawUrl) {
  const str = String(rawUrl || "");
  const schemePrefix = `${LOCAL_APP_SCHEME}://`;
  if (!str.toLowerCase().startsWith(schemePrefix)) return "";
  const afterScheme = str.slice(schemePrefix.length);
  const slashIdx = afterScheme.indexOf("/");
  if (slashIdx < 0) return "/";
  let rest = afterScheme.slice(slashIdx);
  const qIdx = rest.indexOf("?");
  if (qIdx >= 0) rest = rest.slice(0, qIdx);
  const hIdx = rest.indexOf("#");
  if (hIdx >= 0) rest = rest.slice(0, hIdx);
  return rest || "/";
}

function hasUnsafePathToken(rawPath) {
  const str = String(rawPath || "");
  if (!str) return false;
  if (str.includes("\0") || /%00/i.test(str)) return true;
  if (str.includes("\\") || /%5c/i.test(str)) return true;
  if (/%2f/i.test(str)) return true;
  const rawSegments = str.split("/");
  for (const seg of rawSegments) {
    if (!seg) continue;
    if (seg === "." || seg === "..") return true;
    const lower = seg.toLowerCase();
    if (lower === "%2e" || lower === "%2e%2e" || lower === ".%2e" || lower === "%2e.") {
      return true;
    }
    try {
      const dec = decodeURIComponent(seg);
      if (dec.includes("\0") || dec.includes("\\") || dec.includes("/") || dec === "." || dec === "..") {
        return true;
      }
      if (/^[a-zA-Z]:/.test(dec)) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

function resolveSafeStaticPath(rootDir, rawRelPath) {
  if (!rootDir) return null;
  const rootResolved = path.resolve(String(rootDir));
  let rootReal;
  try {
    const rootStat = fs.statSync(rootResolved);
    if (!rootStat.isDirectory()) return null;
    rootReal = fs.realpathSync(rootResolved);
  } catch {
    return null;
  }

  const raw = String(rawRelPath || "").replace(/^\/+/, "");
  if (!raw || hasUnsafePathToken(raw)) return null;

  let decoded;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (!decoded || decoded.includes("\0") || decoded.includes("\\") || /^[a-zA-Z]:/.test(decoded)) {
    return null;
  }

  const segments = decoded.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  for (const seg of segments) {
    if (seg === "." || seg === ".." || seg.includes("\0") || seg.includes("\\") || /^[a-zA-Z]:/.test(seg)) {
      return null;
    }
  }

  const candidate = path.resolve(rootResolved, ...segments);
  if (!isPathInsideDir(rootResolved, candidate)) {
    return null;
  }

  try {
    const st = fs.statSync(candidate);
    if (!st.isFile()) return null;
    const realCandidate = fs.realpathSync(candidate);
    if (!isPathInsideDir(rootReal, realCandidate)) {
      return null;
    }
    return realCandidate;
  } catch {
    return null;
  }
}

function createJsonResponse(status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  return new Response(body, {
    status,
    headers: {
      ...BASE_SECURITY_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function createTextResponse(status, text, extraHeaders = {}) {
  return new Response(String(text ?? ""), {
    status,
    headers: {
      ...BASE_SECURITY_HEADERS,
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function createStaticFileResponse(filePath, { method = "GET", cacheControl = "no-cache", extraHeaders = {} } = {}) {
  let st;
  try {
    st = fs.statSync(filePath);
    if (!st.isFile()) {
      return createJsonResponse(404, { ok: false, error: "File not found" });
    }
  } catch {
    return createJsonResponse(404, { ok: false, error: "File not found" });
  }

  const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const headers = {
    ...BASE_SECURITY_HEADERS,
    "Content-Type": getMimeType(filePath),
    "Content-Length": String(st.size),
    "Cache-Control": cacheControl,
    ETag: etag,
    "Last-Modified": new Date(st.mtimeMs).toUTCString(),
    ...extraHeaders,
  };

  if (String(method || "GET").toUpperCase() === "HEAD") {
    return new Response(null, { status: 200, headers });
  }

  const nodeStream = fs.createReadStream(filePath);
  const webStream = Readable.toWeb(nodeStream);
  return new Response(webStream, { status: 200, headers });
}

function isLocalProtocolProxyPath(pathname) {
  const p = String(pathname || "");
  return (
    p === "/api/ui" ||
    p.startsWith("/api/ui/") ||
    p === "/api/peers" ||
    p.startsWith("/api/peers/") ||
    p === "/api/mobile" ||
    p.startsWith("/api/mobile/") ||
    p === "/api/share" ||
    p.startsWith("/api/share/") ||
    p === "/health" ||
    p.startsWith("/p/") ||
    p.startsWith("/r/")
  );
}

function isRemoteChatHtmlPath(pathname) {
  const p = String(pathname || "");
  if (p === "/remote/chat" || p === "/remote/chat/") return true;
  if (p.startsWith("/remote/chat/") && !STATIC_ASSET_EXT_RE.test(p)) {
    return true;
  }
  return false;
}

function isWorkbenchEntryHtmlPath(pathname) {
  const p = String(pathname || "");
  return isRemoteChatHtmlPath(p) || p === "/ui" || p === "/ui/" || p === "/ui/index.html";
}

function iterateRequestHeaders(headersObj) {
  if (!headersObj) return [];
  if (typeof headersObj.entries === "function") {
    return Array.from(headersObj.entries());
  }
  if (typeof headersObj === "object") {
    return Object.entries(headersObj);
  }
  return [];
}

function buildUpstreamProxyHeaders(incomingHeaders, { port, secret = "", uiToken = "" } = {}) {
  const out = {};
  for (const [rawKey, rawVal] of iterateRequestHeaders(incomingHeaders)) {
    if (rawVal === undefined || rawVal === null) continue;
    const key = String(rawKey).toLowerCase().trim();
    if (!key) continue;
    if (HOP_BY_HOP_REQUEST_HEADERS.has(key) || PROXY_SPOOF_HEADERS.has(key)) continue;
    const val = Array.isArray(rawVal) ? rawVal.join(", ") : String(rawVal);

    if (key === "origin") {
      if (/^localmcp-app:\/\//i.test(val.trim())) {
        out.origin = `http://127.0.0.1:${port}`;
      } else {
        out.origin = val;
      }
      continue;
    }
    if (key === "referer") {
      if (/^localmcp-app:\/\/app(?:\/|$)/i.test(val.trim())) {
        out.referer = val.trim().replace(/^localmcp-app:\/\/app/i, `http://127.0.0.1:${port}`);
      } else {
        out.referer = val;
      }
      continue;
    }
    if (key === "sec-fetch-site") {
      out["sec-fetch-site"] = "same-origin";
      continue;
    }
    out[key] = val;
  }

  out.host = `127.0.0.1:${port}`;
  if (secret && !out["x-secret-key"]) {
    out["x-secret-key"] = secret;
  }
  if (uiToken && !out.authorization) {
    out.authorization = `Bearer ${uiToken}`;
  }
  return out;
}

function copyUpstreamResponseHeaders(upstreamHeaders) {
  const headers = new Headers();
  if (!upstreamHeaders || typeof upstreamHeaders !== "object") {
    return headers;
  }
  for (const [rawKey, rawVal] of Object.entries(upstreamHeaders)) {
    if (rawVal === undefined || rawVal === null) continue;
    const key = String(rawKey).toLowerCase();
    if (HOP_BY_HOP_RESPONSE_HEADERS.has(key)) continue;
    if (Array.isArray(rawVal)) {
      for (const item of rawVal) {
        if (item !== undefined && item !== null) {
          headers.append(rawKey, String(item));
        }
      }
    } else {
      headers.set(rawKey, String(rawVal));
    }
  }
  return headers;
}

function pipeRequestBodyToUpstream(request, upstreamReq) {
  const method = String(request?.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD" || request?.body === null || request?.body === undefined) {
    upstreamReq.end();
    return;
  }

  const rawBody = request.body;
  if (Buffer.isBuffer(rawBody) || typeof rawBody === "string" || rawBody instanceof Uint8Array) {
    upstreamReq.end(rawBody);
    return;
  }

  if (typeof rawBody.getReader === "function") {
    let nodeReadable;
    try {
      nodeReadable = Readable.fromWeb(rawBody);
    } catch {
      nodeReadable = null;
    }
    if (nodeReadable) {
      nodeReadable.on("error", () => {
        try {
          upstreamReq.destroy();
        } catch {}
      });
      nodeReadable.pipe(upstreamReq);
      return;
    }
  }

  if (typeof request.arrayBuffer === "function") {
    void request
      .arrayBuffer()
      .then((ab) => {
        if (!upstreamReq.destroyed) {
          upstreamReq.end(Buffer.from(ab));
        }
      })
      .catch(() => {
        try {
          upstreamReq.destroy();
        } catch {}
      });
    return;
  }

  upstreamReq.end();
}

function captureFromStaticAssets(staticAssets, method, url, relFile, opts) {
  let capturedStatus = 200;
  let capturedHeaders = {};
  let capturedBody = Buffer.alloc(0);
  const mockReq = {
    method: String(method || "GET").toUpperCase(),
    headers: {},
  };
  const mockRes = {
    writeHead(status, hdrs) {
      capturedStatus = Number(status) || 200;
      capturedHeaders = hdrs && typeof hdrs === "object" ? { ...hdrs } : {};
      return this;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        capturedBody = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      }
    },
  };
  if (relFile === "__VERSION_MANIFEST__") {
    staticAssets.serveVersionManifest(mockReq, mockRes, opts);
  } else {
    staticAssets.serveAsset(mockReq, mockRes, url, relFile, opts);
  }
  const body = mockReq.method === "HEAD" || capturedStatus === 304 || capturedStatus === 204 ? null : capturedBody;
  return new Response(body, {
    status: capturedStatus,
    headers: capturedHeaders,
  });
}

function resolveFallbackFavicon(uiPublicDir, pathname) {
  const fileMap = {
    "/favicon.ico": "favicon.ico",
    "/favicon.png": "favicon.png",
    "/apple-touch-icon.png": "favicon.png",
    "/apple-touch-icon-precomposed.png": "favicon.png",
    "/favicon.svg": "icon.svg",
  };
  const rel = fileMap[pathname];
  if (!rel) return null;
  const resolved = resolveSafeStaticPath(uiPublicDir, rel);
  if (!resolved) return null;
  return createStaticFileResponse(resolved, {
    cacheControl: "public, max-age=3600, stale-while-revalidate=86400",
  });
}

/**
 * Create the request handler for Electron's `localmcp-app://` privileged local scheme.
 * Serves local desktop & workbench static bundles directly from disk and proxies `/api/*`
 * traffic transparently to the active loopback backend with automatic owner auth injection.
 */
function createLocalAppProtocolHandler({
  appDir = path.resolve(__dirname, ".."),
  rendererDistDir = path.join(appDir, "desktop", "renderer-dist"),
  uiPublicDir = path.join(appDir, "src", "ui", "public"),
  uiDir = path.join(appDir, "src", "ui"),
  uiPublicDistDir = path.join(appDir, "src", "ui", "public-dist"),
  getRendererIndexFile = null,
  getActivePort = () => 0,
  getSessionSecret = () => "",
  getUiSessionToken = () => "",
  getCustomIconPath = () => "",
  httpModule = http,
} = {}) {
  const resolvedRendererDist = path.resolve(rendererDistDir);
  const resolvedRendererAssets = path.join(resolvedRendererDist, "assets");
  const resolvedUiPublicDir = path.resolve(uiPublicDir);
  const resolvedUiDir = path.resolve(uiDir);
  const resolvedUiPublicDistDir = uiPublicDistDir ? path.resolve(uiPublicDistDir) : "";

  let supportPromise = null;
  let uiStaticAssetsInstance = null;
  let closed = false;

  async function ensureSupportModules() {
    if (!supportPromise) {
      supportPromise = (async () => {
        const staticAssetsUrl = pathToFileURL(path.join(appDir, "src", "ui", "static-assets.js")).href;
        const faviconUrl = pathToFileURL(path.join(appDir, "src", "core", "favicon.js")).href;
        const [staticAssetsMod, faviconMod] = await Promise.all([
          import(staticAssetsUrl),
          import(faviconUrl).catch(() => null),
        ]);
        const staticAssets = staticAssetsMod.createUiStaticAssets({
          publicDir: resolvedUiPublicDir,
          publicDistDir: resolvedUiPublicDistDir,
          uiDir: resolvedUiDir,
        });
        uiStaticAssetsInstance = staticAssets;
        return { staticAssets, faviconMod };
      })().catch((err) => {
        supportPromise = null;
        throw err;
      });
    }
    return supportPromise;
  }

  function proxyApiRequest(request, parsedUrl) {
    const port = Number(typeof getActivePort === "function" ? getActivePort() : 0) || 0;
    const secret = String(typeof getSessionSecret === "function" ? getSessionSecret() : "") || "";
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      return Promise.resolve(
        createJsonResponse(503, {
          ok: false,
          code: "BACKEND_UNAVAILABLE",
          error: "Desktop backend is starting or unavailable.",
        })
      );
    }

    const uiToken = String(typeof getUiSessionToken === "function" ? getUiSessionToken() : "") || "";
    const method = String(request.method || "GET").toUpperCase();
    const targetPath = `${parsedUrl.pathname}${parsedUrl.search}`;
    const upstreamHeaders = buildUpstreamProxyHeaders(request.headers, { port, secret, uiToken });

    return new Promise((resolve, reject) => {
      let settled = false;
      let upstreamReq = null;
      let upstreamResRef = null;
      const signal = request.signal;

      const cleanupAbort = () => {
        if (signal && onAbort && typeof signal.removeEventListener === "function") {
          signal.removeEventListener("abort", onAbort);
        }
      };

      const onAbort = () => {
        try {
          upstreamResRef?.destroy();
        } catch {}
        try {
          upstreamReq?.destroy();
        } catch {}
        cleanupAbort();
        if (!settled) {
          settled = true;
          const abortErr = new Error("Aborted");
          abortErr.name = "AbortError";
          reject(abortErr);
        }
      };

      if (signal?.aborted) {
        onAbort();
        return;
      }
      if (signal && typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      upstreamReq = httpModule.request(
        {
          hostname: "127.0.0.1",
          port,
          method,
          path: targetPath,
          headers: upstreamHeaders,
        },
        (upstreamRes) => {
          upstreamResRef = upstreamRes;
          if (settled) {
            try {
              upstreamRes.destroy();
            } catch {}
            return;
          }
          settled = true;
          const status = Number(upstreamRes.statusCode) || 200;
          const headers = copyUpstreamResponseHeaders(upstreamRes.headers);

          if (status === 204 || status === 205 || status === 304 || method === "HEAD") {
            upstreamRes.resume();
            cleanupAbort();
            resolve(new Response(null, { status, statusText: upstreamRes.statusMessage || "", headers }));
            return;
          }

          let streamClosed = false;
          const closeStream = () => {
            streamClosed = true;
            cleanupAbort();
          };
          const bodyStream = new ReadableStream({
            start(controller) {
              upstreamRes.on("data", (chunk) => {
                if (streamClosed) return;
                try {
                  controller.enqueue(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
                  if (controller.desiredSize !== null && controller.desiredSize <= 0) {
                    upstreamRes.pause();
                  }
                } catch {
                  closeStream();
                  try {
                    upstreamReq.destroy();
                  } catch {}
                }
              });
              upstreamRes.on("end", () => {
                if (streamClosed) return;
                closeStream();
                try {
                  controller.close();
                } catch {}
              });
              upstreamRes.on("aborted", () => {
                if (streamClosed) return;
                closeStream();
                try {
                  controller.close();
                } catch {}
              });
              upstreamRes.on("error", (err) => {
                if (streamClosed) return;
                closeStream();
                try {
                  controller.error(err);
                } catch {}
              });
            },
            pull() {
              try {
                upstreamRes.resume();
              } catch {}
            },
            cancel() {
              closeStream();
              try {
                upstreamRes.destroy();
              } catch {}
              try {
                upstreamReq.destroy();
              } catch {}
            },
          });

          resolve(
            new Response(bodyStream, {
              status,
              statusText: upstreamRes.statusMessage || "",
              headers,
            })
          );
        }
      );

      upstreamReq.setTimeout(0);
      upstreamReq.on("error", (err) => {
        cleanupAbort();
        if (settled) return;
        settled = true;
        resolve(
          createJsonResponse(503, {
            ok: false,
            code: "BACKEND_UNAVAILABLE",
            error: err?.message || "Local backend is unavailable.",
          })
        );
      });

      pipeRequestBodyToUpstream(request, upstreamReq);
    });
  }

  async function handleStaticRequest(request, parsedUrl) {
    const method = String(request.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      return createJsonResponse(405, { ok: false, error: "Method Not Allowed" });
    }

    const pathname = parsedUrl.pathname || "/";

    if (FAVICON_ROUTE_PATHS.has(pathname)) {
      try {
        const { faviconMod } = await ensureSupportModules();
        if (faviconMod && typeof faviconMod.resolveFaviconPayload === "function") {
          const customIconPath = typeof getCustomIconPath === "function" ? getCustomIconPath() : "";
          const { body, contentType } = faviconMod.resolveFaviconPayload(pathname, { customIconPath });
          return new Response(method === "HEAD" ? null : body, {
            status: 200,
            headers: {
              ...BASE_SECURITY_HEADERS,
              "Content-Type": contentType,
              "Content-Length": String(body.length),
              "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
            },
          });
        }
      } catch {}
      const fallbackFav = resolveFallbackFavicon(resolvedUiPublicDir, pathname);
      if (fallbackFav) return fallbackFav;
      return createJsonResponse(404, { ok: false, error: "Favicon not found" });
    }

    if (pathname === "/" || pathname === "/index.html") {
      const overrideIndex = typeof getRendererIndexFile === "function" ? String(getRendererIndexFile() || "").trim() : "";
      if (overrideIndex && path.resolve(overrideIndex) !== path.join(resolvedRendererDist, "index.html")) {
        try {
          if (fs.existsSync(overrideIndex) && fs.statSync(overrideIndex).isFile()) {
            return createStaticFileResponse(overrideIndex, { method, cacheControl: "no-cache" });
          }
        } catch {}
      }
      const indexFile = resolveSafeStaticPath(resolvedRendererDist, "index.html");
      if (!indexFile) {
        return createJsonResponse(404, { ok: false, error: "Renderer index.html not found" });
      }
      return createStaticFileResponse(indexFile, { method, cacheControl: "no-cache" });
    }

    if (isWorkbenchEntryHtmlPath(pathname)) {
      try {
        const { staticAssets } = await ensureSupportModules();
        const res = captureFromStaticAssets(staticAssets, method, parsedUrl, "index.html", {
          securityHeaders: {
            ...BASE_SECURITY_HEADERS,
            "X-Frame-Options": "SAMEORIGIN",
          },
        });
        if (res.status === 200) return res;
      } catch {}
      const fallbackIndex = resolveSafeStaticPath(resolvedUiPublicDir, "index.html");
      if (!fallbackIndex) {
        return createJsonResponse(404, { ok: false, error: "Workbench index.html not found" });
      }
      return createStaticFileResponse(fallbackIndex, {
        method,
        cacheControl: "no-cache, must-revalidate",
        extraHeaders: { "X-Frame-Options": "SAMEORIGIN" },
      });
    }

    if (pathname === "/assets/version.json") {
      try {
        const { staticAssets } = await ensureSupportModules();
        return captureFromStaticAssets(staticAssets, method, parsedUrl, "__VERSION_MANIFEST__", {
          securityHeaders: BASE_SECURITY_HEADERS,
        });
      } catch {
        return createJsonResponse(404, { ok: false, error: "Version manifest unavailable" });
      }
    }

    if (pathname.startsWith("/assets/")) {
      const subPath = pathname.slice("/assets/".length);
      const desktopAsset = resolveSafeStaticPath(resolvedRendererAssets, subPath);
      if (desktopAsset) {
        const cacheControl = HASHED_ASSET_RE.test(subPath) ? "public, max-age=31536000, immutable" : "no-cache";
        return createStaticFileResponse(desktopAsset, { method, cacheControl });
      }

      try {
        const { staticAssets } = await ensureSupportModules();
        const relFile = staticAssets.resolveRoute?.(pathname);
        if (relFile) {
          return captureFromStaticAssets(staticAssets, method, parsedUrl, relFile, {
            securityHeaders: BASE_SECURITY_HEADERS,
          });
        }
      } catch {}

      const publicExtra = resolveSafeStaticPath(resolvedUiPublicDir, subPath);
      if (publicExtra) {
        return createStaticFileResponse(publicExtra, { method, cacheControl: "no-cache" });
      }
      return createJsonResponse(404, { ok: false, error: "Asset not found" });
    }

    if (pathname.startsWith("/ui/")) {
      const subPath = pathname.slice("/ui/".length);
      try {
        const { staticAssets } = await ensureSupportModules();
        const relFile = staticAssets.resolveRoute?.(`/assets/${subPath}`);
        if (relFile) {
          return captureFromStaticAssets(staticAssets, method, parsedUrl, relFile, {
            securityHeaders: BASE_SECURITY_HEADERS,
          });
        }
      } catch {}
      const uiFile = resolveSafeStaticPath(resolvedUiPublicDir, subPath);
      if (uiFile) {
        return createStaticFileResponse(uiFile, { method, cacheControl: "no-cache" });
      }
      return createJsonResponse(404, { ok: false, error: "UI asset not found" });
    }

    if (pathname.startsWith("/remote/chat/")) {
      const subPath = pathname.slice("/remote/chat/".length);
      try {
        const { staticAssets } = await ensureSupportModules();
        const relFile = staticAssets.resolveRoute?.(`/assets/${subPath}`);
        if (relFile) {
          return captureFromStaticAssets(staticAssets, method, parsedUrl, relFile, {
            securityHeaders: BASE_SECURITY_HEADERS,
          });
        }
      } catch {}
      const chatAsset = resolveSafeStaticPath(resolvedUiPublicDir, subPath);
      if (chatAsset) {
        return createStaticFileResponse(chatAsset, { method, cacheControl: "no-cache" });
      }
      return createJsonResponse(404, { ok: false, error: "Workbench asset not found" });
    }

    if (pathname.startsWith("/presets/")) {
      const presetFile = resolveSafeStaticPath(resolvedUiPublicDir, pathname.slice(1));
      if (presetFile) {
        return createStaticFileResponse(presetFile, { method, cacheControl: "no-cache" });
      }
      return createJsonResponse(404, { ok: false, error: "Preset asset not found" });
    }

    const desktopRootAsset = resolveSafeStaticPath(resolvedRendererDist, pathname.slice(1));
    if (desktopRootAsset) {
      return createStaticFileResponse(desktopRootAsset, { method, cacheControl: "no-cache" });
    }

    return createJsonResponse(404, { ok: false, error: "Not found" });
  }

  async function handler(request) {
    if (closed) {
      return createJsonResponse(503, { ok: false, error: "Protocol handler closed" });
    }
    const rawUrl = String(request?.url || "");
    const rawPathname = extractRawUrlPathname(rawUrl);
    if (hasUnsafePathToken(rawPathname)) {
      return createTextResponse(403, "Forbidden");
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      return createTextResponse(400, "Bad Request");
    }

    if (parsedUrl.protocol !== `${LOCAL_APP_SCHEME}:` || parsedUrl.hostname !== LOCAL_APP_HOST || parsedUrl.port) {
      return createTextResponse(403, "Forbidden");
    }

    let decodedPathname = "";
    try {
      decodedPathname = decodeURIComponent(parsedUrl.pathname || "/");
    } catch {
      return createTextResponse(400, "Bad Request");
    }
    if (hasUnsafePathToken(decodedPathname)) {
      return createTextResponse(403, "Forbidden");
    }

    if (isLocalProtocolProxyPath(parsedUrl.pathname)) {
      return proxyApiRequest(request, parsedUrl);
    }

    return handleStaticRequest(request, parsedUrl);
  }

  function close() {
    closed = true;
    try {
      uiStaticAssetsInstance?.close?.();
    } catch {}
    uiStaticAssetsInstance = null;
  }

  handler.close = close;
  return handler;
}

function registerLocalAppProtocolHandler({ protocol: protocolApi, ...options } = {}) {
  const handler = createLocalAppProtocolHandler(options);
  if (protocolApi && typeof protocolApi.handle === "function") {
    protocolApi.handle(LOCAL_APP_SCHEME, handler);
  }
  return {
    scheme: LOCAL_APP_SCHEME,
    origin: LOCAL_APP_ORIGIN,
    handler,
    close: () => {
      handler.close();
      try {
        if (protocolApi && typeof protocolApi.unhandle === "function") {
          protocolApi.unhandle(LOCAL_APP_SCHEME);
        }
      } catch {}
    },
  };
}

module.exports = {
  LOCAL_APP_HOST,
  LOCAL_APP_ORIGIN,
  LOCAL_APP_PRIVILEGES,
  LOCAL_APP_SCHEME,
  buildUpstreamProxyHeaders,
  createLocalAppProtocolHandler,
  getMimeType,
  isLocalProtocolProxyPath,
  registerLocalAppProtocolHandler,
  registerLocalAppScheme,
  resolveSafeStaticPath,
};
