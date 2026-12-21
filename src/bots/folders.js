// Copyright (c) 2026 Lovecast Inc. — Adapted from stablyai/orca (MIT License).
// See THIRD_PARTY_NOTICES.md for the full license text.
//
// Local-only Bot folders and manual drag-sort order model.
// Folders live in `<dataDir>/bot-folders.json`. Deleting a folder keeps all its bots intact.

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

const FOLDER_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const MAX_FOLDERS = 64;
const MAX_FOLDER_NAME = 60;

function readJsonOptional(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return null;
    return null;
  }
}

function atomicWriteJson(file, data) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } finally {
    try {
      unlinkSync(tmp);
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
  }
}

function normalizeFolderRecord(raw, idx = 0) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = typeof raw.id === "string" && FOLDER_ID_RE.test(raw.id) ? raw.id : "";
  const name = String(raw.name || "").trim().slice(0, MAX_FOLDER_NAME);
  if (!id || !name) return null;
  return {
    id,
    name,
    icon: String(raw.icon || "folder").trim().slice(0, 32) || "folder",
    color: /^#[0-9a-fA-F]{6}$/.test(String(raw.color || "")) ? String(raw.color) : "",
    collapsed: Boolean(raw.collapsed),
    sortOrder: Number.isFinite(raw.sortOrder) ? Math.trunc(raw.sortOrder) : idx,
    createdAt: Number(raw.createdAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Date.now(),
  };
}

export function createBotFolderStore({ dataDir, now = () => Date.now() }) {
  if (!dataDir) throw new Error("dataDir is required");
  mkdirSync(dataDir, { recursive: true });
  const filePath = path.join(dataDir, "bot-folders.json");

  function loadAll() {
    const raw = readJsonOptional(filePath);
    const list = Array.isArray(raw?.folders) ? raw.folders : Array.isArray(raw) ? raw : [];
    return list
      .map((item, idx) => normalizeFolderRecord(item, idx))
      .filter(Boolean)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
  }

  function saveAll(folders) {
    const clean = folders.map((f, idx) => ({ ...f, sortOrder: idx }));
    atomicWriteJson(filePath, { version: 1, folders: clean });
    return clean;
  }

  return {
    list() {
      return loadAll();
    },
    get(id) {
      if (!FOLDER_ID_RE.test(String(id || ""))) return null;
      return loadAll().find((f) => f.id === id) || null;
    },
    create({ id = "", name, icon = "folder", color = "", collapsed = false }) {
      const cleanName = String(name || "").trim().slice(0, MAX_FOLDER_NAME);
      if (!cleanName) throw new Error("Folder name is required");
      const folders = loadAll();
      if (folders.length >= MAX_FOLDERS) throw new Error("Folder limit reached");
      const folderId = id && FOLDER_ID_RE.test(id) ? id : `fld_${randomUUID().slice(0, 12)}`;
      if (folders.some((f) => f.id === folderId)) throw new Error("Folder already exists");
      const ts = now();
      const record = normalizeFolderRecord(
        {
          id: folderId,
          name: cleanName,
          icon,
          color,
          collapsed: Boolean(collapsed),
          sortOrder: folders.length,
          createdAt: ts,
          updatedAt: ts,
        },
        folders.length
      );
      folders.push(record);
      saveAll(folders);
      return record;
    },
    update(id, patch = {}) {
      if (!FOLDER_ID_RE.test(String(id || ""))) throw new Error("Invalid folder id");
      const folders = loadAll();
      const idx = folders.findIndex((f) => f.id === id);
      if (idx === -1) throw new Error("Folder not found");
      const cur = folders[idx];
      const next = { ...cur };
      if (Object.hasOwn(patch, "name")) {
        const cleanName = String(patch.name || "").trim().slice(0, MAX_FOLDER_NAME);
        if (!cleanName) throw new Error("Folder name is required");
        next.name = cleanName;
      }
      if (Object.hasOwn(patch, "icon")) next.icon = String(patch.icon || "folder").trim().slice(0, 32) || "folder";
      if (Object.hasOwn(patch, "color")) next.color = /^#[0-9a-fA-F]{6}$/.test(String(patch.color || "")) ? String(patch.color) : "";
      if (Object.hasOwn(patch, "collapsed")) next.collapsed = Boolean(patch.collapsed);
      if (Object.hasOwn(patch, "sortOrder") && Number.isFinite(patch.sortOrder)) next.sortOrder = Math.trunc(patch.sortOrder);
      next.updatedAt = now();
      folders[idx] = next;
      folders.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
      saveAll(folders);
      return next;
    },
    remove(id) {
      if (!FOLDER_ID_RE.test(String(id || ""))) throw new Error("Invalid folder id");
      const folders = loadAll();
      const next = folders.filter((f) => f.id !== id);
      if (next.length === folders.length) return false;
      saveAll(next);
      return true;
    },
    reorder(ids = []) {
      if (!Array.isArray(ids)) throw new Error("Invalid folder order");
      const folders = loadAll();
      const byId = new Map(folders.map((f) => [f.id, f]));
      const ordered = [];
      const seen = new Set();
      for (const id of ids) {
        const f = byId.get(String(id));
        if (f && !seen.has(f.id)) {
          seen.add(f.id);
          ordered.push(f);
        }
      }
      for (const f of folders) {
        if (!seen.has(f.id)) ordered.push(f);
      }
      return saveAll(ordered);
    },
  };
}

/** Pure grouping helper shared by backend/UI/tests: folds compute pending counts, search penetrates folds. */
export function buildSidebarBotGroups({
  bots = [],
  folders = [],
  searchQuery = "",
  pendingCountOf = (bot) => (bot?.avatarState === "waiting" || bot?.avatarState === "working" ? 1 : 0),
} = {}) {
  const q = String(searchQuery || "").trim().toLowerCase();
  const qTokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const matches = (bot) => {
    if (!qTokens.length) return true;
    const hay = `${bot.name || ""}\n${bot.botId || ""}\n${bot.purpose || ""}\n${bot.description || ""}\n${bot.defaultEngine || ""}\n${bot.defaultCwd || ""}`.toLowerCase();
    return qTokens.every((t) => hay.includes(t));
  };
  const sortBots = (arr) =>
    [...arr].sort((a, b) => {
      const oa = Number.isFinite(a?.sortOrder) ? a.sortOrder : Number.MAX_SAFE_INTEGER;
      const ob = Number.isFinite(b?.sortOrder) ? b.sortOrder : Number.MAX_SAFE_INTEGER;
      if (oa !== ob) return oa - ob;
      const ta = Number(a?.lastActiveAt || a?.runtime?.lastInteraction || a?.updatedAt || a?.createdAt || 0);
      const tb = Number(b?.lastActiveAt || b?.runtime?.lastInteraction || b?.updatedAt || b?.createdAt || 0);
      return (tb - ta) || String(a?.name || "").localeCompare(String(b?.name || ""));
    });

  const sortedFolders = [...folders].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  const folderIds = new Set(sortedFolders.map((f) => f.id));
  const byFolder = new Map(sortedFolders.map((f) => [f.id, []]));
  const unfiledAll = [];

  for (const bot of bots) {
    if (!bot?.botId) continue;
    const fid = bot.folderId && folderIds.has(bot.folderId) ? bot.folderId : "";
    if (fid) byFolder.get(fid).push(bot);
    else unfiledAll.push(bot);
  }

  const groups = sortedFolders
    .map((folder) => {
      const allBots = sortBots(byFolder.get(folder.id) || []);
      const visibleBots = allBots.filter(matches);
      const pendingCount = allBots.reduce((sum, b) => sum + (Number(pendingCountOf(b)) || 0), 0);
      const effectiveCollapsed = qTokens.length > 0 && visibleBots.length > 0 ? false : Boolean(folder.collapsed);
      return {
        folder,
        bots: visibleBots,
        totalCount: allBots.length,
        pendingCount,
        collapsed: effectiveCollapsed,
      };
    })
    .filter((g) => (qTokens.length > 0 ? g.bots.length > 0 : true));

  const unfiled = sortBots(unfiledAll).filter(matches);
  return { groups, unfiled };
}
