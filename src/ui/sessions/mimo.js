import { buildMiMoLocationEnv, discoverMiMoLocations } from "../../agents/embedded-runtimes.js";
import { createOpenCodeSessionBackend } from "./opencode.js";

const mimoBackend = createOpenCodeSessionBackend({
  engine: "mimo",
  label: "MiMo",
  metaKey: "_mimoMeta",
  defaultRelDir: "mimocode",
  discoverLocations: discoverMiMoLocations,
  buildLocationEnv: buildMiMoLocationEnv,
  buildLocationCacheKey: (homeDir, env) =>
    `mimo|${homeDir}|${env?.MIMOCODE_DB || ""}|${env?.MIMOCODE_HOME || ""}|${env?.XDG_DATA_HOME || ""}|${env?.XDG_CONFIG_HOME || ""}`,
});

export function loadMiMoSessionDetail(homeDir, sessionId, existingMeta = null, opts = {}) {
  return mimoBackend.loadSessionDetail(homeDir, sessionId, existingMeta, opts);
}

export function scanMiMoSessions(homeDir, detailTargetId = "", opts = {}) {
  return mimoBackend.scanSessions(homeDir, detailTargetId, opts);
}

export function scanMiMoSessionIds(homeDir, maxItems, opts = {}) {
  return mimoBackend.scanSessionIds(homeDir, maxItems, opts);
}

export function findMiMoSessionContext(homeDir, sessionId, opts = {}) {
  return mimoBackend.findSessionContext(homeDir, sessionId, opts);
}
