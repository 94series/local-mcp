// Copyright (c) 2026 Lovecast Inc. — Adapted from stablyai/orca (MIT License).
// See THIRD_PARTY_NOTICES.md for the full license text.
//
// Cross-app Bot importer (OpenClaw, Hermes, OpenBot, or user export folder).
// Never copies secrets, credentials, key files, logins, cookies, or session databases.
// Always produces a reviewable plan (comes / changed / already / stays) first;
// schedules arrive paused (enabled: false) after user approval.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const BOT_IMPORT_APPS = Object.freeze(["openclaw", "hermes", "openbot", "export"]);

export const BOT_IMPORT_APP_LABELS = Object.freeze({
  openclaw: "OpenClaw",
  hermes: "Hermes",
  openbot: "OpenBot",
  export: "another app",
});

export const BOT_IMPORT_EXPORT_PROMPT =
  "I'm moving to another assistant and need a complete copy of your setup. Don't change, pause or delete anything. If you keep your setup in files (persona or soul, memory, user notes, skills, routines), save copies of those files, unchanged, into a folder in my Downloads called <your name>-export, then list what you saved. Write out in full in your reply anything that isn't in a file. Never include passwords, API keys, tokens or cookies.";

const MAX_BOTS_PER_APP = 24;

const SKIPPED_FILE_RE = /(^\.env(\..+)?$|\.(key|pem|p12|pfx|crt|sqlite|sqlite3|db|wal|shm|cookies?)$|credentials|secrets?|oauth|auth\.json|sessions?\.json|tokens?\.json|login)/i;

const SECRET_LINE_RE = /(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|sk-[a-zA-Z0-9_-]{16,}|ghp_[a-zA-Z0-9]{20,}|github_pat_[a-zA-Z0-9_]{20,}|xox[abprs]-[a-zA-Z0-9-]{10,}|AKIA[0-9A-Z]{16}|(api[_-]?key|secret|token|password|cookie|bearer)\s*[:=]\s*['"]?[A-Za-z0-9_./+=-]{12,})/i;

export function botNameFromId(id) {
  const words = String(id || "").replace(/[_-]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : String(id || "Imported Bot");
}

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function childDirs(p) {
  try {
    return readdirSync(p, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

function tilde(p, home) {
  if (!home) return p;
  if (p === home) return "~";
  return p.startsWith(`${home}${path.sep}`) ? `~${p.slice(home.length)}` : p;
}

function identityName(workspace) {
  try {
    const text = readFileSync(path.join(workspace, "IDENTITY.md"), "utf8");
    const m = text.match(/^[ \t*-]*\**name\**[ \t]*:[ \t]*\**[ \t]*(.+?)[ \t]*$/im);
    const name = m?.[1]?.replace(/\*+$/, "").trim();
    return name && name.length <= 120 && !name.startsWith("(") ? name : null;
  } catch {
    return null;
  }
}

export function stripSecretLines(text) {
  const lines = String(text || "").split(/\r?\n/);
  let stripped = 0;
  const kept = [];
  let inPrivateKey = false;
  for (const line of lines) {
    if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i.test(line)) {
      inPrivateKey = true;
      stripped += 1;
      continue;
    }
    if (inPrivateKey) {
      stripped += 1;
      if (/-----END [A-Z0-9 ]*PRIVATE KEY-----/i.test(line)) inPrivateKey = false;
      continue;
    }
    if (SECRET_LINE_RE.test(line)) {
      stripped += 1;
      continue;
    }
    kept.push(line);
  }
  return { text: kept.join("\n"), stripped };
}

function discoverOpenClaw(home, env) {
  const roots = [
    env.OPENCLAW_STATE_DIR,
    path.join(home, ".openclaw"),
    path.join(home, ".clawdbot"),
    path.join(home, ".moltbot"),
  ].filter(Boolean);
  const root = roots.find((r) => isDir(r));
  if (!root) return null;
  const ids = childDirs(path.join(root, "agents"));
  const agents = ids.length ? ids : isDir(path.join(root, "workspace")) ? ["main"] : [];
  const bots = [];
  for (const agent of agents.slice(0, MAX_BOTS_PER_APP)) {
    const places = [
      ...(agent === "main" ? [path.join(root, "workspace")] : []),
      path.join(root, `workspace-${agent}`),
      path.join(root, "workspace", agent),
    ];
    const workspace = places.find((p) => isDir(p)) || path.join(root, "agents", agent);
    bots.push({
      agent,
      name: identityName(workspace) || botNameFromId(agent),
      path: tilde(workspace, home),
      absolutePath: workspace,
    });
  }
  return { app: "openclaw", home: tilde(root, home), bots };
}

function isHermesProfile(folder) {
  return existsSync(path.join(folder, "SOUL.md")) || existsSync(path.join(folder, "config.yaml"));
}

function discoverHermes(home, env) {
  const set = env.HERMES_HOME ? String(env.HERMES_HOME).replace(/[\\/]profiles[\\/][^\\/]+[\\/]?$/, "") : "";
  const root = set || path.join(home, ".hermes");
  if (!isDir(root)) return null;
  const bots = [];
  if (isHermesProfile(root)) {
    bots.push({ agent: "default", name: "Hermes", path: tilde(root, home), absolutePath: root });
  }
  for (const profile of childDirs(path.join(root, "profiles"))) {
    const folder = path.join(root, "profiles", profile);
    if (bots.length < MAX_BOTS_PER_APP && isHermesProfile(folder)) {
      bots.push({ agent: profile, name: botNameFromId(profile), path: tilde(folder, home), absolutePath: folder });
    }
  }
  return { app: "hermes", home: tilde(root, home), bots };
}

function discoverOpenBot(home, platform, env) {
  const data =
    platform === "darwin"
      ? path.join(home, "Library", "Application Support", "OpenBot")
      : platform === "win32"
      ? path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "OpenBot")
      : path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "OpenBot");
  const agentsRoot = path.join(home, "OpenBot", "Agents");
  if (!isDir(data) && !isDir(agentsRoot)) return null;
  const bots = childDirs(agentsRoot)
    .slice(0, MAX_BOTS_PER_APP)
    .map((agent) => {
      const id = agent.replace(/^(agent|bot)-/, "");
      const named = !/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id);
      const folder = path.join(agentsRoot, agent);
      return {
        agent,
        name: named ? botNameFromId(id) : "OpenBot agent",
        path: tilde(folder, home),
        absolutePath: folder,
      };
    });
  return { app: "openbot", home: tilde(data, home), bots };
}

export function findBotImportSources({ home = os.homedir(), platform = process.platform, env = process.env, existingBots = [] } = {}) {
  const found = [discoverOpenClaw(home, env), discoverHermes(home, env), discoverOpenBot(home, platform, env)].filter(Boolean);
  return found.map((source) => ({
    ...source,
    bots: source.bots.map((cand) => {
      const earlier = (existingBots || []).find(
        (b) => b?.importedFrom?.app === source.app && b?.importedFrom?.path === cand.absolutePath
      );
      return earlier ? { ...cand, importedAs: { botId: earlier.botId, name: earlier.name } } : cand;
    }),
  }));
}

function scanExportFolder(folderPath) {
  if (!isDir(folderPath)) throw new Error("Import folder does not exist");
  const result = {
    soul: "",
    memory: "",
    memoryTopics: [],
    skills: [],
    schedules: [],
    skippedFiles: [],
    strippedSecretLines: 0,
    name: identityName(folderPath) || botNameFromId(path.basename(folderPath).replace(/[-_ ]export$/i, "")),
  };
  let entries = [];
  try {
    entries = readdirSync(folderPath, { withFileTypes: true });
  } catch {
    return result;
  }
  for (const entry of entries) {
    if (SKIPPED_FILE_RE.test(entry.name)) {
      result.skippedFiles.push(entry.name);
      continue;
    }
    const full = path.join(folderPath, entry.name);
    if (entry.isFile()) {
      const lower = entry.name.toLowerCase();
      if (!/\.(md|txt|json)$/i.test(lower)) continue;
      let raw = "";
      try {
        const st = statSync(full);
        if (st.size > 256 * 1024) continue;
        raw = readFileSync(full, "utf8");
      } catch {
        continue;
      }
      const { text, stripped } = stripSecretLines(raw);
      result.strippedSecretLines += stripped;
      if (lower === "soul.md" || lower === "persona.md" || lower === "instructions.md" || lower === "identity.md") {
        result.soul = result.soul ? `${result.soul}\n\n${text}` : text;
      } else if (lower === "memory.md" || lower === "user.md" || lower === "notes.md") {
        result.memory = result.memory ? `${result.memory}\n\n${text}` : text;
      } else if (lower === "schedules.json" || lower === "automations.json" || lower === "cron.json") {
        try {
          const parsed = JSON.parse(raw);
          const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.schedules) ? parsed.schedules : [];
          for (const s of list) {
            if (!s || typeof s !== "object") continue;
            const promptCleaned = stripSecretLines(String(s.prompt || s.task || ""));
            result.strippedSecretLines += promptCleaned.stripped;
            result.schedules.push({
              id: String(s.id || `imp_${result.schedules.length + 1}`).replace(/[^a-zA-Z0-9_:.-]/g, "_").slice(0, 80),
              kind: "schedule",
              name: String(s.name || s.title || s.when || `Schedule ${result.schedules.length + 1}`).slice(0, 120),
              cron: String(s.cron || s.rrule || s.schedule || "").slice(0, 120),
              when: String(s.when || s.cron || "").slice(0, 120),
              prompt: promptCleaned.text.slice(0, 8000),
              enabled: false,
            });
          }
        } catch {}
      } else if (lower.endsWith(".md")) {
        result.memoryTopics.push({ name: entry.name.replace(/[^a-zA-Z0-9._-]/g, "_"), content: text.slice(0, 64000) });
      }
    } else if (entry.isDirectory() && entry.name.toLowerCase() === "skills") {
      for (const sk of childDirs(full).slice(0, 40)) {
        result.skills.push(sk);
      }
    } else if (entry.isDirectory() && entry.name.toLowerCase() === "memory") {
      try {
        for (const mf of readdirSync(full, { withFileTypes: true })) {
          if (!mf.isFile() || SKIPPED_FILE_RE.test(mf.name) || !mf.name.endsWith(".md")) continue;
          const raw = readFileSync(path.join(full, mf.name), "utf8");
          const { text, stripped } = stripSecretLines(raw);
          result.strippedSecretLines += stripped;
          result.memoryTopics.push({ name: mf.name.replace(/[^a-zA-Z0-9._-]/g, "_"), content: text.slice(0, 64000) });
        }
      } catch {}
    }
  }
  return result;
}

export function buildImportPlan({ app = "export", folderPath, botName = "", existingBot = null } = {}) {
  const cleanApp = BOT_IMPORT_APPS.includes(app) ? app : "export";
  const scanned = scanExportFolder(folderPath);
  const name = String(botName || scanned.name || "Imported Bot").trim().slice(0, 100);
  const items = [];
  if (scanned.soul) {
    items.push({ group: existingBot ? "already" : "comes", what: "Persona / SOUL.md", to: "SOUL.md", why: existingBot ? "Existing SOUL.md kept intact" : "Copied as plain Markdown" });
  }
  if (scanned.memory) {
    items.push({ group: existingBot ? "already" : "comes", what: "Memory / notes", to: "MEMORY.md", why: "Copied without secret lines" });
  }
  if (scanned.memoryTopics.length) {
    items.push({ group: "comes", what: `${scanned.memoryTopics.length} memory topic(s)`, to: "memory/", why: "Imported as reference Markdown notes" });
  }
  if (scanned.skills.length) {
    items.push({ group: "comes", what: `${scanned.skills.length} skill(s)`, to: "skills", why: "Metadata imported without keys" });
  }
  if (scanned.schedules.length) {
    items.push({ group: "changed", what: `${scanned.schedules.length} schedule(s)`, to: "paused automations", why: "Imported paused (enabled: false) to avoid duplicate runs" });
  }
  if (scanned.skippedFiles.length) {
    items.push({ group: "stays", what: `${scanned.skippedFiles.length} sensitive/skipped file(s)`, why: `Skipped: ${scanned.skippedFiles.slice(0, 5).join(", ")}` });
  }
  if (scanned.strippedSecretLines > 0) {
    items.push({ group: "stays", what: `${scanned.strippedSecretLines} secret-like line(s)`, why: "Removed before import; reconnect services manually" });
  }
  if (!items.length) {
    items.push({ group: "stays", what: "No importable files found", why: "Add SOUL.md, MEMORY.md, or schedules.json to the folder" });
  }
  return {
    app: cleanApp,
    appLabel: BOT_IMPORT_APP_LABELS[cleanApp] || cleanApp,
    name,
    folderPath,
    again: Boolean(existingBot),
    items,
    summary: {
      hasSoul: Boolean(scanned.soul),
      hasMemory: Boolean(scanned.memory),
      topicCount: scanned.memoryTopics.length,
      skillCount: scanned.skills.length,
      scheduleCount: scanned.schedules.length,
      skippedFiles: scanned.skippedFiles,
      strippedSecretLines: scanned.strippedSecretLines,
    },
    _scanned: scanned,
  };
}

export function applyImportPlan({ store, ownerId, app = "export", folderPath, botName = "", defaultEngine = "", defaultCwd = "", targetBotId = "" } = {}) {
  const existingBot = targetBotId ? store.get(targetBotId) : null;
  const plan = buildImportPlan({ app, folderPath, botName, existingBot });
  const scanned = plan._scanned;
  let bot;
  if (existingBot) {
    // Incremental update: never overwrite existing SOUL/MEMORY edits; only append new topics/skills/paused schedules.
    const existingTopics = new Set(store.listMemoryTopics(existingBot.botId));
    for (const topic of scanned.memoryTopics) {
      if (!existingTopics.has(topic.name)) store.writeMemoryTopic(existingBot.botId, topic.name, topic.content);
    }
    const curAutos = store.readAutomations(existingBot.botId);
    const curIds = new Set(curAutos.map((a) => a.id));
    const added = scanned.schedules
      .filter((s) => !curIds.has(`imp:${app}:${s.id}`))
      .map((s) => ({ ...s, id: `imp:${app}:${s.id}`, enabled: false, sourceApp: app }));
    if (added.length) store.writeAutomations(existingBot.botId, [...curAutos, ...added]);
    const mergedSkills = [...new Set([...(existingBot.skills || []), ...scanned.skills])];
    bot = store.update(existingBot.botId, { skills: mergedSkills });
  } else {
    bot = store.create({
      ownerId,
      name: plan.name,
      purpose: scanned.soul ? scanned.soul.split(/\r?\n/).find((l) => l.trim() && !l.startsWith("#"))?.trim().slice(0, 200) || "" : "",
      defaultEngine,
      defaultCwd,
      skills: scanned.skills,
      firstRun: false,
      importedFrom: { app: plan.app, path: folderPath, name: scanned.name },
    });
    if (scanned.soul) store.writeDocument(bot.botId, "SOUL.md", scanned.soul);
    if (scanned.memory) store.writeDocument(bot.botId, "MEMORY.md", scanned.memory);
    for (const topic of scanned.memoryTopics) {
      store.writeMemoryTopic(bot.botId, topic.name, topic.content);
    }
    if (scanned.schedules.length) {
      store.writeAutomations(
        bot.botId,
        scanned.schedules.map((s) => ({ ...s, id: `imp:${app}:${s.id}`, enabled: false, sourceApp: app }))
      );
    }
  }
  const { _scanned, ...publicPlan } = plan;
  return {
    bot,
    plan: publicPlan,
    pausedSchedules: scanned.schedules.length,
    automations: store.readAutomations(bot.botId),
  };
}
