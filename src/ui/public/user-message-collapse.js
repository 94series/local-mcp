export const USER_MSG_COLLAPSE_MAX_LINES = 10;
export const USER_MSG_COLLAPSE_MAX_CHARS = 480;

export function analyzeUserMessageCollapse(text) {
  const normalized = String(text ?? "").replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (!normalized) {
    return { shouldCollapse: false, lineCount: 0, charCount: 0 };
  }
  const lineCount = normalized.split("\n").length;
  const charCount = normalized.length;
  return {
    shouldCollapse: lineCount > USER_MSG_COLLAPSE_MAX_LINES || charCount > USER_MSG_COLLAPSE_MAX_CHARS,
    lineCount,
    charCount,
  };
}

export function shouldCollapseUserMessage(text) {
  return analyzeUserMessageCollapse(text).shouldCollapse;
}

export function getUserMessageCollapseKey(scopeId, item, idx = 0) {
  const scope = String(scopeId || "session");
  if (item && item.seq !== undefined && item.seq !== null && String(item.seq).trim() !== "") {
    return `${scope}::u::${String(item.seq).trim()}`;
  }
  if (item && item._optimisticId) {
    return `${scope}::uopt::${String(item._optimisticId)}`;
  }
  return `${scope}::uidx::${Number.isFinite(Number(idx)) ? Number(idx) : 0}`;
}

function parseSkillBulletLine(rawBody) {
  const body = String(rawBody || "").trim();
  if (!body) return null;
  const withPath = body.match(/^([^(:]+?)\s*\(([^)\n]+)\)(?:\s*:\s*([\s\S]*))?$/);
  if (withPath) {
    const name = withPath[1].trim();
    const path = withPath[2].trim();
    const description = String(withPath[3] || "").trim();
    if (name) return { name, path, description };
  }
  const withDesc = body.match(/^([^:\n]+?)\s*:\s*([\s\S]+)$/);
  if (withDesc) {
    const name = withDesc[1].trim();
    const description = withDesc[2].trim();
    if (name && name.length <= 80 && !/\s{2,}/.test(name)) {
      return { name, path: "", description };
    }
  }
  return { name: body, path: "", description: "" };
}

export function parseUserMessageSkillReferences(rawText) {
  const text = String(rawText ?? "");
  if (!text || !text.includes("[SKILL REFERENCES]")) {
    return { cleanText: text, skills: [] };
  }
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const skills = [];
  const seen = new Set();
  const keptLines = [];
  let i = 0;

  while (i < lines.length) {
    if (lines[i].trim() !== "[SKILL REFERENCES]") {
      keptLines.push(lines[i]);
      i += 1;
      continue;
    }

    let j = i + 1;
    let sawHeader = false;
    if (j < lines.length && /^Read and follow\b.*SKILL\.md\b/i.test(lines[j].trim())) {
      sawHeader = true;
      j += 1;
    }

    const blockItems = [];
    while (j < lines.length) {
      const trimmed = lines[j].trim();
      if (!trimmed) break;
      if (!trimmed.startsWith("- ")) break;
      const parsed = parseSkillBulletLine(trimmed.slice(2));
      if (parsed) blockItems.push(parsed);
      j += 1;
    }

    if (sawHeader || blockItems.length > 0) {
      for (const item of blockItems) {
        const key = `${item.name.toLowerCase()}\0${item.path}`;
        if (!seen.has(key)) {
          seen.add(key);
          skills.push(item);
        }
      }
      while (j < lines.length && !lines[j].trim()) {
        j += 1;
      }
      i = j;
      continue;
    }

    keptLines.push(lines[i]);
    i += 1;
  }

  return {
    cleanText: keptLines.join("\n").replace(/^\s*\n+|\n+\s*$/g, ""),
    skills,
  };
}

export function mergeUserMessageSkills(parsedSkills = [], structuredSkills = []) {
  const out = [];
  const byName = new Map();
  const addItem = (raw) => {
    if (!raw) return;
    const item =
      typeof raw === "string"
        ? { name: raw.trim(), path: "", description: "" }
        : {
            name: String(raw.name || "").trim(),
            path: String(raw.path || "").trim(),
            description: String(raw.description || "").trim(),
          };
    if (!item.name) return;
    const key = item.name.toLowerCase();
    const existing = byName.get(key);
    if (existing) {
      if (!existing.path && item.path) existing.path = item.path;
      if (!existing.description && item.description) existing.description = item.description;
      return;
    }
    byName.set(key, item);
    out.push(item);
  };
  for (const s of Array.isArray(parsedSkills) ? parsedSkills : []) addItem(s);
  for (const s of Array.isArray(structuredSkills) ? structuredSkills : []) addItem(s);
  return out;
}

export function renderUserMessageSkillsMarkup(
  skills = [],
  { esc = (v) => String(v ?? ""), icon = "", chevronIcon = "", label = "Skills" } = {}
) {
  const list = Array.isArray(skills) ? skills.filter((s) => s && s.name) : [];
  if (list.length === 0) return "";
  const chipsHtml = list
    .map(
      (s) =>
        `<span title="${esc(s.path || s.description || s.name)}" class="turn-user-skill-chip room-msg-skill-tag">/${esc(s.name)}</span>`
    )
    .join("");
  const hasDetails = list.some((s) => Boolean(s.path || s.description));
  if (!hasDetails) {
    return `<div class="turn-user-skills-block is-static" aria-label="${esc(label)}"><span class="turn-user-skills-icon" aria-hidden="true">${icon}</span><span class="turn-user-skills-chips">${chipsHtml}</span></div>`;
  }
  const detailRows = list
    .map(
      (s) => `
        <div class="turn-user-skill-item">
          <div class="turn-user-skill-item-head">
            <span class="turn-user-skill-item-name">${esc(s.name)}</span>
          </div>
          ${s.path ? `<div class="turn-user-skill-item-path" title="${esc(s.path)}">${esc(s.path)}</div>` : ""}
          ${s.description ? `<div class="turn-user-skill-item-desc">${esc(s.description)}</div>` : ""}
        </div>
      `
    )
    .join("");
  return `<details class="turn-user-skills-block"><summary class="turn-user-skills-summary" aria-label="${esc(label)}"><span class="turn-user-skills-icon" aria-hidden="true">${icon}</span><span class="turn-user-skills-chips">${chipsHtml}</span><span class="turn-user-skills-chev" aria-hidden="true">${chevronIcon}</span></summary><div class="turn-user-skills-list">${detailRows}</div></details>`;
}

const INLINE_SLASH_TRIGGER_RE = /(^|[\s\n,;!?(\[{<"'`]|[^\x00-\x7F])(\/([a-z0-9_:-]{0,64}))$/i;
const INLINE_AT_TRIGGER_RE = /(^|[\s\n,;!?(\[{<"'`]|[^\x00-\x7F])(@([^\s@]{0,48}))$/;
const INLINE_SKILL_TOKEN_RE =
  /(?:^|[\s\n,;!?(\[{<"'`]|[^\x00-\x7F])\/([a-z0-9][a-z0-9_:-]{0,63})(?=$|[^a-z0-9_:/\\-])/gi;
const OPENING_NO_SPACE_BEFORE_RE = /[\s\n(\[{<"'`（【「『《]$/;
const NO_SPACE_AFTER_RE = /^[\s\n,.;:!?)\]}>"'`，。、；：！？）】」』》]/;

export function matchInlineSlashTrigger(textBeforeCaret) {
  const before = String(textBeforeCaret ?? "");
  const m = before.match(INLINE_SLASH_TRIGGER_RE);
  if (!m) return null;
  const prefixChar = m[1] || "";
  const token = m[2] || "/";
  const query = m[3] || "";
  return {
    query,
    token,
    prefixChar,
    slashIndex: before.length - token.length,
  };
}

export function matchInlineAtTrigger(textBeforeCaret) {
  const before = String(textBeforeCaret ?? "");
  const m = before.match(INLINE_AT_TRIGGER_RE);
  if (!m) return null;
  const prefixChar = m[1] || "";
  const token = m[2] || "@";
  const query = m[3] || "";
  return {
    query,
    token,
    prefixChar,
    atIndex: before.length - token.length,
  };
}

export function insertInlineSkillToken(text, caretPos, skillName, { replaceSlashToken = true } = {}) {
  const raw = String(text ?? "");
  const pos = Math.max(0, Math.min(raw.length, Number.isFinite(Number(caretPos)) ? Number(caretPos) : raw.length));
  const cleanName = String(skillName || "").trim().replace(/^\/+/, "");
  if (!cleanName) return { text: raw, caret: pos };
  const before = raw.slice(0, pos);
  const after = raw.slice(pos);
  const token = `/${cleanName}`;
  let baseBefore = before;
  if (replaceSlashToken) {
    const hit = matchInlineSlashTrigger(before);
    if (hit) {
      baseBefore = before.slice(0, hit.slashIndex);
    } else if (!after && before.trim() === "/") {
      baseBefore = "";
    }
  }
  const leadSpace = baseBefore && !OPENING_NO_SPACE_BEFORE_RE.test(baseBefore) ? " " : "";
  if (after.startsWith(" ")) {
    const nextBefore = `${baseBefore}${leadSpace}${token}`;
    return {
      text: `${nextBefore}${after}`,
      caret: nextBefore.length + 1,
    };
  }
  const trailSpace = !after || !NO_SPACE_AFTER_RE.test(after) ? " " : "";
  const nextBefore = `${baseBefore}${leadSpace}${token}${trailSpace}`;
  return {
    text: `${nextBefore}${after}`,
    caret: nextBefore.length,
  };
}

export function extractInlineSkillNames(text, availableSkills = []) {
  const raw = String(text ?? "");
  if (!raw || !raw.includes("/")) return [];
  const byLower = new Map();
  for (const item of Array.isArray(availableSkills) ? availableSkills : []) {
    const name = typeof item === "string" ? item.trim() : String(item?.name || "").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (!byLower.has(key)) byLower.set(key, name);
  }
  if (byLower.size === 0) return [];
  const stripped = raw.replace(/```[\s\S]*?```/g, "\n");
  const out = [];
  const seen = new Set();
  const re = new RegExp(INLINE_SKILL_TOKEN_RE.source, "gi");
  let match = null;
  while ((match = re.exec(stripped)) !== null) {
    const key = String(match[1] || "").trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    const canonical = byLower.get(key);
    if (!canonical) continue;
    seen.add(key);
    out.push(canonical);
  }
  return out;
}
