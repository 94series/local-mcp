import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { decompressZstdSync, splitZstdFrames } from "../../core/zstd-utils.js";

function count(value) {
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, 0xffffffff) : 0;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function collectDshUsage(entries, { includeRequests = false } = {}) {
  const seen = new Set();
  const bySession = Object.create(null);
  const requests = includeRequests ? new Map() : null;
  const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, totalTokens: 0, requestCount: 0, inputTokenSemantics: 2 };
  for (const entry of entries || []) {
    const event = entry?.event;
    const data = event?.data;
    if (!data || !Number.isSafeInteger(event.time) || !["assistant/message", "compaction/summary"].includes(event.type)) continue;
    const usage = data.usage;
    if (!usage || typeof usage !== "object") continue;
    const values = {
      inputTokens: count(usage.inputTokens),
      outputTokens: count(usage.outputTokens),
      cacheReadTokens: count(usage.cacheReadTokens),
      cacheCreationTokens: count(usage.cacheWriteTokens),
    };
    values.totalTokens = values.inputTokens + values.outputTokens + values.cacheReadTokens + values.cacheCreationTokens;
    if (!values.totalTokens) continue;
    const compaction = event.type === "compaction/summary";
    const id = compaction ? data.compactionId : data.message?.id;
    if (compaction && (typeof id !== "string" || !id)) continue;
    const key = compaction ? `compaction:${id}` : typeof id === "string" && id ? `message:${id}` : `content:${canonical(event)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (requests && typeof id === "string" && id) {
      requests.set(compaction ? `dsh:compaction:${id}` : `dsh:${id}`, { ...values, sessionId: String(entry.sessionId || "") });
    }
    const sessionId = String(entry.sessionId || "");
    const session = bySession[sessionId] ||= { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, totalTokens: 0, requestCount: 0, inputTokenSemantics: 2, usageVersion: 2, usageSource: "dsh-full-scan" };
    for (const field of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheCreationTokens", "totalTokens"]) {
      totals[field] += values[field];
      session[field] += values[field];
    }
    totals.requestCount++;
    session.requestCount++;
  }
  for (const session of Object.values(bySession)) {
    const input = session.inputTokens + session.cacheReadTokens + session.cacheCreationTokens;
    session.cacheHitRate = input ? session.cacheReadTokens / input : null;
  }
  const denominator = totals.inputTokens + totals.cacheReadTokens + totals.cacheCreationTokens;
  return { ...totals, cacheHitRate: denominator ? totals.cacheReadTokens / denominator : null, bySession, ...(requests ? { requests } : {}) };
}

export function scanDshUsage(homeDir, env = {}, options = {}) {
  const root = path.join(env.DSH_HOME || path.join(homeDir, ".dsh"), "sessions");
  const status = { available: existsSync(root), complete: true, files: 0, incompleteFiles: 0, scannedFiles: 0, reusedFiles: 0 };
  const cache = options.cache instanceof Map ? options.cache : null;
  const activeFiles = new Set();
  const observed = new Map();
  const incomplete = new Set();
  const pathSignature = (stat) => `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  const markIncomplete = (filePath) => {
    status.complete = false;
    incomplete.add(filePath);
    status.incompleteFiles = incomplete.size;
  };
  function* entries() {
    if (!status.available) return;
    try {
      observed.set(root, pathSignature(statSync(root)));
      for (const project of readdirSync(root, { withFileTypes: true })) {
        if (project.isSymbolicLink()) { status.complete = false; continue; }
        if (!project.isDirectory()) continue;
        const projectDir = path.join(root, project.name);
        observed.set(projectDir, pathSignature(statSync(projectDir)));
        for (const session of readdirSync(projectDir, { withFileTypes: true })) {
          if (session.isSymbolicLink()) { status.complete = false; continue; }
          if (!session.isDirectory()) continue;
          const sessionDir = path.join(projectDir, session.name);
          observed.set(sessionDir, pathSignature(statSync(sessionDir)));
          for (const file of readdirSync(sessionDir, { withFileTypes: true })) {
            if (file.isSymbolicLink() && /^session\..*\.jsonl(?:\.zstd)?$/.test(file.name)) { status.complete = false; continue; }
            if (!file.isFile() || !/^session\..*\.jsonl(?:\.zstd)?$/.test(file.name)) continue;
            status.files++;
            const filePath = path.join(sessionDir, file.name);
            activeFiles.add(filePath);
            try {
              const before = statSync(filePath);
              const signature = pathSignature(before);
              observed.set(filePath, signature);
              const cached = cache?.get(filePath);
              if (cached?.signature === signature) {
                const after = statSync(filePath);
                if (pathSignature(after) !== signature) {
                  markIncomplete(filePath);
                  cache.delete(filePath);
                }
                status.reusedFiles++;
                for (const event of cached.events) yield { sessionId: session.name, event };
                continue;
              }
              status.scannedFiles++;
              const raw = readFileSync(filePath);
              const after = statSync(filePath);
              if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
                markIncomplete(filePath);
              }
              let text;
              if (file.name.endsWith(".zstd")) {
                const frames = splitZstdFrames(raw);
                if (!frames.length || frames.at(-1)[1] !== raw.length) {
                  markIncomplete(filePath);
                }
                text = decompressZstdSync(raw).toString("utf8");
              } else {
                text = raw.toString("utf8");
              }
              const lines = text.split("\n");
              if (lines.at(-1)) {
                markIncomplete(filePath);
                lines.pop();
              }
              const parsed = [];
              for (const line of lines) {
                if (!line.trim()) continue;
                try {
                  const event = JSON.parse(line);
                  if (event?.type === "assistant/message" && typeof event.data?.message?.id === "string" && event.data.message.id) {
                    parsed.push({ type: event.type, time: event.time, data: { message: { id: event.data.message.id }, usage: event.data.usage } });
                  } else if (event?.type === "compaction/summary") {
                    parsed.push({ type: event.type, time: event.time, data: { compactionId: event.data?.compactionId, usage: event.data?.usage } });
                  } else if (event?.type === "assistant/message") parsed.push(event);
                } catch {}
              }
              if (cache) {
                if (incomplete.has(filePath)) cache.delete(filePath);
                else cache.set(filePath, { signature, events: parsed });
              }
              for (const event of parsed) yield { sessionId: session.name, event };
            } catch {
              markIncomplete(filePath);
              cache?.delete(filePath);
            }
          }
        }
      }
    } catch { status.complete = false; }
  }
  const usage = collectDshUsage(entries(), options);
  for (const [target, signature] of observed) {
    try {
      if (pathSignature(statSync(target)) !== signature) {
        status.complete = false;
        if (activeFiles.has(target)) markIncomplete(target);
        cache?.delete(target);
      }
    } catch {
      status.complete = false;
      if (activeFiles.has(target)) markIncomplete(target);
      cache?.delete(target);
    }
  }
  if (cache && status.complete) for (const key of cache.keys()) if (!activeFiles.has(key)) cache.delete(key);
  const hasUsage = usage.requestCount > 0;
  return status.available && status.complete && hasUsage
    ? { ...usage, ...status }
    : { totalTokens: null, partialUsage: usage, ...status, complete: false, hasUsage };
}

export function mergeDshUsageSummary(base, usage) {
  const summary = {
    ...(base || { engine: "dsh", sessionCount: 0, sessionsWithUsage: 0 }),
    totalTokensObserved: usage?.complete ? Number(usage.totalTokens || 0) : null,
    usageCoverage: "retained_local_logs",
  };
  for (const field of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheCreationTokens", "cacheHitRate", "inputTokenSemantics", "requestCount"]) {
    if (usage?.complete) summary[field] = usage[field];
    else delete summary[field];
  }
  return summary;
}
