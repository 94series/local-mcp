import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

function count(value) {
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, 0xffffffff) : 0;
}

function statSignature(stat) {
  return `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

export function collectClaudeUsage(entries, { includeRequests = false } = {}) {
  const messages = new Map();
  for (const entry of entries || []) {
    const event = entry?.event;
    const message = event?.message;
    const id = message?.id;
    const usage = message?.usage;
    if (event?.type !== "assistant" || typeof id !== "string" || !id || !usage || typeof usage !== "object") continue;
    const cacheCreation = count(usage.cache_creation_input_tokens) ||
      (count(usage.cache_creation?.ephemeral_5m_input_tokens) + count(usage.cache_creation?.ephemeral_1h_input_tokens));
    const current = {
      sessionId: String(entry.sessionId || event.sessionId || ""),
      inputTokens: count(usage.input_tokens),
      outputTokens: count(usage.output_tokens),
      cacheReadTokens: count(usage.cache_read_input_tokens),
      cacheCreationTokens: cacheCreation,
      completed: message.stop_reason != null,
    };
    const existing = messages.get(id);
    if (!existing || (current.completed && !existing.completed) ||
      (current.completed === existing.completed && current.outputTokens > existing.outputTokens)) {
      messages.set(id, current);
    }
  }
  const bySession = Object.create(null);
  const requests = includeRequests ? new Map() : null;
  const result = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, totalTokens: 0, requestCount: 0, inputTokenSemantics: 2 };
  for (const [id, item] of messages) {
    const total = item.inputTokens + item.outputTokens + item.cacheReadTokens + item.cacheCreationTokens;
    if (!total) continue;
    if (requests) requests.set(`session:${id}`, { ...item, totalTokens: total });
    const session = bySession[item.sessionId] ||= {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalTokens: 0,
      requestCount: 0,
      inputTokenSemantics: 2,
      usageVersion: 2,
      usageSource: "claude-full-scan",
    };
    for (const field of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheCreationTokens"]) {
      result[field] += item[field];
      session[field] += item[field];
    }
    result.totalTokens += total;
    result.requestCount++;
    session.totalTokens += total;
    session.requestCount++;
  }
  for (const session of Object.values(bySession)) {
    const input = session.inputTokens + session.cacheReadTokens + session.cacheCreationTokens;
    session.cacheHitRate = input ? session.cacheReadTokens / input : null;
  }
  const denominator = result.inputTokens + result.cacheReadTokens + result.cacheCreationTokens;
  return { ...result, cacheHitRate: denominator ? result.cacheReadTokens / denominator : null, bySession, ...(requests ? { requests } : {}) };
}

export function scanClaudeUsage(homeDir, env = {}, options = {}) {
  const root = path.join(env.CLAUDE_CONFIG_DIR || path.join(homeDir, ".claude"), "projects");
  const status = { available: existsSync(root), complete: true, files: 0, incompleteFiles: 0, scannedFiles: 0, reusedFiles: 0 };
  const cache = options.cache instanceof Map ? options.cache : null;
  const activeFiles = new Set();
  const observed = new Map();
  const incompleteSet = new Set();
  const markIncomplete = (filePath) => {
    status.complete = false;
    incompleteSet.add(filePath);
    status.incompleteFiles = incompleteSet.size;
  };
  function* entries(dir) {
    let children;
    try {
      observed.set(dir, statSignature(statSync(dir)));
      children = readdirSync(dir, { withFileTypes: true });
    } catch { status.complete = false; return; }
    for (const child of children) {
      const target = path.join(dir, child.name);
      if (child.isSymbolicLink()) { status.complete = false; continue; }
      if (child.isDirectory()) { yield* entries(target); continue; }
      if (!child.isFile() || !child.name.endsWith(".jsonl")) continue;
      status.files++;
      activeFiles.add(target);
      try {
        const before = statSync(target);
        const signature = statSignature(before);
        observed.set(target, signature);
        const cached = cache?.get(target);
        if (cached?.signature === signature) {
          const after = statSync(target);
          if (statSignature(after) !== signature) {
            markIncomplete(target);
            cache.delete(target);
          }
          status.reusedFiles++;
          for (const item of cached.entries) yield item;
          continue;
        }
        status.scannedFiles++;
        const text = readFileSync(target, "utf8");
        const after = statSync(target);
        let fileIncomplete = statSignature(before) !== statSignature(after);
        const lines = text.split("\n");
        if (lines.at(-1)) { fileIncomplete = true; lines.pop(); }
        if (fileIncomplete) markIncomplete(target);
        let sessionId = "";
        const parsed = [];
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const event = JSON.parse(line);
            if (!sessionId && typeof event.sessionId === "string") sessionId = event.sessionId;
            if (event?.type === "assistant" && typeof event.message?.id === "string" && event.message.id && event.message.usage) {
              parsed.push({
                sessionId,
                event: {
                  type: event.type,
                  sessionId: event.sessionId,
                  message: {
                    id: event.message.id,
                    stop_reason: event.message.stop_reason,
                    usage: event.message.usage,
                  },
                },
              });
            }
          } catch {}
        }
        if (cache) {
          if (fileIncomplete) cache.delete(target);
          else cache.set(target, { signature, entries: parsed });
        }
        for (const item of parsed) yield item;
      } catch {
        markIncomplete(target);
        cache?.delete(target);
      }
    }
  }
  const usage = collectClaudeUsage(status.available ? entries(root) : [], options);
  for (const [target, signature] of observed) {
    try {
      if (statSignature(statSync(target)) !== signature) {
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
  if (cache && status.complete) {
    for (const key of cache.keys()) {
      if (!activeFiles.has(key)) cache.delete(key);
    }
  }
  const hasUsage = usage.requestCount > 0;
  return status.available && status.complete && hasUsage
    ? { ...usage, ...status, hasUsage }
    : { totalTokens: null, partialUsage: usage, ...status, complete: false, hasUsage };
}
