import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createBotStore } from "../../src/bots/store.js";
import { createBotsHttpHandler } from "../../src/bots/router.js";
import { buildSidebarBotGroups } from "../../src/bots/folders.js";
import { buildFirstRunGreeting, buildFirstRunPromptBlock, completeFirstRunIfEligible } from "../../src/bots/first-run.js";
import { findDueAutomations, matchEventAutomations, matchesCron } from "../../src/bots/automations.js";
import { parseConnectorEvent, verifyWebhookSignature } from "../../src/bots/connectors.js";
import { applyImportPlan, buildImportPlan, findBotImportSources, stripSecretLines } from "../../src/bots/importer.js";

test("Batch 2: Folders CRUD, delete keeps bots, folded pending counts, and search penetrates folds", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-orca-b2-"));
  const store = createBotStore({ dataDir: tmp, deviceId: "dev-local" });
  try {
    const f1 = store.folders.create({ name: "Engineering", icon: "code" });
    const f2 = store.folders.create({ name: "Support" });
    const reordered = store.folders.reorder([f2.id, f1.id]);
    assert.deepEqual(reordered.map((f) => f.id), [f2.id, f1.id]);

    const b1 = store.create({ botId: "b-alpha", name: "Alpha Reviewer", folderId: f1.id, purpose: "PR review" });
    const b2 = store.create({ botId: "b-beta", name: "Beta Triage", folderId: f2.id, purpose: "Bug triage" });
    store.folders.update(f1.id, { collapsed: true });

    const foldedView = buildSidebarBotGroups({
      bots: [{ ...b1, avatarState: "waiting" }, { ...b2, avatarState: "idle" }],
      folders: store.folders.list(),
      searchQuery: "",
    });
    const engGroup = foldedView.groups.find((g) => g.folder.id === f1.id);
    assert.equal(engGroup.collapsed, true);
    assert.equal(engGroup.pendingCount, 1);

    // Search penetrates folded folders and expands matching group.
    const searched = buildSidebarBotGroups({
      bots: [{ ...b1, avatarState: "waiting" }, { ...b2, avatarState: "idle" }],
      folders: store.folders.list(),
      searchQuery: "alpha",
    });
    assert.equal(searched.groups.length, 1);
    assert.equal(searched.groups[0].folder.id, f1.id);
    assert.equal(searched.groups[0].collapsed, false);
    assert.equal(searched.groups[0].bots[0].botId, "b-alpha");

    // Deleting a folder keeps its bots intact.
    assert.equal(store.folders.remove(f1.id), true);
    store.update(b1.botId, { folderId: "" });
    assert.ok(store.get("b-alpha"));
    assert.equal(store.get("b-alpha").folderId, "");
  } finally {
    store.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("Batch 3: First-run onboarding prompt/greeting and Home Chat handoff promotes new default engine", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-orca-b3-"));
  const store = createBotStore({ dataDir: tmp, deviceId: "dev-local" });
  const handler = createBotsHttpHandler({
    getStore: () => store,
    getOwnerId: () => "owner-1",
    sessionCtl: {
      getPermissionMode: async () => ({ available: true, live: true, mode: "auto", options: [{ id: "auto" }] }),
      resolveSessionTarget: (key) => ({ session: { engine: key.split(":")[0], sessionId: key.split(":")[1], status: "ready" } }),
      handoffSession: async ({ targetEngine, targetModel, targetEffort }) => ({
        ok: true,
        task: { taskId: "task-h1", engine: targetEngine, sessionId: "sess-new-2", status: "completed", model: targetModel, effort: targetEffort },
      }),
    },
    getTask: (tid) => (tid === "task-h1" ? { taskId: "task-h1", engine: "claude", sessionId: "sess-new-2", status: "completed" } : null),
    readJsonBody: async (req) => req._body || {},
    sendJson: (res, status, data) => { res.status = status; res.data = data; },
  });
  try {
    const bot = store.create({
      botId: "bot-home",
      name: "Scout",
      defaultEngine: "codex",
      defaultModel: "gpt-5.4",
      defaultEffort: "medium",
      permissions: { engineModes: { codex: "auto", claude: "auto" } },
      skills: ["pr-review-checklist"],
    });
    assert.equal(bot.firstRun, true);
    assert.ok(buildFirstRunPromptBlock(bot).includes("SOUL.md"));
    assert.ok(buildFirstRunGreeting(bot).suggestions.length >= 1);
    store.writeDocument(bot.botId, "SOUL.md", "# Scout\nBe concise.");
    store.writeDocument(bot.botId, "MEMORY.md", "- 2026-12-21 prefers short PRs");

    store.switchPointer(bot.botId, { deviceId: "dev-local", engine: "codex", sessionId: "sess-old-1" }, 0);
    const res = {};
    await handler(
      {
        method: "POST",
        _body: {
          targetEngine: "claude",
          model: "claude-sonnet-4-5",
          effort: "high",
          pointerRevision: 1,
          deliveryId: "deliv-handoff-1",
          content: "Continue work",
        },
      },
      res,
      new URL("http://127.0.0.1/api/ui/bots/bot-home/handoff"),
      { isOwner: true }
    );
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    const updated = store.get(bot.botId);
    assert.equal(updated.defaultEngine, "claude");
    assert.equal(updated.defaultModel, "claude-sonnet-4-5");
    assert.equal(updated.defaultEffort, "high");
    assert.deepEqual(updated.skills, ["pr-review-checklist"]);
    assert.ok(store.readDocument(bot.botId, "SOUL.md").includes("Be concise."));
    assert.ok(store.readDocument(bot.botId, "MEMORY.md").includes("short PRs"));

    assert.equal(completeFirstRunIfEligible(store, bot.botId, "completed"), true);
    assert.equal(store.get(bot.botId).firstRun, false);
    assert.equal(buildFirstRunPromptBlock(store.get(bot.botId)), "");
  } finally {
    store.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("Batch 4: Worktree worker isolation + PR return, 9 unified connectors, webhook HMAC, and cron matcher", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-orca-b4-"));
  const repo = path.join(tmp, "repo");
  mkdirSync(repo, { recursive: true });
  const store = createBotStore({ dataDir: path.join(tmp, "data"), deviceId: "dev-local" });
  try {
    execFileSync("git", ["init"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo, stdio: "ignore" });
    writeFileSync(path.join(repo, "README.md"), "# Test repo\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });

    const bot = store.create({ botId: "coder", name: "Coder", defaultEngine: "codex", defaultCwd: repo });
    const worker = store.workers.create({ botId: bot.botId, repoPath: repo, slug: "fix-login", taskPrompt: "Fix login" });
    assert.ok(existsSync(worker.worktreePath));
    assert.notEqual(path.resolve(worker.worktreePath), path.resolve(repo));
    assert.ok(worker.branch.includes("fix-login"));

    const prUpdated = store.workers.update(bot.botId, worker.id, {
      status: "pr-open",
      prUrl: "https://github.com/example/repo/pull/42",
      prNumber: 42,
      prState: "open",
    });
    assert.equal(prUpdated.prNumber, 42);
    assert.equal(prUpdated.status, "pr-open");
    assert.throws(() => store.workers.create({ botId: bot.botId, repoPath: repo, slug: "bad-ref", baseRef: "--orphan" }), /Invalid git base ref/);
    store.workers.remove(bot.botId, worker.id, { deleteWorktree: true });

    // Connectors include all 9 kinds (preserving builtin email and agent_enroll)
    const list = store.connectors.list(bot.botId);
    assert.deepEqual(
      list.map((c) => c.kind),
      ["telegram", "feishu", "slack", "discord", "github", "linear", "webhook", "email", "agent_enroll"]
    );
    const tg = store.connectors.upsert(bot.botId, { kind: "telegram", enabled: true });
    assert.equal(tg.connector.status, "needs_credentials");

    const wh = store.connectors.upsert(bot.botId, { kind: "webhook", enabled: true, rotateSecret: true });
    assert.ok(wh.secret.startsWith("whsec_"));
    assert.equal(wh.connector.hasSecret, true);
    assert.equal("secretHash" in wh.connector, false);
    const raw = JSON.stringify({ event: "deploy" });
    const sig = `sha256=${createHmac("sha256", wh.secret).update(raw).digest("hex")}`;
    assert.equal(verifyWebhookSignature({ rawBody: raw, secret: wh.secret, headerValue: sig }), true);
    assert.equal(verifyWebhookSignature({ rawBody: raw, secret: wh.secret, headerValue: "sha256=deadbeef" }), false);

    const ghEvt = parseConnectorEvent("github", { "x-github-event": "pull_request" }, { action: "review_requested" });
    assert.deepEqual(ghEvt, { source: "github", event: "review_requested", summary: "pull_request.review_requested" });

    // Cron matcher & event automation dispatch
    const mon9 = new Date(2026, 11, 21, 9, 0, 0); // Monday 9:00 local
    assert.equal(matchesCron("0 9 * * 1-5", mon9), true);
    assert.equal(matchesCron("0 10 * * 1-5", mon9), false);
    const autos = [
      { id: "a1", kind: "schedule", cron: "0 9 * * 1-5", enabled: false },
      { id: "a2", kind: "schedule", cron: "0 9 * * 1-5", enabled: true },
      { id: "a3", kind: "event", source: "github", event: "review_requested", enabled: true },
    ];
    assert.deepEqual(findDueAutomations(autos, mon9).map((a) => a.id), ["a2"]);
    assert.deepEqual(matchEventAutomations(autos, ghEvt).map((a) => a.id), ["a3"]);
  } finally {
    store.close();
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("Batch 5: Cross-app importer discovers apps, strips secrets, builds plan, and imports paused schedules", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-orca-b5-"));
  const fakeHome = path.join(tmp, "home");
  const openclawWs = path.join(fakeHome, ".openclaw", "workspace");
  mkdirSync(path.join(openclawWs, "skills", "code-audit"), { recursive: true });
  mkdirSync(path.join(openclawWs, "memory"), { recursive: true });
  writeFileSync(path.join(openclawWs, "IDENTITY.md"), "- **Name:** Molty\n", "utf8");
  writeFileSync(path.join(openclawWs, "SOUL.md"), "# Molty\nHelpful assistant\nOPENAI_API_KEY=sk-1234567890abcdefghijklmnop\n", "utf8");
  writeFileSync(path.join(openclawWs, "MEMORY.md"), "# Memory\n- Prefers concise answers\n", "utf8");
  writeFileSync(path.join(openclawWs, "memory", "prefs.md"), "- Uses TypeScript\n", "utf8");
  writeFileSync(path.join(openclawWs, ".env"), "SECRET=supersecret\n", "utf8");
  writeFileSync(path.join(openclawWs, "server.key"), "-----BEGIN PRIVATE KEY-----\nABC\n", "utf8");
  writeFileSync(
    path.join(openclawWs, "schedules.json"),
    JSON.stringify([{ id: "daily", name: "Daily digest", cron: "0 9 * * 1-5", prompt: "Digest inbox", enabled: true }]),
    "utf8"
  );

  const store = createBotStore({ dataDir: path.join(tmp, "data"), deviceId: "dev-local" });
  try {
    const cleaned = stripSecretLines("hello\ntoken=ghp_12345678901234567890123456\nworld");
    assert.equal(cleaned.stripped, 1);
    assert.equal(cleaned.text, "hello\nworld");

    const sources = findBotImportSources({ home: fakeHome, platform: "win32", env: {}, existingBots: [] });
    assert.equal(sources.length, 1);
    assert.equal(sources[0].app, "openclaw");
    assert.equal(sources[0].bots[0].name, "Molty");

    const plan = buildImportPlan({ app: "openclaw", folderPath: openclawWs });
    assert.equal(plan.name, "Molty");
    assert.ok(plan.items.some((i) => i.group === "comes"));
    assert.ok(plan.items.some((i) => i.group === "changed"));
    assert.ok(plan.items.some((i) => i.group === "stays"));
    assert.ok(plan.summary.skippedFiles.includes(".env"));
    assert.ok(plan.summary.skippedFiles.includes("server.key"));
    assert.equal(plan.summary.strippedSecretLines >= 1, true);
    assert.equal(store.list().length, 0);

    const applied = applyImportPlan({ store, ownerId: "owner-1", app: "openclaw", folderPath: openclawWs, defaultEngine: "codex" });
    assert.equal(applied.bot.name, "Molty");
    assert.equal(applied.pausedSchedules, 1);
    assert.equal(applied.automations[0].enabled, false);
    assert.equal(store.readDocument(applied.bot.botId, "SOUL.md").includes("sk-123456"), false);
    assert.deepEqual(store.listMemoryTopics(applied.bot.botId), ["prefs.md"]);
    assert.deepEqual(applied.bot.skills, ["code-audit"]);

    // Incremental re-import preserves user edits in SOUL.md
    store.writeDocument(applied.bot.botId, "SOUL.md", "# Molty\nUser custom edit\n");
    applyImportPlan({ store, ownerId: "owner-1", app: "openclaw", folderPath: openclawWs, targetBotId: applied.bot.botId });
    assert.ok(store.readDocument(applied.bot.botId, "SOUL.md").includes("User custom edit"));
  } finally {
    store.close();
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
