// Copyright (c) 2026 Lovecast Inc. — Adapted from stablyai/orca (MIT License).
// See THIRD_PARTY_NOTICES.md for the full license text.
//
// Zero-dependency 5-field cron matcher and Bot-level automation dispatcher.
// Automations default to enabled: false and never run while paused.

function parseCronField(field, min, max) {
  const s = String(field || "").trim();
  if (!s) return null;
  const set = new Set();
  for (const part of s.split(",")) {
    const seg = part.trim();
    if (!seg) return null;
    const [rangePart, stepPart] = seg.split("/");
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step <= 0 || step > max - min + 1) return null;
    let start = min;
    let end = max;
    if (rangePart !== "*") {
      if (rangePart.includes("-")) {
        const [a, b] = rangePart.split("-").map(Number);
        if (!Number.isInteger(a) || !Number.isInteger(b) || a < min || b > max || a > b) return null;
        start = a;
        end = b;
      } else {
        const n = Number(rangePart);
        if (!Number.isInteger(n) || n < min || n > max) return null;
        start = n;
        end = n;
      }
    }
    for (let v = start; v <= end; v += step) set.add(v);
  }
  return set;
}

export function matchesCron(expr, date = new Date()) {
  const parts = String(expr || "").trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const minute = parseCronField(parts[0], 0, 59);
  const hour = parseCronField(parts[1], 0, 23);
  const dom = parseCronField(parts[2], 1, 31);
  const month = parseCronField(parts[3], 1, 12);
  const dow = parseCronField(parts[4], 0, 6);
  if (!minute || !hour || !dom || !month || !dow) return false;
  return (
    minute.has(date.getMinutes()) &&
    hour.has(date.getHours()) &&
    dom.has(date.getDate()) &&
    month.has(date.getMonth() + 1) &&
    dow.has(date.getDay())
  );
}

export function findDueAutomations(automations = [], date = new Date()) {
  const nowMin = Math.floor(date.getTime() / 60000);
  return (Array.isArray(automations) ? automations : []).filter((item) => {
    if (!item || item.enabled !== true || item.kind !== "schedule" || !item.cron) return false;
    const lastMin = item.lastRunAt ? Math.floor(Number(item.lastRunAt) / 60000) : -1;
    if (lastMin === nowMin) return false;
    return matchesCron(item.cron, date);
  });
}

export function matchEventAutomations(automations = [], { source = "", event = "" } = {}) {
  const src = String(source || "").trim().toLowerCase();
  const evt = String(event || "").trim().toLowerCase();
  return (Array.isArray(automations) ? automations : []).filter((item) => {
    if (!item || item.enabled !== true || item.kind !== "event") return false;
    const itemSrc = String(item.source || "").trim().toLowerCase();
    const itemEvt = String(item.event || "").trim().toLowerCase();
    if (itemSrc && itemSrc !== src) return false;
    if (itemEvt && itemEvt !== "*" && itemEvt !== evt) return false;
    return true;
  });
}
