// Localized overlays for the 24 built-in Bot templates.
// English source fields remain in src/bots/templates.js and serve as the fallback for any missing key.

import { normalizeUiLocale } from "../../ui/copy.js";
import ZH from "./zh.js";
import ZH_HANT from "./zh-Hant.js";
import JA from "./ja.js";
import KO from "./ko.js";
import ES from "./es.js";
import FR from "./fr.js";
import DE from "./de.js";
import PT from "./pt.js";

export const BOT_TEMPLATE_TRANSLATIONS = Object.freeze({
  zh: ZH,
  "zh-Hant": ZH_HANT,
  ja: JA,
  ko: KO,
  es: ES,
  fr: FR,
  de: DE,
  pt: PT,
});

export function localizeBotTemplate(template, rawLang = "") {
  if (!template) return null;
  const lang = normalizeUiLocale(rawLang || "en");
  if (lang === "en") return template;
  const dict = BOT_TEMPLATE_TRANSLATIONS[lang];
  const overlay = dict?.[template.id];
  if (!overlay) return template;

  const schedules = (template.schedules || []).map((s) => {
    const sOv = overlay.schedules?.[s.id];
    if (!sOv) return s;
    return {
      ...s,
      ...(sOv.when ? { when: sOv.when } : {}),
      ...(sOv.what ? { what: sOv.what } : {}),
    };
  });

  const events = (template.events || []).map((ev) => {
    const eOv = overlay.events?.[ev.id];
    if (!eOv) return ev;
    return {
      ...ev,
      ...(eOv.name ? { name: eOv.name } : {}),
    };
  });

  return {
    ...template,
    localizedLang: lang,
    name: overlay.name || template.name,
    line: overlay.line || template.line,
    firstChat: overlay.firstChat || template.firstChat,
    watches: overlay.watches || template.watches,
    does: overlay.does || template.does,
    reports: overlay.reports || template.reports,
    ...(template.needsSetup ? { needsSetup: overlay.needsSetup || template.needsSetup } : {}),
    example: Array.isArray(overlay.example) && overlay.example.length > 0 ? overlay.example : template.example,
    schedules,
    events,
  };
}
