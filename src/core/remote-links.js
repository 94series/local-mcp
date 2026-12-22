export function normalizeHttpOrigin(raw) {
  const clean = String(raw || "").trim();
  if (!clean) return "";
  try {
    const u = new URL(clean);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    if (!u.host || !u.origin || u.origin === "null") return "";
    if (u.username || u.password) return "";
    return u.origin;
  } catch {
    return "";
  }
}

export function normalizeBackupOrigins(raw, { primaryOrigin = "", maxItems = 8 } = {}) {
  const items = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
    ? raw.split(/[\s,]+/)
    : [];
  const primary = normalizeHttpOrigin(primaryOrigin);
  const limit = Math.max(0, Number(maxItems) || 8);
  const out = [];
  for (const item of items) {
    const origin = normalizeHttpOrigin(item);
    if (!origin || origin === primary || out.includes(origin)) continue;
    out.push(origin);
    if (out.length >= limit) break;
  }
  return out;
}

export function extractRequestOrigin(req, fallbackPort = 8787, config = null) {
  const headers = req?.headers || {};
  const configured = normalizeHttpOrigin(config?.state?.publicMcpUrl || "");
  const forwarded = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "cf-connecting-ip", "forwarded"]
    .some((name) => Boolean(headers[name]));
  const port = Number(fallbackPort || 8787) || 8787;
  const fallback = `http://127.0.0.1:${port}`;
  if (forwarded) return configured || fallback;

  const proto = req?.socket?.encrypted ? "https" : "http";
  const rawHost = String(headers.host || "").trim();
  const origin = normalizeHttpOrigin(`${proto}://${rawHost}`);
  if (origin && configured && origin === configured) return configured;
  try {
    const parsed = new URL(origin);
    const address = String(req?.socket?.localAddress || "").replace(/^::ffff:/, "").toLowerCase();
    const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    const localPort = Number(req?.socket?.localPort || port);
    const actualPort = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
    const loopbackAddress = address === "127.0.0.1" || address === "::1";
    const matchesAddress = address && (hostname === address || (loopbackAddress && (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1")));
    if (matchesAddress && actualPort === localPort) return origin;
  } catch {
    // Fall back to the configured public address or local loopback.
  }
  return configured || fallback;
}

function isLoopbackOriginUrl(originStr) {
  try {
    const host = new URL(originStr).hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

export function resolveWorkbenchOrigin({ config, authContext = null } = {}) {
  const reqOrigin = normalizeHttpOrigin(authContext?.requestOrigin || "");
  if (reqOrigin && !isLoopbackOriginUrl(reqOrigin)) return reqOrigin;
  const publicOrigin = normalizeHttpOrigin(config?.state?.publicMcpUrl || "");
  if (publicOrigin) {
    return publicOrigin;
  }
  if (reqOrigin) {
    return reqOrigin;
  }
  const port = Number(config?.state?.port || 8787) || 8787;
  return `http://127.0.0.1:${port}`;
}

export function buildRemoteWorkbenchLinks({ config, authContext = null } = {}) {
  const publicOrigin = resolveWorkbenchOrigin({ config, authContext });
  const deviceId = String(config?.state?.deviceId || "").trim();
  const suffix = deviceId ? `/remote/chat/${encodeURIComponent(deviceId)}` : "/remote/chat";
  const portalUrl = `${publicOrigin}/`;
  const workbenchUrl = `${publicOrigin}${suffix}`;
  const sessionUrlTemplate = `${workbenchUrl}/{engine}/session/{sessionId}`;
  const backupOrigins = normalizeBackupOrigins(config?.state?.publicMcpBackupUrls || [], {
    primaryOrigin: publicOrigin,
  });
  const backupPortalUrls = backupOrigins.map((origin) => `${origin}/`);
  const backupWorkbenchUrls = backupOrigins.map((origin) => `${origin}${suffix}`);
  const backupSessionUrlTemplates = backupWorkbenchUrls.map((url) => `${url}/{engine}/session/{sessionId}`);
  return {
    publicOrigin,
    deviceId,
    portalUrl,
    workbenchUrl,
    sessionUrlTemplate,
    backupOrigins,
    backupPortalUrls,
    backupWorkbenchUrls,
    backupSessionUrlTemplates,
  };
}

export function buildPublicMcpEndpointCandidates({ config, authContext = null } = {}) {
  const mcpPathRaw = String(config?.state?.mcpPath || "/mcp").trim() || "/mcp";
  const mcpPath = mcpPathRaw.startsWith("/") ? mcpPathRaw : `/${mcpPathRaw}`;
  const primaryOrigin = resolveWorkbenchOrigin({ config, authContext });
  const backupOrigins = normalizeBackupOrigins(config?.state?.publicMcpBackupUrls || [], {
    primaryOrigin,
  });
  const primaryUrl = `${primaryOrigin}${mcpPath}`;
  const backupUrls = backupOrigins.map((origin) => `${origin}${mcpPath}`);
  return {
    primaryOrigin,
    backupOrigins,
    primaryUrl,
    backupUrls,
    candidates: [primaryUrl, ...backupUrls],
  };
}

export function buildRemoteSessionUrl({ config, authContext = null, engine = "", sessionId = "" } = {}) {
  const cleanEngine = String(engine || "").trim().toLowerCase();
  const cleanSessionId = String(sessionId || "").trim();
  if (!cleanEngine || !cleanSessionId) return "";
  const { workbenchUrl } = buildRemoteWorkbenchLinks({ config, authContext });
  return `${workbenchUrl}/${encodeURIComponent(cleanEngine)}/session/${encodeURIComponent(cleanSessionId)}`;
}

export function buildRemoteSessionUrls({ config, authContext = null, engine = "", sessionId = "" } = {}) {
  const cleanEngine = String(engine || "").trim().toLowerCase();
  const cleanSessionId = String(sessionId || "").trim();
  if (!cleanEngine || !cleanSessionId) {
    return { primaryUrl: "", backupUrls: [], candidates: [] };
  }
  const { workbenchUrl, backupWorkbenchUrls } = buildRemoteWorkbenchLinks({ config, authContext });
  const tail = `/${encodeURIComponent(cleanEngine)}/session/${encodeURIComponent(cleanSessionId)}`;
  const primaryUrl = `${workbenchUrl}${tail}`;
  const backupUrls = backupWorkbenchUrls.map((base) => `${base}${tail}`);
  return {
    primaryUrl,
    backupUrls,
    candidates: [primaryUrl, ...backupUrls],
  };
}
