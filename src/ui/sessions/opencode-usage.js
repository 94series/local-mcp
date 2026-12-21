function count(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export function aggregateOpenCodeUsage(rows, { includeRequests = false } = {}) {
  const latest = new Map();
  for (const row of rows || []) {
    if (!row?.id || !row?.session_id) continue;
    if (row.source === "v2" && row.type !== "assistant" && row.type !== "compaction") continue;
    const key = JSON.stringify([String(row.session_id), String(row.id)]);
    const previous = latest.get(key);
    const newer = Number(row.time_updated || 0) > Number(previous?.time_updated || 0);
    const v2Tie = Number(row.time_updated || 0) === Number(previous?.time_updated || 0) && row.source === "v2" && previous?.source !== "v2";
    if (!previous || newer || v2Tie) latest.set(key, row);
  }

  const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, totalTokens: 0, inputTokenSemantics: 2, requestCount: 0 };
  const bySession = Object.create(null);
  const byProvider = Object.create(null);
  const requests = includeRequests ? new Map() : null;
  let latestContextTokens = 0;
  let latestModel = "";
  let latestUpdatedAt = "";
  let latestTime = -1;
  for (const row of latest.values()) {
    let data = row.data;
    if (typeof data === "string") {
      try { data = JSON.parse(data); } catch { continue; }
    }
    if (!data || typeof data !== "object" || !data.tokens) continue;
    if (row.source === "v2") {
      if (row.type !== "assistant" && row.type !== "compaction") continue;
    } else if (data.role !== "assistant") continue;
    const complete = row.type === "compaction" && row.source === "v2"
      ? data.status === "completed" || data.status === "failed"
      : Boolean(data.time && typeof data.time === "object" && Object.hasOwn(data.time, "completed"));
    if (!complete) continue;
    const usage = {
      inputTokens: count(data.tokens.input),
      outputTokens: count(data.tokens.output) + count(data.tokens.reasoning),
      cacheReadTokens: count(data.tokens.cache?.read),
      cacheCreationTokens: count(data.tokens.cache?.write),
    };
    usage.totalTokens = usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheCreationTokens;
    if (!usage.totalTokens) continue;
    if (requests) requests.set(`opencode_session:${row.session_id}:${row.id}`, { ...usage });
    const session = bySession[row.session_id] ||= {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalTokens: 0,
      requestCount: 0,
      inputTokenSemantics: 2,
      usageVersion: 2,
      usageSource: "opencode-full-scan",
    };
    const providerId = String(data.providerID || data.model?.providerID || data.provider?.id || "").trim();
    const modelId = String(data.modelID || data.model?.modelID || data.model?.id || "").trim();
    const provider = providerId ? byProvider[providerId] ||= { totalTokens: 0, calls: 0, latestModel: "" } : null;
    for (const field of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheCreationTokens", "totalTokens"]) {
      totals[field] += usage[field];
      session[field] += usage[field];
    }
    totals.requestCount++;
    session.requestCount++;
    const time = Number(data.time?.created || row.time_created || 0);
    if (provider) {
      provider.totalTokens += usage.totalTokens;
      provider.calls++;
      if (modelId && (!provider.latestModel || time >= (provider._latestTime || 0))) {
        provider.latestModel = modelId;
        provider._latestTime = time;
      }
    }
    if (time > latestTime) {
      latestTime = time;
      latestContextTokens = usage.inputTokens + usage.cacheReadTokens + usage.cacheCreationTokens;
      if (modelId) latestModel = modelId;
      if (time > 0) {
        try { latestUpdatedAt = new Date(time).toISOString(); } catch {}
      }
    }
  }
  for (const p of Object.values(byProvider)) delete p._latestTime;
  for (const session of Object.values(bySession)) {
    const input = session.inputTokens + session.cacheReadTokens + session.cacheCreationTokens;
    session.cacheHitRate = input ? session.cacheReadTokens / input : null;
  }
  const denominator = totals.inputTokens + totals.cacheReadTokens + totals.cacheCreationTokens;
  return {
    ...totals,
    latestContextTokens,
    latestModel,
    latestUpdatedAt,
    cacheHitRate: denominator ? totals.cacheReadTokens / denominator : null,
    bySession,
    byProvider,
    ...(requests ? { requests } : {}),
  };
}
