import { readFileSync, statSync } from "node:fs";
import { decompressZstdSync, splitZstdFrames } from "../../core/zstd-utils.js";
import { createCodexUsageAccumulator } from "./codex-usage-accumulator.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function statSignature(stat) {
  return `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

export function readCodexUsageFile(filePath, options = {}) {
  const acc = createCodexUsageAccumulator(options);
  const result = { complete: true, reason: "", metadata: null, events: [], tokenEvents: [], highWater: null, needsProvenance: false, fileSignature: "" };
  try {
    const before = statSync(filePath);
    result.fileSignature = statSignature(before);
    const raw = readFileSync(filePath);
    const after = statSync(filePath);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      result.complete = false;
      result.reason = "file_changed_during_scan";
    }
    let text;
    if (/\.zst$/i.test(filePath)) {
      const frames = splitZstdFrames(raw);
      if (!frames.length || frames.at(-1)[1] !== raw.length) {
        result.complete = false;
        result.reason ||= "incomplete_zstd_frame";
      }
      text = decompressZstdSync(raw).toString("utf8");
    } else text = raw.toString("utf8");
    const lines = text.split("\n");
    if (lines.at(-1)) {
      result.complete = false;
      result.reason ||= "incomplete_line";
      lines.pop();
    }
    for (const line of lines) {
      if (!line.trim()) continue;
      try { acc.process(JSON.parse(line)); }
      catch { result.complete = false; result.reason ||= "invalid_line"; }
    }
    result.metadata = acc.getMetadata();
    result.events = acc.getEvents();
    result.tokenEvents = acc.getTokenEvents();
    result.highWater = acc.getHighWater();
    if (!UUID_RE.test(result.metadata?.id || "") || result.metadata.parentConflict || (result.metadata.parentId && !UUID_RE.test(result.metadata.parentId))) {
      result.complete = false;
      result.reason ||= "invalid_session_metadata";
    }
    if (!acc.isComplete() || acc.hasPendingUsage()) {
      result.complete = false;
      result.reason ||= "unresolved_usage";
    }
    result.needsProvenance = Boolean(options.continuation || result.metadata?.isSubagent || result.metadata?.parentId || result.metadata?.hasHistoryBase || result.metadata?.forkOrdinal != null);
    if (result.needsProvenance) {
      result.complete = false;
      result.reason ||= "provenance_required";
    }
  } catch {
    result.complete = false;
    result.reason ||= "read_error";
  }
  return result;
}
