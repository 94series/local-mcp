// Copyright (c) 2026 Lovecast Inc. — Adapted from stablyai/orca (MIT License).
// See THIRD_PARTY_NOTICES.md for the full license text.
//
// Isolated git worktree worker management for Bot coding tasks.
// Code changes run in their own git worktree & branch so the user's checkout stays untouched,
// and PR links report back to the Bot.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export function normalizeWorkerSlug(raw) {
  const slug = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (!slug || !SLUG_RE.test(slug)) throw new Error("Invalid worker slug");
  return slug;
}

export function safePrUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    if (u.username || u.password) return "";
    return u.href.slice(0, 500);
  } catch {
    return "";
  }
}

export function createBotWorkerRegistry({ db, dataDir, now = () => Date.now(), runGit = null }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_workers (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      slug TEXT NOT NULL,
      branch TEXT NOT NULL,
      repo_path TEXT NOT NULL,
      worktree_path TEXT NOT NULL,
      session_key TEXT NOT NULL DEFAULT '',
      task_prompt TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'created',
      pr_url TEXT NOT NULL DEFAULT '',
      pr_number INTEGER,
      pr_state TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_workers_bot ON bot_workers(bot_id, updated_at DESC);
  `);

  const execGit =
    typeof runGit === "function"
      ? runGit
      : (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true });

  function mapRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      botId: row.bot_id,
      slug: row.slug,
      branch: row.branch,
      repoPath: row.repo_path,
      worktreePath: row.worktree_path,
      sessionKey: row.session_key,
      taskPrompt: row.task_prompt,
      status: row.status,
      prUrl: row.pr_url,
      prNumber: row.pr_number ?? null,
      prState: row.pr_state,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function list(botId) {
    return db.prepare("SELECT * FROM bot_workers WHERE bot_id = ? ORDER BY updated_at DESC, rowid DESC").all(botId).map(mapRow);
  }

  function get(botId, workerId) {
    return mapRow(db.prepare("SELECT * FROM bot_workers WHERE bot_id = ? AND id = ?").get(botId, workerId));
  }

  function create({ botId, repoPath, slug, taskPrompt = "", baseRef = "HEAD", sessionKey = "" }) {
    const cleanRepo = String(repoPath || "").trim();
    if (!cleanRepo || !existsSync(cleanRepo)) throw new Error("Repository path does not exist");
    const cleanBaseRef = String(baseRef || "HEAD").trim();
    if (!cleanBaseRef || cleanBaseRef.startsWith("-") || !/^[A-Za-z0-9._/~^@-]{1,128}$/.test(cleanBaseRef)) {
      throw new Error("Invalid git base ref");
    }
    const cleanSlug = normalizeWorkerSlug(slug);
    const id = `wrk_${randomUUID().slice(0, 12)}`;
    const branch = `bot/${botId.slice(0, 16)}/${cleanSlug}-${id.slice(-4)}`;
    const wtRoot = path.join(dataDir, "worktrees", botId);
    mkdirSync(wtRoot, { recursive: true });
    const worktreePath = path.join(wtRoot, `${cleanSlug}-${id.slice(-4)}`);
    // Verify repoPath is a git repository first
    execGit(["rev-parse", "--is-inside-work-tree"], cleanRepo);
    execGit(["worktree", "add", "-b", branch, "--", worktreePath, cleanBaseRef], cleanRepo);
    const ts = now();
    db.prepare(
      `INSERT INTO bot_workers (id, bot_id, slug, branch, repo_path, worktree_path, session_key, task_prompt, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'created', ?, ?)`
    ).run(id, botId, cleanSlug, branch, path.resolve(cleanRepo), worktreePath, String(sessionKey || ""), String(taskPrompt || "").slice(0, 8000), ts, ts);
    return get(botId, id);
  }

  function update(botId, workerId, patch = {}) {
    const cur = get(botId, workerId);
    if (!cur) throw new Error("Worker not found");
    const allowedStatuses = new Set(["created", "running", "needs-you", "pr-open", "done", "failed", "removed"]);
    const status = Object.hasOwn(patch, "status") && allowedStatuses.has(patch.status) ? patch.status : cur.status;
    const sessionKey = Object.hasOwn(patch, "sessionKey") ? String(patch.sessionKey || "").slice(0, 200) : cur.sessionKey;
    const prUrl = Object.hasOwn(patch, "prUrl") ? safePrUrl(patch.prUrl) : cur.prUrl;
    const prNumber = Object.hasOwn(patch, "prNumber") && Number.isInteger(patch.prNumber) && patch.prNumber > 0 ? patch.prNumber : cur.prNumber;
    const prState = Object.hasOwn(patch, "prState") ? String(patch.prState || "").trim().slice(0, 32) : cur.prState;
    const ts = now();
    db.prepare(
      `UPDATE bot_workers SET status = ?, session_key = ?, pr_url = ?, pr_number = ?, pr_state = ?, updated_at = ?
       WHERE bot_id = ? AND id = ?`
    ).run(status, sessionKey, prUrl, prNumber, prState, ts, botId, workerId);
    return get(botId, workerId);
  }

  function remove(botId, workerId, { deleteWorktree = false } = {}) {
    const cur = get(botId, workerId);
    if (!cur) return false;
    if (deleteWorktree && existsSync(cur.worktreePath) && existsSync(cur.repoPath)) {
      try {
        execGit(["worktree", "remove", "--", cur.worktreePath], cur.repoPath);
      } catch {
        // Keep DB state clean if user already modified/removed directory
      }
    }
    update(botId, workerId, { status: "removed" });
    return true;
  }

  return { list, get, create, update, remove };
}
