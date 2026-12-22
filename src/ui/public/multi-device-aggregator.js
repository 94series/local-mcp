const DAY_MS = 24 * 60 * 60 * 1000;

export const DEVICE_KEY_SEP = "::";
export const PEER_AGGREGATION_TIMEOUT_MS = 4500;
export const PROJECT_GROUP_SORT_HALF_LIFE_DAYS = 3;

export function normalizeCanonicalPath(rawPath) {
  const s = String(rawPath || "").trim().replaceAll("\\", "/");
  if (!s) return "";
  if (s === "/") return "/";
  if (/^[a-zA-Z]:\/?$/.test(s)) return `${s[0].toLowerCase()}:/`;
  return s.replace(/\/+$/, "").toLowerCase();
}

export function makeDeviceProjectKey(deviceId, rawProjectKeyOrPath) {
  const raw = String(rawProjectKeyOrPath || "").trim();
  if (!raw || raw === "__ungrouped__") return "__ungrouped__";
  const dev = String(deviceId || "").trim();
  if (!dev) return normalizeCanonicalPath(raw) || raw;
  const prefix = `${dev}${DEVICE_KEY_SEP}`;
  if (raw.startsWith(prefix)) {
    const rest = raw.slice(prefix.length);
    if (!rest || rest === "__ungrouped__") return "__ungrouped__";
    return `${prefix}${normalizeCanonicalPath(rest) || rest}`;
  }
  const canonical = normalizeCanonicalPath(raw) || raw;
  return `${prefix}${canonical}`;
}

export function parseDeviceProjectKey(compositeKey) {
  const s = String(compositeKey || "").trim();
  if (!s || s === "__ungrouped__") {
    return { deviceId: "", rawKey: "__ungrouped__" };
  }
  const idx = s.indexOf(DEVICE_KEY_SEP);
  if (idx > 0) {
    return {
      deviceId: s.slice(0, idx).trim(),
      rawKey: s.slice(idx + DEVICE_KEY_SEP.length).trim(),
    };
  }
  return { deviceId: "", rawKey: s };
}

export function makeDeviceSessionKey(deviceId, sessionId) {
  const sid = String(sessionId || "").trim();
  if (!sid) return "";
  const dev = String(deviceId || "").trim();
  if (!dev) return sid;
  const prefix = `${dev}${DEVICE_KEY_SEP}`;
  return sid.startsWith(prefix) ? sid : `${prefix}${sid}`;
}

export function parseDeviceSessionKey(compositeKey) {
  const s = String(compositeKey || "").trim();
  if (!s) return { deviceId: "", sessionId: "" };
  const idx = s.indexOf(DEVICE_KEY_SEP);
  if (idx > 0) {
    return {
      deviceId: s.slice(0, idx).trim(),
      sessionId: s.slice(idx + DEVICE_KEY_SEP.length).trim(),
    };
  }
  return { deviceId: "", sessionId: s };
}

export function toDeviceUiUrl(deviceId, rawUrl, { hostDeviceId = "", bypassPrefixes = [] } = {}) {
  const input = String(rawUrl || "");
  if (!input) return "";
  const cleanDev = String(deviceId || "").trim();
  const cleanHost = String(hostDeviceId || "").trim();
  const isRemote = Boolean(cleanDev && cleanDev !== "local" && cleanHost && cleanDev !== cleanHost);
  if (!isRemote) return input;

  const peerId = encodeURIComponent(cleanDev);
  if (/^wss?:\/\//i.test(input)) {
    try {
      const u = new URL(input);
      if (u.pathname === "/api/ui/ws") {
        u.pathname = `/api/peers/${peerId}/ui/ws`;
        return u.toString();
      }
    } catch {}
    return input;
  }
  if (!input.startsWith("/api/ui/")) return input;
  const pathOnly = input.split("?")[0];
  if (
    Array.isArray(bypassPrefixes) &&
    bypassPrefixes.some((prefix) => pathOnly === prefix || pathOnly.startsWith(`${prefix}/`))
  ) {
    return input;
  }
  return `/api/peers/${peerId}/ui${input.slice("/api/ui".length)}`;
}

export function computeProjectGroupScore(group, nowMs = Date.now()) {
  const decayedCount = Number(group?.decayedCount);
  if (Number.isFinite(decayedCount) && decayedCount >= 0) {
    return decayedCount > 0 ? Math.log2(1 + decayedCount) : 0;
  }
  const totalCount = Math.max(0, Number(group?.totalCount) || 0);
  const lastActiveMs = Number(group?.lastActiveMs) || 0;
  if (totalCount <= 0 || lastActiveMs <= 0) return 0;
  const ageDays = Math.max(0, (nowMs - lastActiveMs) / DAY_MS);
  const recencyDecay = Math.pow(0.5, ageDays / PROJECT_GROUP_SORT_HALF_LIFE_DAYS);
  const volumeWeight = Math.log2(1 + totalCount);
  return volumeWeight * recencyDecay;
}

export function compareProjectGroups(a, b, nowMs = Date.now()) {
  if (Boolean(a?.isUngrouped) !== Boolean(b?.isUngrouped)) {
    return a?.isUngrouped ? 1 : -1;
  }
  const aActive = Number(a?.activeCount || 0) > 0;
  const bActive = Number(b?.activeCount || 0) > 0;
  if (aActive !== bActive) return aActive ? -1 : 1;
  const scoreDiff = computeProjectGroupScore(b, nowMs) - computeProjectGroupScore(a, nowMs);
  if (Math.abs(scoreDiff) > 1e-9) return scoreDiff;
  const aLast = Number(a?.lastActiveMs || 0);
  const bLast = Number(b?.lastActiveMs || 0);
  if (bLast !== aLast) return bLast - aLast;
  const countDiff = (Number(b?.totalCount) || 0) - (Number(a?.totalCount) || 0);
  if (countDiff !== 0) return countDiff;
  return String(a?.key || "").localeCompare(String(b?.key || ""));
}

export function shouldShowMultiDeviceIndicators(devices = []) {
  if (!Array.isArray(devices)) return false;
  const seen = new Set();
  for (const dev of devices) {
    if (!dev || dev.contactType === "contact") continue;
    const id = String(dev.deviceId || dev.savedDeviceId || "").trim();
    if (id) seen.add(id);
  }
  return seen.size > 1;
}

export function resolveDeviceDisplayMeta(
  device,
  {
    fallbackId = "",
    fallbackName = "LocalMCP",
    formatName = (raw, fb) => String(raw || fb || "").trim(),
    resolveIconKind = () => "monitor",
  } = {}
) {
  const dev = device && typeof device === "object" ? device : {};
  const sourceDeviceId = String(dev.deviceId || dev.savedDeviceId || fallbackId || "").trim();
  const rawName = dev.alias || dev.name || dev.hostname || dev.serverName || sourceDeviceId || fallbackName;
  const sourceDeviceName = formatName(rawName, fallbackName) || sourceDeviceId || fallbackName;
  const sourceDeviceType = String(resolveIconKind(dev) || "monitor").trim() || "monitor";
  const isSelf = Boolean(dev.isSelf);
  const sourceDeviceOnline = Boolean(isSelf || dev.online || dev.status === "online");
  const sourceDevicePermission = String(dev.permission || "").trim();
  const sourceDeviceTransport = isSelf
    ? "local"
    : dev.transportMode === "direct" || dev.directLan
      ? "direct"
      : "relay";
  return {
    sourceDeviceId,
    sourceDeviceName,
    sourceDeviceType,
    isSelf,
    sourceDeviceOnline,
    sourceDevicePermission,
    sourceDeviceTransport,
  };
}

export function tagSessionWithDevice(session, deviceMeta) {
  if (!session || typeof session !== "object") return session;
  const devId = String(deviceMeta?.sourceDeviceId || session.sourceDeviceId || "").trim();
  const devName = String(deviceMeta?.sourceDeviceName || session.sourceDeviceName || devId).trim();
  const devType = String(deviceMeta?.sourceDeviceType || session.sourceDeviceType || "monitor").trim();
  const rawProjectKey = String(
    session.rawProjectKey !== undefined ? session.rawProjectKey : session.projectKey || ""
  ).trim();
  const compositeProjectKey =
    rawProjectKey && rawProjectKey !== "__ungrouped__"
      ? makeDeviceProjectKey(devId, rawProjectKey)
      : "";
  const rawId = String(session.id || "").trim();
  return {
    ...session,
    sourceDeviceId: devId,
    sourceDeviceName: devName,
    sourceDeviceType: devType,
    sourceDeviceIsSelf: Boolean(deviceMeta?.isSelf),
    sourceDevicePermission: String(deviceMeta?.sourceDevicePermission || session.sourceDevicePermission || ""),
    rawProjectKey,
    projectKey: compositeProjectKey,
    compositeId: makeDeviceSessionKey(devId, rawId),
    ...(deviceMeta?.sourceDevicePermission === "readonly" ? { readOnly: true } : {}),
  };
}

export function tagProjectWithDevice(project, deviceMeta) {
  if (!project || typeof project !== "object") return project;
  const devId = String(deviceMeta?.sourceDeviceId || project.sourceDeviceId || "").trim();
  const devName = String(deviceMeta?.sourceDeviceName || project.sourceDeviceName || devId).trim();
  const devType = String(deviceMeta?.sourceDeviceType || project.sourceDeviceType || "monitor").trim();
  const rawPath = String(project.rawPath !== undefined ? project.rawPath : project.path || "").trim();
  return {
    ...project,
    rawPath,
    projectKey: makeDeviceProjectKey(devId, rawPath),
    sourceDeviceId: devId,
    sourceDeviceName: devName,
    sourceDeviceType: devType,
    sourceDeviceIsSelf: Boolean(deviceMeta?.isSelf),
  };
}

function parseTimestampMs(val) {
  if (typeof val === "number" && Number.isFinite(val) && val > 0) return val;
  const parsed = Date.parse(String(val || ""));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function normalizeStatusBucket(rawStatus) {
  const s = String(rawStatus || "").trim().toLowerCase();
  if (s === "running") return "running";
  if (s === "waiting") return "waiting";
  if (s === "error") return "error";
  return "ready";
}

export function applyLocalSessionStatusDelta(
  stats,
  session,
  prevStatus,
  nextStatus,
  { updatedAt = "" } = {}
) {
  if (!stats || typeof stats !== "object" || !session || typeof session !== "object") {
    return false;
  }
  const prevBucket = normalizeStatusBucket(prevStatus);
  const nextBucket = normalizeStatusBucket(nextStatus);
  const statusChanged = prevBucket !== nextBucket;
  const nextTs = parseTimestampMs(updatedAt);
  let changed = false;

  if (statusChanged && stats.statusCounts && typeof stats.statusCounts === "object") {
    const sc = stats.statusCounts;
    if (sc[prevBucket] !== undefined) sc[prevBucket] = Math.max(0, Number(sc[prevBucket] || 0) - 1);
    if (sc[nextBucket] !== undefined) sc[nextBucket] = Number(sc[nextBucket] || 0) + 1;
    sc.active = Math.max(0, Number(sc.running || 0) + Number(sc.waiting || 0));
    changed = true;
  }

  const groups = Array.isArray(stats.projectGroups) ? stats.projectGroups : [];
  if (groups.length > 0 && (statusChanged || nextTs > 0)) {
    const sessProjKey = String(session.projectKey || "").trim();
    const sessRawKey = String(session.rawProjectKey || "").trim();
    const sessDevId = String(session.sourceDeviceId || "").trim();
    const isUngrouped = !sessProjKey || sessProjKey === "__ungrouped__";
    const composedKey =
      !isUngrouped && sessDevId && sessRawKey
        ? makeDeviceProjectKey(sessDevId, sessRawKey)
        : !isUngrouped && sessDevId
        ? makeDeviceProjectKey(sessDevId, sessProjKey)
        : "";
    const targetGroup = groups.find((g) => {
      if (!g) return false;
      if (isUngrouped) return Boolean(g.isUngrouped || g.key === "__ungrouped__");
      if (g.isUngrouped) return false;
      if (g.key === sessProjKey) return true;
      if (composedKey && g.key === composedKey) return true;
      if (sessRawKey && (g.rawKey === sessRawKey || g.key === sessRawKey)) {
        return !sessDevId || !g.sourceDeviceId || g.sourceDeviceId === sessDevId;
      }
      return false;
    });
    if (targetGroup) {
      if (statusChanged) {
        const fieldOf = (b) =>
          b === "running"
            ? "runningCount"
            : b === "waiting"
            ? "waitingCount"
            : b === "error"
            ? "errorCount"
            : "readyCount";
        const prevField = fieldOf(prevBucket);
        const nextField = fieldOf(nextBucket);
        if (targetGroup[prevField] !== undefined) {
          targetGroup[prevField] = Math.max(0, Number(targetGroup[prevField] || 0) - 1);
        }
        if (targetGroup[nextField] !== undefined) {
          targetGroup[nextField] = Number(targetGroup[nextField] || 0) + 1;
        }
        const runCnt = Math.max(0, Number(targetGroup.runningCount || 0));
        const waitCnt = Math.max(0, Number(targetGroup.waitingCount || 0));
        targetGroup.runningCount = runCnt;
        targetGroup.waitingCount = waitCnt;
        targetGroup.activeCount = runCnt + waitCnt;
        changed = true;
      }
      if (nextTs > Number(targetGroup.lastActiveMs || 0)) {
        targetGroup.lastActiveMs = nextTs;
        changed = true;
      }
    }
  }
  return changed;
}

export function tagProjectGroupWithDevice(group, deviceMeta, fallbackLastActiveMs = 0) {
  if (!group || typeof group !== "object") return group;
  const devId = String(deviceMeta?.sourceDeviceId || group.sourceDeviceId || "").trim();
  const devName = String(deviceMeta?.sourceDeviceName || group.sourceDeviceName || devId).trim();
  const devType = String(deviceMeta?.sourceDeviceType || group.sourceDeviceType || "monitor").trim();
  const isUngrouped = Boolean(group.isUngrouped || group.key === "__ungrouped__");
  const rawKey = String(group.rawKey !== undefined ? group.rawKey : group.key || "").trim();
  const rawPath = String(group.rawPath !== undefined ? group.rawPath : group.path || "").trim();
  const key = isUngrouped ? "__ungrouped__" : makeDeviceProjectKey(devId, rawKey || rawPath);
  const lastActiveMs =
    parseTimestampMs(group.lastActiveMs) ||
    parseTimestampMs(group.lastActiveAt) ||
    parseTimestampMs(group.updatedAt) ||
    Number(fallbackLastActiveMs || 0);
  const runningCount = Number(group.runningCount || 0);
  const waitingCount = Number(group.waitingCount || 0);
  const activeCount =
    group.activeCount !== undefined ? Number(group.activeCount || 0) : runningCount + waitingCount;
  const rawDecayed = group.decayedCount !== undefined ? Number(group.decayedCount) : NaN;
  const hasDecayedCount = Number.isFinite(rawDecayed) && rawDecayed >= 0;
  return {
    ...group,
    key,
    rawKey: isUngrouped ? "__ungrouped__" : rawKey,
    rawPath: isUngrouped ? "" : rawPath,
    isUngrouped,
    lastActiveMs,
    runningCount,
    waitingCount,
    activeCount,
    ...(hasDecayedCount ? { decayedCount: Math.round(rawDecayed * 10000) / 10000 } : {}),
    sourceDeviceId: isUngrouped ? "" : devId,
    sourceDeviceName: isUngrouped ? "" : devName,
    sourceDeviceType: isUngrouped ? "" : devType,
    sourceDeviceIsSelf: isUngrouped ? false : Boolean(deviceMeta?.isSelf),
  };
}

export function mergeAggregatedDevicePayloads(
  devicePayloads = [],
  { nowMs = Date.now(), hostDeviceId = "", deviceFilterIds = null } = {}
) {
  const filterSet =
    Array.isArray(deviceFilterIds) && deviceFilterIds.length > 0
      ? new Set(deviceFilterIds.map((id) => String(id || "").trim()).filter(Boolean))
      : null;

  const sessionMap = new Map();
  const projectMap = new Map();
  const namedGroupMap = new Map();
  let ungroupedAgg = null;

  const engineCounts = { all: 0 };
  const statusCounts = { all: 0, running: 0, waiting: 0, active: 0, ready: 0, error: 0 };
  let totalCount = 0;
  let filteredTotal = 0;
  let hasMore = false;
  const degradedDevices = [];

  for (const entry of Array.isArray(devicePayloads) ? devicePayloads : []) {
    if (!entry) continue;
    const meta = entry.deviceMeta || {};
    const devId = String(meta.sourceDeviceId || "").trim();
    if (!devId) continue;
    if (filterSet && !filterSet.has(devId)) continue;

    if (entry.ok === false) {
      degradedDevices.push({
        deviceId: devId,
        deviceName: meta.sourceDeviceName || devId,
        code: String(entry.code || (entry.timedOut ? "PEER_TIMEOUT" : "PEER_OFFLINE")),
        message: String(entry.error || ""),
        timedOut: Boolean(entry.timedOut),
      });
      if (!entry.payload) continue;
    }

    const payload = entry.payload || {};
    const rawSessions = Array.isArray(payload.sessions) ? payload.sessions : [];
    const lastActiveByGroupKey = new Map();

    for (const rawSess of rawSessions) {
      if (!rawSess?.id) continue;
      const tagged = tagSessionWithDevice(rawSess, meta);
      sessionMap.set(tagged.compositeId, tagged);
      const ts = parseTimestampMs(tagged.updatedAt);
      const gk = tagged.projectKey || "__ungrouped__";
      if (ts > (lastActiveByGroupKey.get(gk) || 0)) {
        lastActiveByGroupKey.set(gk, ts);
      }
    }

    const rawProjects = Array.isArray(payload.projects) ? payload.projects : [];
    for (const rawProj of rawProjects) {
      if (!rawProj?.path) continue;
      const taggedProj = tagProjectWithDevice(rawProj, meta);
      projectMap.set(taggedProj.projectKey, taggedProj);
    }

    const rawStats = payload.stats && typeof payload.stats === "object" ? payload.stats : null;
    if (rawStats) {
      totalCount += Number(rawStats.totalCount ?? rawSessions.length) || 0;
      filteredTotal += Number(rawStats.filteredTotal ?? rawSessions.length) || 0;
      if (rawStats.engineCounts && typeof rawStats.engineCounts === "object") {
        for (const [k, v] of Object.entries(rawStats.engineCounts)) {
          engineCounts[k] = (engineCounts[k] || 0) + (Number(v) || 0);
        }
      } else {
        engineCounts.all += rawSessions.length;
        for (const s of rawSessions) {
          if (s?.engine) engineCounts[s.engine] = (engineCounts[s.engine] || 0) + 1;
        }
      }
      if (rawStats.statusCounts && typeof rawStats.statusCounts === "object") {
        for (const key of ["all", "running", "waiting", "active", "ready", "error"]) {
          statusCounts[key] += Number(rawStats.statusCounts[key] || 0);
        }
      }
      if (Array.isArray(rawStats.projectGroups)) {
        for (const rawGrp of rawStats.projectGroups) {
          if (!rawGrp) continue;
          const tentativeKey =
            rawGrp.isUngrouped || rawGrp.key === "__ungrouped__"
              ? "__ungrouped__"
              : makeDeviceProjectKey(devId, rawGrp.key || rawGrp.path);
          const taggedGrp = tagProjectGroupWithDevice(
            rawGrp,
            meta,
            lastActiveByGroupKey.get(tentativeKey) || 0
          );
          if (taggedGrp.isUngrouped) {
            if (!ungroupedAgg) {
              ungroupedAgg = { ...taggedGrp };
            } else {
              ungroupedAgg.totalCount = (Number(ungroupedAgg.totalCount) || 0) + (Number(taggedGrp.totalCount) || 0);
              ungroupedAgg.loadedCount = (Number(ungroupedAgg.loadedCount) || 0) + (Number(taggedGrp.loadedCount) || 0);
              ungroupedAgg.runningCount = (Number(ungroupedAgg.runningCount) || 0) + (Number(taggedGrp.runningCount) || 0);
              ungroupedAgg.waitingCount = (Number(ungroupedAgg.waitingCount) || 0) + (Number(taggedGrp.waitingCount) || 0);
              ungroupedAgg.activeCount = (Number(ungroupedAgg.activeCount) || 0) + (Number(taggedGrp.activeCount) || 0);
              ungroupedAgg.lastActiveMs = Math.max(
                Number(ungroupedAgg.lastActiveMs || 0),
                Number(taggedGrp.lastActiveMs || 0)
              );
              if (
                Number.isFinite(Number(ungroupedAgg.decayedCount)) &&
                Number.isFinite(Number(taggedGrp.decayedCount))
              ) {
                ungroupedAgg.decayedCount =
                  Math.round((Number(ungroupedAgg.decayedCount) + Number(taggedGrp.decayedCount)) * 10000) / 10000;
              } else {
                delete ungroupedAgg.decayedCount;
              }
              ungroupedAgg.hasMore = Boolean(ungroupedAgg.hasMore || taggedGrp.hasMore);
            }
          } else {
            namedGroupMap.set(taggedGrp.key, taggedGrp);
          }
        }
      }
    } else {
      totalCount += rawSessions.length;
      filteredTotal += rawSessions.length;
      engineCounts.all += rawSessions.length;
      for (const s of rawSessions) {
        if (s?.engine) engineCounts[s.engine] = (engineCounts[s.engine] || 0) + 1;
      }
    }

    if (payload.hasMore) hasMore = true;
  }

  const sessions = Array.from(sessionMap.values()).sort((a, b) => {
    const tb = parseTimestampMs(b?.updatedAt);
    const ta = parseTimestampMs(a?.updatedAt);
    if (tb !== ta) return tb - ta;
    if (hostDeviceId) {
      const aHost = a?.sourceDeviceId === hostDeviceId ? 1 : 0;
      const bHost = b?.sourceDeviceId === hostDeviceId ? 1 : 0;
      if (bHost !== aHost) return bHost - aHost;
    }
    return String(a?.compositeId || a?.id || "").localeCompare(String(b?.compositeId || b?.id || ""));
  });

  const projectGroups = Array.from(namedGroupMap.values());
  if (ungroupedAgg && (ungroupedAgg.totalCount > 0 || sessions.some((s) => !s.projectKey))) {
    projectGroups.push(ungroupedAgg);
  }
  projectGroups.sort((a, b) => compareProjectGroups(a, b, nowMs));

  const projects = Array.from(projectMap.values()).sort((a, b) => {
    const countDiff = (Number(b?.sessionCount) || 0) - (Number(a?.sessionCount) || 0);
    if (countDiff !== 0) return countDiff;
    if (hostDeviceId) {
      const aHost = a?.sourceDeviceId === hostDeviceId ? 1 : 0;
      const bHost = b?.sourceDeviceId === hostDeviceId ? 1 : 0;
      if (bHost !== aHost) return bHost - aHost;
    }
    return String(a?.name || a?.path || "").localeCompare(String(b?.name || b?.path || ""));
  });

  return {
    sessions,
    projects,
    stats: {
      totalCount,
      filteredTotal,
      engineCounts,
      statusCounts,
      projectGroups,
    },
    hasMore,
    degradedDevices,
  };
}

export async function fetchAggregatedPeerSessions({
  peers = [],
  fetchPeerSessions,
  timeoutMs = PEER_AGGREGATION_TIMEOUT_MS,
  onPeerSettled = null,
} = {}) {
  if (!Array.isArray(peers) || peers.length === 0 || typeof fetchPeerSessions !== "function") {
    return [];
  }
  const safeTimeout = Math.max(250, Number(timeoutMs) || PEER_AGGREGATION_TIMEOUT_MS);

  const tasks = peers.map(async (peer) => {
    const peerId = String(peer?.deviceId || peer?.sourceDeviceId || "").trim();
    if (!peerId) {
      return { peerId: "", ok: false, timedOut: false, code: "PEER_NOT_FOUND", error: "Missing deviceId", payload: null };
    }
    const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        ctl?.abort();
      } catch {}
    }, safeTimeout);

    let result;
    try {
      const res = await fetchPeerSessions(peer, { signal: ctl?.signal || null, timeoutMs: safeTimeout });
      if (res && res.ok) {
        result = {
          peerId,
          peer,
          ok: true,
          timedOut: false,
          code: "",
          error: "",
          notModified: Boolean(res.notModified),
          etag: String(res.etag || ""),
          payload: res.notModified ? null : res.data || res.payload || {},
        };
      } else {
        result = {
          peerId,
          peer,
          ok: false,
          timedOut: false,
          code: String(res?.data?.code || res?.code || (res?.status === 401 ? "PEER_AUTH_FAILED" : "PEER_OFFLINE")),
          error: String(res?.data?.error || res?.error || ""),
          payload: null,
        };
      }
    } catch (err) {
      result = {
        peerId,
        peer,
        ok: false,
        timedOut: Boolean(timedOut || err?.name === "AbortError"),
        code: timedOut ? "PEER_TIMEOUT" : "PEER_OFFLINE",
        error: timedOut ? "Peer request timed out" : String(err?.message || err || ""),
        payload: null,
      };
    } finally {
      clearTimeout(timer);
    }

    if (typeof onPeerSettled === "function") {
      try {
        onPeerSettled(result);
      } catch {}
    }
    return result;
  });

  const settled = await Promise.allSettled(tasks);
  return settled.map((s) =>
    s.status === "fulfilled"
      ? s.value
      : { peerId: "", ok: false, timedOut: false, code: "PEER_ERROR", error: String(s.reason || ""), payload: null }
  );
}
