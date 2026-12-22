// Copyright (c) 2026 Lovecast Inc. — Adapted from stablyai/orca (MIT License).
// See THIRD_PARTY_NOTICES.md for the full license text.
//
// Backend helpers for the 24 built-in Bot templates (single source of truth in src/ui/public/bot-templates-catalog.js).

import {
  BOT_CONNECTOR_NAMES,
  BOT_TEMPLATE_CATEGORIES,
  BOT_TEMPLATE_SKILLS,
  BOT_TEMPLATES,
} from "../ui/public/bot-templates-catalog.js";
import { normalizeUiLocale } from "../ui/copy.js";
import { localizeBotTemplate } from "./templates-i18n/index.js";

export {
  BOT_CONNECTOR_NAMES,
  BOT_TEMPLATE_CATEGORIES,
  BOT_TEMPLATE_SKILLS,
  BOT_TEMPLATES,
  localizeBotTemplate,
};

export function getBotTemplate(id, lang = "") {
  const key = String(id || "").trim();
  if (!key) return null;
  const tpl = BOT_TEMPLATES.find((entry) => entry.id === key) || null;
  return tpl && lang ? localizeBotTemplate(tpl, lang) : tpl;
}

export function listBotTemplates({ category = "", query = "", lang = "" } = {}) {
  const cat = String(category || "").trim().toLowerCase();
  const q = String(query || "").trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const locale = lang ? normalizeUiLocale(lang) : "en";
  return BOT_TEMPLATES.filter((tpl) => {
    if (cat && cat !== "all" && tpl.category !== cat) return false;
    if (!tokens.length) return true;
    const loc = locale === "en" ? tpl : localizeBotTemplate(tpl, locale);
    const hay = [
      tpl.id,
      tpl.name,
      tpl.line,
      tpl.zh?.name || "",
      tpl.zh?.line || "",
      tpl.category,
      tpl.does,
      tpl.watches,
      tpl.reports,
      loc.name,
      loc.line,
      loc.does,
      loc.watches,
      loc.reports,
      ...(tpl.connectors || []),
    ]
      .join(" ")
      .toLowerCase();
    return tokens.every((tok) => hay.includes(tok));
  }).map((tpl) => (locale === "en" ? tpl : localizeBotTemplate(tpl, locale)));
}

export function buildTemplateSoulMarkdown(template, botName = "") {
  const name = String(botName || template?.name || "Bot").trim();
  if (!template) {
    return `# ${name}\n\n`;
  }
  const lines = [
    `# ${name}`,
    "",
    template.line,
    "",
    "## Watches",
    `- ${template.watches}`,
    "",
    "## Does",
    `- ${template.does}`,
    "",
    "## Reports",
    `- ${template.reports}`,
  ];
  if (template.skills?.length) {
    lines.push("", "## Skills", ...template.skills.map((s) => `- ${s}`));
  }
  if (template.needsSetup) {
    lines.push("", "## Notes", `- ${template.needsSetup}`);
  }
  return `${lines.join("\n")}\n`;
}

export function buildStarterSoulMarkdown(botName = "", purpose = "") {
  const name = String(botName || "Bot").trim();
  const desc = String(purpose || "").trim();
  return desc ? `# ${name}\n\n${desc}\n` : `# ${name}\n\n`;
}

export const BOT_MEMORY_SEED = "# Memory\n\nOne line per durable fact. Date new entries and never store secrets.\n";

export function buildTemplateAutomations(template) {
  if (!template) return [];
  const items = [];
  for (const s of template.schedules || []) {
    items.push({
      id: `sched:${template.id}:${s.id}`,
      kind: "schedule",
      name: s.what || s.when,
      when: s.when,
      cron: s.rrule,
      prompt: s.prompt,
      enabled: false,
      sourceTemplateId: template.id,
    });
  }
  for (const e of template.events || []) {
    items.push({
      id: `event:${template.id}:${e.id}`,
      kind: "event",
      name: e.name,
      source: e.source,
      event: e.event,
      prompt: e.prompt,
      enabled: false,
      sourceTemplateId: template.id,
    });
  }
  return items;
}
