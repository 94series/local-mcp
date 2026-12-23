/**
 * Shared pure parser and safe renderer for structured release notes across
 * Desktop React, Web Remote Workbench, Android thin shell, and Host Update modal.
 * Never outputs raw untrusted HTML; all text and URLs are escaped/validated.
 */

const TECHNICAL_DETAILS_LABELS = Object.freeze({
  zh: "完整提交明细 (Technical Details)",
  "zh-Hant": "完整提交明細 (Technical Details)",
  en: "Technical Details",
  ja: "コミット詳細 (Technical Details)",
  es: "Detalles técnicos",
  ko: "전체 커밋 내역 (Technical Details)",
  fr: "Détails techniques",
  de: "Technische Details",
  pt: "Detalhes técnicos",
});

const DETAILS_SUMMARY_RE = /^(?:完整提交明细|完整提交明細|Technical Details|コミット詳細|Detalles técnicos|전체 커밋 내역|Détails techniques|Technische Details|Detalhes técnicos)/i;
const SAFE_LINK_RE = /^https?:\/\/[^\s"'<>]+$/i;
const INLINE_TOKEN_RE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\((https?:\/\/[^)\s]+)\))/g;

export function escReleaseHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function getTechnicalDetailsLabel(locale = "zh") {
  const raw = String(locale || "zh").trim();
  if (TECHNICAL_DETAILS_LABELS[raw]) return TECHNICAL_DETAILS_LABELS[raw];
  const base = raw.split("-")[0];
  if (TECHNICAL_DETAILS_LABELS[base]) return TECHNICAL_DETAILS_LABELS[base];
  return TECHNICAL_DETAILS_LABELS.en;
}

export function pickTechnicalDetails(updateStatus) {
  const info = updateStatus?.updateInfo || updateStatus || {};
  const list = info.technicalDetails;
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => String(item || "").trim())
    .filter(Boolean);
}

export function parseInlineTokens(rawText) {
  const text = String(rawText ?? "");
  if (!text) return [];
  const tokens = [];
  let lastIndex = 0;
  INLINE_TOKEN_RE.lastIndex = 0;
  let match = INLINE_TOKEN_RE.exec(text);
  while (match) {
    if (match.index > lastIndex) {
      tokens.push({ type: "text", text: text.slice(lastIndex, match.index) });
    }
    const seg = match[0];
    if (seg.startsWith("**") && seg.endsWith("**") && seg.length > 4) {
      tokens.push({ type: "bold", text: seg.slice(2, -2) });
    } else if (seg.startsWith("`") && seg.endsWith("`") && seg.length > 2) {
      tokens.push({ type: "code", text: seg.slice(1, -1) });
    } else {
      const linkMatch = seg.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
      if (linkMatch && SAFE_LINK_RE.test(linkMatch[2])) {
        tokens.push({ type: "link", text: linkMatch[1], href: linkMatch[2] });
      } else {
        tokens.push({ type: "text", text: seg });
      }
    }
    lastIndex = match.index + seg.length;
    match = INLINE_TOKEN_RE.exec(text);
  }
  if (lastIndex < text.length) {
    tokens.push({ type: "text", text: text.slice(lastIndex) });
  }
  return tokens;
}

function renderInlineHtml(text, classPrefix = "rn") {
  const tokens = parseInlineTokens(text);
  if (tokens.length === 0) return "";
  return tokens
    .map((tok) => {
      if (tok.type === "bold") return `<strong>${escReleaseHtml(tok.text)}</strong>`;
      if (tok.type === "code") return `<code class="${classPrefix}-code">${escReleaseHtml(tok.text)}</code>`;
      if (tok.type === "link") {
        return `<a class="${classPrefix}-link" href="${escReleaseHtml(tok.href)}" target="_blank" rel="noopener noreferrer">${escReleaseHtml(tok.text)}</a>`;
      }
      return escReleaseHtml(tok.text);
    })
    .join("");
}

function normalizeLineArray(input) {
  if (Array.isArray(input)) {
    const lines = [];
    for (const entry of input) {
      const text = String(entry ?? "");
      if (!text.trim()) continue;
      for (const sub of text.split(/\r?\n/)) {
        lines.push(sub);
      }
    }
    return lines;
  }
  if (typeof input === "string" && input.trim()) {
    return input.split(/\r?\n/);
  }
  return [];
}

function stripTagsFromSummary(raw) {
  return String(raw || "")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .trim();
}

/**
 * Convert an array of release note lines or markdown string into safe structured blocks
 * (headings, bullet lists, paragraphs, and collapsed details sections).
 */
export function parseReleaseNotesBlocks(input, { technicalDetails = [], technicalSummary = "" } = {}) {
  const lines = normalizeLineArray(input);
  const blocks = [];
  let currentList = null;
  let currentDetails = null;

  const flushList = () => {
    if (currentList && currentList.items.length > 0) {
      blocks.push(currentList);
    }
    currentList = null;
  };

  for (const rawLine of lines) {
    const line = String(rawLine ?? "").trim();
    if (!line) {
      if (!currentDetails) flushList();
      continue;
    }

    if (/^<details\b[^>]*>$/i.test(line)) {
      flushList();
      currentDetails = { type: "details", summary: technicalSummary || TECHNICAL_DETAILS_LABELS.en, items: [] };
      continue;
    }
    if (/^<summary\b[^>]*>([\s\S]*?)<\/summary>$/i.test(line)) {
      const m = line.match(/^<summary\b[^>]*>([\s\S]*?)<\/summary>$/i);
      const label = stripTagsFromSummary(m ? m[1] : "");
      if (!currentDetails) {
        flushList();
        currentDetails = { type: "details", summary: label || technicalSummary || TECHNICAL_DETAILS_LABELS.en, items: [] };
      } else if (label) {
        currentDetails.summary = label;
      }
      continue;
    }
    if (/^<\/details>$/i.test(line)) {
      if (currentDetails) {
        if (currentDetails.items.length > 0) {
          blocks.push(currentDetails);
        }
        currentDetails = null;
      }
      continue;
    }

    if (currentDetails) {
      const cleaned = line.replace(/^[-*]\s+/, "").trim();
      if (cleaned) currentDetails.items.push(cleaned);
      continue;
    }

    const headingMatch = line.match(/^(#{3,6})\s+(.+)$/);
    if (headingMatch) {
      flushList();
      const level = Math.min(5, Math.max(3, headingMatch[1].length));
      blocks.push({ type: "heading", level, text: headingMatch[2].trim() });
      continue;
    }

    if (/^>\s+/.test(line)) {
      flushList();
      blocks.push({ type: "paragraph", text: line.replace(/^>\s+/, "").trim() });
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      const itemText = line.replace(/^[-*]\s+/, "").trim();
      if (!itemText) continue;
      if (!currentList) currentList = { type: "list", items: [] };
      currentList.items.push(itemText);
      continue;
    }

    // Plain array items (no markdown syntax markers) render as bullet items for consistent changelog UX.
    if (Array.isArray(input) && !/^<\/?[a-z]/i.test(line)) {
      if (!currentList) currentList = { type: "list", items: [] };
      currentList.items.push(line);
      continue;
    }

    flushList();
    blocks.push({ type: "paragraph", text: line });
  }

  flushList();
  if (currentDetails && currentDetails.items.length > 0) {
    blocks.push(currentDetails);
  }

  const extraDetails = Array.isArray(technicalDetails)
    ? technicalDetails.map((s) => String(s || "").trim()).filter(Boolean)
    : [];
  if (extraDetails.length > 0) {
    const alreadyHasDetails = blocks.some(
      (b) => b.type === "details" && DETAILS_SUMMARY_RE.test(b.summary)
    );
    if (!alreadyHasDetails) {
      blocks.push({
        type: "details",
        summary: technicalSummary || TECHNICAL_DETAILS_LABELS.en,
        items: extraDetails,
      });
    }
  }

  return blocks;
}

export function renderReleaseNotesHtml(
  input,
  {
    technicalDetails = [],
    technicalSummary = "",
    locale = "zh",
    classPrefix = "rn",
  } = {}
) {
  const resolvedSummary = technicalSummary || getTechnicalDetailsLabel(locale);
  const blocks = parseReleaseNotesBlocks(input, {
    technicalDetails,
    technicalSummary: resolvedSummary,
  });
  if (blocks.length === 0) return "";
  return blocks
    .map((block) => {
      if (block.type === "heading") {
        const tag = block.level <= 4 ? "h4" : "h5";
        const mod = block.level <= 4 ? "is-section" : "is-group";
        return `<${tag} class="${classPrefix}-heading ${mod}">${renderInlineHtml(block.text, classPrefix)}</${tag}>`;
      }
      if (block.type === "paragraph") {
        return `<p class="${classPrefix}-para">${renderInlineHtml(block.text, classPrefix)}</p>`;
      }
      if (block.type === "list") {
        const itemsHtml = block.items
          .map((item) => `<li>${renderInlineHtml(item, classPrefix)}</li>`)
          .join("");
        return `<ul class="${classPrefix}-list">${itemsHtml}</ul>`;
      }
      if (block.type === "details") {
        const itemsHtml = block.items
          .map((item) => `<li>${renderInlineHtml(item, classPrefix)}</li>`)
          .join("");
        return `<details class="${classPrefix}-details"><summary class="${classPrefix}-details-summary">${escReleaseHtml(block.summary)}</summary><ul class="${classPrefix}-details-list">${itemsHtml}</ul></details>`;
      }
      return "";
    })
    .filter(Boolean)
    .join("");
}
