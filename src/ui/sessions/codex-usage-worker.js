import { parentPort, workerData } from "node:worker_threads";
import { scanCodexUsage } from "./codex-usage-scan.js";

const cache = new Map();
parentPort.on("message", (message) => {
  if (message !== "scan") return;
  try { parentPort.postMessage(scanCodexUsage(workerData.homeDir, workerData.env, { cache })); }
  catch { parentPort.postMessage({ available: false, complete: false }); }
});
