import { parentPort, workerData } from "node:worker_threads";

import { scanAntigravityUsage } from "./antigravity-usage.js";

const fileCache = new Map();
parentPort.on("message", (message) => {
  if (message !== "scan") return;
  try {
    const result = scanAntigravityUsage(workerData.homeDir, fileCache, workerData.env);
    parentPort.postMessage({ ...result, errors: result.errors.length });
  } catch {
    parentPort.postMessage({ complete: false, errors: 1 });
  }
});
