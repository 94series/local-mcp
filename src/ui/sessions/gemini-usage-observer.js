import { createUsageObserver } from "./usage-observer.js";

export function createGeminiUsageObserver({ homeDir, env = process.env, onUpdate = () => {}, refreshIntervalMs = 60_000, retryIntervalMs = 5_000 } = {}) {
  return createUsageObserver({
    workerUrl: new URL("./gemini-usage-worker.js", import.meta.url),
    workerData: { homeDir, env: { GEMINI_HOME: env.GEMINI_HOME || "" } },
    onUpdate,
    refreshIntervalMs,
    retryIntervalMs,
    shouldRetry: (result) => Boolean(result?.available && !result.complete && result.incompleteFiles > 0),
  });
}
