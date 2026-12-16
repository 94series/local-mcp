import fs from "node:fs";

export const logLimit = 5 * 1024 * 1024;

const trackedSizes = new Map();
const MAX_TRACKED_LOG_FILES = 64;

function size(file) {
  return fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
}

function getTrackedEntry(file) {
  let entry = trackedSizes.get(file);
  if (!entry) {
    entry = { bytes: size(file), writesSinceStat: 0 };
    if (trackedSizes.size >= MAX_TRACKED_LOG_FILES) {
      const oldest = trackedSizes.keys().next().value;
      if (oldest !== undefined) trackedSizes.delete(oldest);
    }
    trackedSizes.set(file, entry);
  }
  return entry;
}

export function boundExistingLog(file) {
  const curSize = size(file);
  if (curSize > logLimit) {
    fs.truncateSync(file, logLimit);
    fs.renameSync(file, file + ".1");
  } else if (size(file + ".1") > logLimit) {
    fs.truncateSync(file + ".1", logLimit);
  }
}

export function appendLog(file, data, { wholeRecord = false } = {}) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (wholeRecord && bytes.length > logLimit) return;
  let curSize = size(file);
  if (curSize > logLimit) {
    fs.truncateSync(file, logLimit);
    fs.renameSync(file, file + ".1");
    curSize = 0;
  }
  for (let offset = 0; offset < bytes.length; offset += logLimit) {
    const chunk = bytes.subarray(offset, offset + logLimit);
    if (curSize + chunk.length > logLimit) {
      if (curSize > logLimit) {
        fs.truncateSync(file, logLimit);
      }
      fs.renameSync(file, file + ".1");
      curSize = 0;
    }
    fs.appendFileSync(file, chunk, { mode: 0o600 });
    curSize += chunk.length;
  }
}

export function redirectDaemonLog(file) {
  boundExistingLog(file);
  for (const stream of [process.stdout, process.stderr]) {
    stream.write = (chunk, encoding, callback) => {
      if (typeof encoding === "function") callback = encoding;
      appendLog(file, typeof chunk === "string" ? Buffer.from(chunk, typeof encoding === "string" ? encoding : "utf8") : chunk);
      if (callback) process.nextTick(callback);
      return true;
    };
  }
}
