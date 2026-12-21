// Copyright (c) 2026 Lovecast Inc. — Adapted from stablyai/orca (MIT License).
// See THIRD_PARTY_NOTICES.md for the full license text.
//
// First-run onboarding rules for a newly created Bot: rides the Bot's initial Home Chat turn(s)
// until one real turn completes, then turns itself off so later turns stay lean.

import { getBotTemplate } from "./templates.js";

export function isBotInFirstRun(bot) {
  return Boolean(bot && bot.enabled !== false && bot.firstRun === true);
}

export function buildFirstRunPromptBlock(bot) {
  if (!isBotInFirstRun(bot)) return "";
  const tpl = bot.templateId ? getBotTemplate(bot.templateId) : null;
  if (tpl) {
    return [
      "[Bot First Run]",
      `You were created from the "${tpl.name}" template. ${tpl.firstChat}`,
      "Your template schedules start turned off (paused). Do not claim they are running until the owner turns them on.",
      "Do one small useful piece of the owner's first request right away, show the result, and confirm what repo/channel/rules to save in SOUL.md and MEMORY.md.",
    ].join("\n");
  }
  return [
    "[Bot First Run]",
    "You are a newly created Bot meeting your owner for the first time.",
    "Greet briefly, ask what real task to work on first, then do one small piece of that task right away and show the result.",
    "After delivering that first small result, write down your role and preferences in SOUL.md and durable facts in MEMORY.md.",
  ].join("\n");
}

export function buildFirstRunGreeting(bot) {
  if (!bot) return null;
  const tpl = bot.templateId ? getBotTemplate(bot.templateId) : null;
  if (tpl) {
    return {
      title: tpl.name,
      prompt: tpl.firstChat,
      schedulesOff: (tpl.schedules || []).length > 0,
      suggestions: (tpl.example || []).length
        ? [`Run a first check for: ${tpl.name}`]
        : [`Help me get started with ${tpl.name}`],
    };
  }
  return {
    title: bot.name || "Bot",
    prompt: "Give me one real task. I will do a small piece first, show you the result, then write down my role in SOUL.md.",
    schedulesOff: false,
    suggestions: [
      "Summarize recent changes in this project and list what needs review.",
      "Check failing tests or risky areas in this workspace.",
    ],
  };
}

export function completeFirstRunIfEligible(store, botId, taskStatus) {
  if (!store || !botId) return false;
  if (!["completed"].includes(String(taskStatus || ""))) return false;
  const bot = store.get(botId);
  if (!bot || bot.firstRun !== true) return false;
  store.update(botId, { firstRun: false });
  return true;
}
