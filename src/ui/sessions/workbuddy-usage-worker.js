import { parentPort, workerData } from "node:worker_threads";
import { scanWorkBuddyUsage } from "./workbuddy-usage.js";

const cache = new Map();
parentPort.on("message", (message) => {
  if (message !== "scan") return;
  try { parentPort.postMessage(scanWorkBuddyUsage(workerData.homeDir, workerData.env, { cache })); }
  catch { parentPort.postMessage({ available: false, complete: false }); }
});
