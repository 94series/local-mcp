import { Worker } from "node:worker_threads";

export function createUsageObserver({
  workerUrl,
  workerData,
  onUpdate = () => {},
  refreshIntervalMs = 60_000,
  retryIntervalMs = 5_000,
  isResultValid = (result) => Boolean(result?.available && result.complete),
  shouldRetry = (result) => Boolean(result?.available && (result.incompleteFiles > 0 || (result.files > 0 && result.hasUsage !== false))),
} = {}) {
  let worker = null;
  let snapshot = null;
  let pending = false;
  let closed = false;
  let lastRequested = 0;
  let retryTimer = null;
  let failures = 0;

  function retry() {
    if (closed || retryTimer) return;
    const delay = Math.min(60_000, Math.max(1, Number(retryIntervalMs) || 5000) * (2 ** Math.min(failures, 4)));
    failures += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      lastRequested = 0;
      getSnapshot();
    }, delay);
    retryTimer.unref();
  }

  function getSnapshot() {
    if (closed) return null;
    if (!pending && Date.now() - lastRequested >= refreshIntervalMs) {
      lastRequested = Date.now();
      try {
        if (!worker) {
          worker = new Worker(workerUrl, { workerData });
          worker.unref();
          worker.on("message", (result) => {
            if (closed) return;
            pending = false;
            snapshot = isResultValid(result) ? result : null;
            if (snapshot) failures = 0;
            else if (shouldRetry(result)) retry();
            onUpdate(snapshot);
          });
          worker.on("error", () => {
            pending = false;
            snapshot = null;
            worker = null;
            if (!closed) {
              retry();
              onUpdate(null);
            }
          });
          worker.on("exit", () => {
            pending = false;
            worker = null;
            if (!closed && !retryTimer) {
              snapshot = null;
              retry();
              onUpdate(null);
            }
          });
        }
        pending = true;
        worker.postMessage("scan");
      } catch {
        pending = false;
        snapshot = null;
        retry();
      }
    }
    return snapshot;
  }

  function close() {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    const terminating = worker?.terminate();
    worker = null;
    snapshot = null;
    return terminating;
  }

  return { getSnapshot, close };
}

export function mergeObservedUsageSummary(engine, base, usage, { allowPartialZero = false } = {}) {
  const isComplete = Boolean(usage?.complete);
  const summary = {
    ...(base || { engine, sessionCount: 0, sessionsWithUsage: 0 }),
    totalTokensObserved: isComplete ? Number(usage.totalTokens || 0) : (allowPartialZero ? 0 : null),
    usageCoverage: "retained_local_logs",
  };
  for (const field of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheCreationTokens", "cacheHitRate", "inputTokenSemantics", "requestCount"]) {
    if (isComplete && usage[field] !== undefined) summary[field] = usage[field];
    else delete summary[field];
  }
  if (isComplete && !summary.latestModel && usage.latestModel) summary.latestModel = usage.latestModel;
  if (isComplete && !summary.latestContextTokens && usage.latestContextTokens > 0) summary.latestContextTokens = usage.latestContextTokens;
  if (isComplete && !summary.latestUpdatedAt && usage.latestUpdatedAt) summary.latestUpdatedAt = usage.latestUpdatedAt;
  return summary;
}
