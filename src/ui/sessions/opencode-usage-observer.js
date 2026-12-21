import { createUsageObserver } from "./usage-observer.js";

export function createOpenCodeUsageObserver({ homeDir, env = process.env, onUpdate = () => {}, refreshIntervalMs = 60_000, retryIntervalMs = 5_000 } = {}) {
  return createUsageObserver({
    workerUrl: new URL("./opencode-usage-worker.js", import.meta.url),
    workerData: {
      homeDir,
      env: {
        OPENCODE_DB: env.OPENCODE_DB || "",
        XDG_DATA_HOME: env.XDG_DATA_HOME || "",
        LOCALAPPDATA: env.LOCALAPPDATA || "",
        APPDATA: env.APPDATA || "",
        LOCAL_MCP_HOST_APP_DIRS: env.LOCAL_MCP_HOST_APP_DIRS || "",
      },
    },
    onUpdate,
    refreshIntervalMs,
    retryIntervalMs,
    shouldRetry: (result) => Boolean(result?.available && !result.complete && result.changedDuringRead),
  });
}
