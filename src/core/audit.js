import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { appendLog, boundExistingLog } from "./bounded-log.js";

function readTailLines(filePath, maxBytes = 128 * 1024) {
  if (!existsSync(filePath)) return [];
  const st = statSync(filePath);
  if (!st.isFile() || st.size === 0) return [];
  let text = "";
  if (st.size <= maxBytes) {
    text = readFileSync(filePath, "utf8");
  } else {
    let fd = -1;
    try {
      fd = openSync(filePath, "r");
      const buf = Buffer.allocUnsafe(maxBytes);
      const readBytes = readSync(fd, buf, 0, maxBytes, st.size - maxBytes);
      text = buf.subarray(0, readBytes).toString("utf8");
      const nl = text.indexOf("\n");
      if (nl >= 0) text = text.slice(nl + 1);
    } finally {
      if (fd >= 0) {
        try { closeSync(fd); } catch {}
      }
    }
  }
  return text.trim().split(/\r?\n/).filter(Boolean);
}

function auditFields({ time, tool, ok, authKind, durationMs, caller }) {
  return { time, tool, ok, authKind, durationMs, ...(caller ? { caller } : {}) };
}

export function createAuditLogger({ auditDir, maxMemoryEvents = 200 }) {
  const actionsFile = path.join(auditDir, "actions.jsonl");
  const memoryEvents = [];
  const sseClients = new Set();

  mkdirSync(auditDir, { recursive: true });
  boundExistingLog(actionsFile);

  if (existsSync(actionsFile) || existsSync(actionsFile + ".1")) {
    try {
      const tailBudget = Math.max(64 * 1024, maxMemoryEvents * 512);
      const primaryLines = readTailLines(actionsFile, tailBudget);
      const lines =
        primaryLines.length >= maxMemoryEvents
          ? primaryLines
          : [...readTailLines(actionsFile + ".1", tailBudget), ...primaryLines];
      for (const line of lines.slice(-maxMemoryEvents)) {
        try {
          memoryEvents.push(auditFields(JSON.parse(line)));
        } catch {}
      }
    } catch {}
  }

  function pushToMemory(record) {
    memoryEvents.push(record);
    if (memoryEvents.length > maxMemoryEvents) {
      memoryEvents.splice(0, memoryEvents.length - maxMemoryEvents);
    }
    if (sseClients.size > 0) {
      const payload = `data: ${JSON.stringify(record)}\n\n`;
      for (const res of sseClients) {
        try {
          res.write(payload);
        } catch {
          sseClients.delete(res);
        }
      }
    }
  }

  let lastAuditWriteErrAt = 0;

  async function record(entry) {
    const safeEntry = auditFields({
      time: new Date().toISOString(),
      ...entry,
    });
    try {
      appendLog(actionsFile, `${JSON.stringify(safeEntry)}\n`, { wholeRecord: true });
    } catch (err) {
      const now = Date.now();
      if (now - lastAuditWriteErrAt > 30000) {
        lastAuditWriteErrAt = now;
        console.error("[local-mcp] Failed to write audit log:", err instanceof Error ? err.message : String(err));
      }
    }
    pushToMemory(safeEntry);
  }

  function addSseClient(res) {
    sseClients.add(res);
  }

  function removeSseClient(res) {
    sseClients.delete(res);
  }

  function recent(limit = 100) {
    return memoryEvents.slice(-Math.max(1, limit));
  }

  return {
    record,
    addSseClient,
    removeSseClient,
    recent,
  };
}
