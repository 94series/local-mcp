import { createUsageObserver } from "./usage-observer.js";

export function createDshUsageObserver({ homeDir, env = process.env, onUpdate = () => {}, refreshIntervalMs = 60_000, retryIntervalMs = 5_000 } = {}) {
  return createUsageObserver({
    workerUrl: new URL("./dsh-usage-worker.js", import.meta.url),
    workerData: { homeDir, env: { DSH_HOME: env.DSH_HOME || "" } },
    onUpdate,
    refreshIntervalMs,
    retryIntervalMs,
  });
}
