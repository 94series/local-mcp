import { parentPort, workerData } from "node:worker_threads";

import { scanAgentEcosystem } from "../../agents/ecosystem-discovery.js";
import { discoverAgentProjects } from "../../agents/projects.js";
import { scanAccioSessions } from "./accio.js";
import { scanAntigravitySessions } from "./antigravity.js";
import { scanClaudeSessions } from "./claude.js";
import { scanCodexSessions } from "./codex.js";
import { scanCursorSessions } from "./cursor.js";
import { scanDoubaoSessions } from "./doubao.js";
import { scanDshSessions } from "./dsh.js";
import {
  scanClawShellAndDesktopSessions,
  scanCoPawSessions,
  scanMoonClawSessions,
  scanQoderSessions,
} from "./ecosystem.js";
import { scanFactorySessions } from "./factory.js";
import { scanGeminiSessions } from "./gemini.js";
import { scanHermesSessions } from "./hermes.js";
import { scanMiMoSessions } from "./mimo.js";
import { scanOpenClawSessions } from "./openclaw.js";
import { scanOpenCodeSessions } from "./opencode.js";
import { scanWorkBuddySessions } from "./workbuddy.js";
import { scanZCodeSessions } from "./zcode.js";

const engineBreakerState = new Map(); // engine -> { failures, skipRemaining, lastBucket }
const SLOW_ENGINE_THRESHOLD_MS = 2500;

function runEngineScannerWithBreaker(engine, disabledSet, scanFn) {
  if (disabledSet.has(engine)) {
    engineBreakerState.delete(engine);
    return [];
  }
  const st = engineBreakerState.get(engine) || { failures: 0, skipRemaining: 0, lastBucket: [] };
  if (st.skipRemaining > 0) {
    st.skipRemaining -= 1;
    engineBreakerState.set(engine, st);
    return st.lastBucket;
  }
  const t0 = performance.now();
  try {
    const bucket = scanFn() || [];
    const elapsedMs = performance.now() - t0;
    st.lastBucket = bucket;
    if (elapsedMs >= SLOW_ENGINE_THRESHOLD_MS) {
      st.failures = Math.min(st.failures + 1, 3);
      st.skipRemaining = Math.min(4, 1 << (st.failures - 1));
    } else {
      st.failures = 0;
      st.skipRemaining = 0;
    }
    engineBreakerState.set(engine, st);
    return bucket;
  } catch {
    st.failures = Math.min(st.failures + 1, 5);
    st.skipRemaining = Math.min(16, 1 << (st.failures - 1));
    engineBreakerState.set(engine, st);
    return st.lastBucket;
  }
}

function runScan(req = {}) {
  const {
    homeDir = "",
    env = {},
    disabledList = [],
    allowedRoots = [],
    registryDir = "",
    includeProjects = false,
    cachedEcoAgents = null,
  } = req || {};
  const effectiveEnv = { ...process.env, ...(env || {}) };
  const disabledSet = new Set(
    (Array.isArray(disabledList) ? disabledList : [])
      .map((e) => String(e || "").trim().toLowerCase())
      .filter(Boolean)
  );

  const engineBuckets = [
    ["antigravity", runEngineScannerWithBreaker("antigravity", disabledSet, () => scanAntigravitySessions(homeDir, ""))],
    ["codex", runEngineScannerWithBreaker("codex", disabledSet, () => scanCodexSessions(homeDir, ""))],
    ["claude", runEngineScannerWithBreaker("claude", disabledSet, () => scanClaudeSessions(homeDir, ""))],
    ["dsh", runEngineScannerWithBreaker("dsh", disabledSet, () => scanDshSessions(homeDir, ""))],
    ["opencode", runEngineScannerWithBreaker("opencode", disabledSet, () => scanOpenCodeSessions(homeDir, "", { env: effectiveEnv }))],
    ["mimo", runEngineScannerWithBreaker("mimo", disabledSet, () => scanMiMoSessions(homeDir, "", { env: effectiveEnv }))],
    ["zcode", runEngineScannerWithBreaker("zcode", disabledSet, () => scanZCodeSessions(homeDir, ""))],
    ["workbuddy", runEngineScannerWithBreaker("workbuddy", disabledSet, () => scanWorkBuddySessions(homeDir))],
    ["gemini", runEngineScannerWithBreaker("gemini", disabledSet, () => scanGeminiSessions(homeDir))],
    ["doubao", runEngineScannerWithBreaker("doubao", disabledSet, () => scanDoubaoSessions(homeDir, "", { env: effectiveEnv }))],
    ["cursor", runEngineScannerWithBreaker("cursor", disabledSet, () => scanCursorSessions(homeDir, "", { env: effectiveEnv }))],
    ["accio", runEngineScannerWithBreaker("accio", disabledSet, () => scanAccioSessions(homeDir, ""))],
    ["factory-droid", runEngineScannerWithBreaker("factory-droid", disabledSet, () => scanFactorySessions(homeDir, ""))],
    ["hermes", runEngineScannerWithBreaker("hermes", disabledSet, () => scanHermesSessions(homeDir, ""))],
    ["openclaw", runEngineScannerWithBreaker("openclaw", disabledSet, () => scanOpenClawSessions(homeDir, "", { env: effectiveEnv }))],
    ["moonclaw", runEngineScannerWithBreaker("moonclaw", disabledSet, () => scanMoonClawSessions(homeDir, "", { env: effectiveEnv }))],
    ["qoder", runEngineScannerWithBreaker("qoder", disabledSet, () => scanQoderSessions(homeDir, ""))],
    ["copaw", runEngineScannerWithBreaker("copaw", disabledSet, () => scanCoPawSessions(homeDir, ""))],
  ];

  const coveredBucketEngines = new Set(engineBuckets.map(([eng]) => eng));
  let ecoAgents = Array.isArray(cachedEcoAgents) ? cachedEcoAgents : null;
  let sharedEcoScan = null;
  try {
    if (!ecoAgents) {
      sharedEcoScan = scanAgentEcosystem({ home: homeDir, env: effectiveEnv });
      ecoAgents = Array.isArray(sharedEcoScan?.agents)
        ? sharedEcoScan.agents.map((ag) => ({ engine: ag.engine }))
        : [];
    }
    const extraEcoEngines = ecoAgents.filter(
      (ag) => ag?.engine && !coveredBucketEngines.has(ag.engine) && !disabledSet.has(ag.engine)
    );
    if (extraEcoEngines.length > 0 && !sharedEcoScan) {
      sharedEcoScan = scanAgentEcosystem({ home: homeDir, env: effectiveEnv });
    }
    for (const ag of extraEcoEngines) {
      if (coveredBucketEngines.has(ag.engine)) continue;
      coveredBucketEngines.add(ag.engine);
      const list = runEngineScannerWithBreaker(ag.engine, disabledSet, () =>
        scanClawShellAndDesktopSessions(homeDir, ag.engine, { env: effectiveEnv, ecoScan: sharedEcoScan })
      );
      if (list.length > 0) engineBuckets.push([ag.engine, list]);
    }
  } catch {}

  let projectsRaw = null;
  if (includeProjects) {
    try {
      const flatSessions = engineBuckets.flatMap(([, list]) => list);
      projectsRaw = discoverAgentProjects({
        homeDir,
        allowedRoots: Array.isArray(allowedRoots) ? allowedRoots : [],
        sessions: flatSessions,
        registryDir: String(registryDir || ""),
      });
    } catch {
      projectsRaw = null;
    }
  }

  return {
    ok: true,
    engineBuckets,
    ecoAgents: ecoAgents || [],
    projectsRaw,
  };
}

if (workerData?.persistent && parentPort) {
  parentPort.on("message", (msg) => {
    const seq = Number(msg?.seq) || 0;
    try {
      const result = runScan(msg);
      parentPort.postMessage({ seq, ...result });
    } catch (err) {
      try {
        parentPort.postMessage({ seq, ok: false, error: err?.message || String(err) });
      } catch {}
    }
  });
} else {
  try {
    const result = runScan(workerData);
    parentPort?.postMessage(result);
  } catch (err) {
    try {
      parentPort?.postMessage({ ok: false, error: err?.message || String(err) });
    } catch {}
  }
}
