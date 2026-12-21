import { parentPort, workerData } from "node:worker_threads";
import { scanOpenCodeUsage } from "./opencode-usage-db.js";

parentPort.on("message", (message) => {
  if (message !== "scan") return;
  try { parentPort.postMessage(scanOpenCodeUsage(workerData.homeDir, workerData.env)); }
  catch { parentPort.postMessage({ available: false, complete: false }); }
});
