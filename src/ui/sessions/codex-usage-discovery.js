import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { buildCodexRolloutIndex } from "./codex-usage-accumulator.js";

export function discoverCodexUsageFiles(homeDir, env = {}) {
  const root = env.CODEX_HOME || path.join(homeDir, ".codex");
  const sessions = path.join(root, "sessions");
  const archives = path.join(root, "archived_sessions");
  const status = { available: existsSync(sessions) || existsSync(archives), complete: true };
  const files = [];
  function walk(dir, depth, maxDepth) {
    if (!existsSync(dir)) return;
    let children;
    try { children = readdirSync(dir, { withFileTypes: true }); }
    catch { status.complete = false; return; }
    for (const child of children) {
      const target = path.join(dir, child.name);
      if (child.isSymbolicLink()) { status.complete = false; continue; }
      if (child.isDirectory()) {
        if (depth < maxDepth) walk(target, depth + 1, maxDepth);
        else status.complete = false;
      } else if (child.isFile() && /\.jsonl(?:\.zst)?$/i.test(child.name)) files.push(target);
    }
  }
  walk(sessions, 0, 3);
  walk(archives, 0, 0);
  return { ...status, ...buildCodexRolloutIndex(files) };
}
