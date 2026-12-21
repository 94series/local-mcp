import { createUsageObserver } from "./usage-observer.js";

export function createCodexUsageObserver({ homeDir, env = process.env, onUpdate = () => {}, refreshIntervalMs = 60_000, retryIntervalMs = 5_000 } = {}) {
  return createUsageObserver({
    workerUrl: new URL("./codex-usage-worker.js", import.meta.url),
    workerData: { homeDir, env: { CODEX_HOME: env.CODEX_HOME || "" } },
    onUpdate,
    refreshIntervalMs,
    retryIntervalMs,
    shouldRetry: (result) => Boolean(result?.available && !result.complete && (result.incompleteFiles > 0 || result.deferredFiles > 0)),
  });
}
