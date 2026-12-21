import { createUsageObserver } from "./usage-observer.js";

export function createClaudeUsageObserver({ homeDir, env = process.env, onUpdate = () => {}, refreshIntervalMs = 60_000, retryIntervalMs = 5_000 } = {}) {
  return createUsageObserver({
    workerUrl: new URL("./claude-usage-worker.js", import.meta.url),
    workerData: { homeDir, env: { CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR || "" } },
    onUpdate,
    refreshIntervalMs,
    retryIntervalMs,
    shouldRetry: (result) => Boolean(result?.available && (result.incompleteFiles > 0 || (result.files > 0 && result.hasUsage !== false))),
  });
}
