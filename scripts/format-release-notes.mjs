import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function buildReleaseNotesMarkdown({
  tagName,
  repoUrl = "https://github.com/ssesweb/local-mcp",
  versionMeta = {},
  checksumLines = [],
} = {}) {
  const cleanRepo = String(repoUrl || "https://github.com/ssesweb/local-mcp")
    .replace(/^git\+/, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
  const tag = String(tagName || `v${versionMeta.version || "0.1.0"}`).trim();
  const ver = tag.replace(/^v/i, "");
  const dlBase = `${cleanRepo}/releases/download/${tag}`;

  const winMsiName = `LocalMCP-${ver}-win-x64.msi`;
  const macDmgName = `LocalMCP-${ver}-mac-arm64.dmg`;
  const winZipName = `LocalMCP-${ver}-win-x64-portable.zip`;

  const winMsiUrl = `${dlBase}/${winMsiName}`;
  const macDmgUrl = `${dlBase}/${macDmgName}`;
  const winZipUrl = `${dlBase}/${winZipName}`;

  const zhNotes = Array.isArray(versionMeta?.notesI18n?.zh) && versionMeta.notesI18n.zh.length > 0
    ? versionMeta.notesI18n.zh
    : Array.isArray(versionMeta?.notes)
      ? versionMeta.notes
      : [];
  const enNotes = Array.isArray(versionMeta?.notesI18n?.en) && versionMeta.notesI18n.en.length > 0
    ? versionMeta.notesI18n.en
    : zhNotes;
  const jaNotes = Array.isArray(versionMeta?.notesI18n?.ja) && versionMeta.notesI18n.ja.length > 0
    ? versionMeta.notesI18n.ja
    : enNotes;

  const lines = [];

  // Top: Language-neutral direct downloads + 1-line install
  lines.push("| Platform | Download | Notes |");
  lines.push("| :--- | :--- | :--- |");
  lines.push(`| **Windows** | [**${winMsiName}**](${winMsiUrl}) | Windows 10/11 (x64) |`);
  lines.push(`| **macOS** | [**${macDmgName}**](${macDmgUrl}) | Apple Silicon (arm64) |`);
  lines.push(`| **Windows Portable** | [**${winZipName}**](${winZipUrl}) | Portable ZIP |`);
  lines.push("");
  lines.push("**macOS**");
  lines.push("```bash");
  lines.push("curl -fsSL https://raw.githubusercontent.com/ssesweb/local-mcp/main/scripts/install.sh | bash");
  lines.push("```");
  lines.push("");
  lines.push("**Windows (PowerShell)**");
  lines.push("```powershell");
  lines.push("irm https://raw.githubusercontent.com/ssesweb/local-mcp/main/scripts/install.ps1 | iex");
  lines.push("```");
  lines.push("");

  // 1. English changelog
  lines.push("<details>");
  lines.push("<summary><b>English — Release Notes</b></summary>");
  lines.push("");
  for (const item of enNotes) {
    lines.push(`- ${String(item).trim()}`);
  }
  lines.push("");
  lines.push("</details>");
  lines.push("");

  // 2. Simplified Chinese changelog
  lines.push("<details>");
  lines.push("<summary><b>简体中文 — 更新说明</b></summary>");
  lines.push("");
  for (const item of zhNotes) {
    lines.push(`- ${String(item).trim()}`);
  }
  lines.push("");
  lines.push("</details>");
  lines.push("");

  // 3. Japanese changelog
  lines.push("<details>");
  lines.push("<summary><b>日本語 — 更新内容</b></summary>");
  lines.push("");
  for (const item of jaNotes) {
    lines.push(`- ${String(item).trim()}`);
  }
  lines.push("");
  lines.push("</details>");

  const cleanSums = (Array.isArray(checksumLines) ? checksumLines : [])
    .map((l) => String(l || "").trim())
    .filter(Boolean);
  if (cleanSums.length > 0) {
    lines.push("");
    lines.push("<details>");
    lines.push("<summary><b>SHA-256 Checksums</b></summary>");
    lines.push("");
    lines.push("```text");
    for (const s of cleanSums) {
      lines.push(s);
    }
    lines.push("```");
    lines.push("");
    lines.push("</details>");
  }

  return lines.join("\n") + "\n";
}

const COMMIT_TYPE_LABELS = {
  feat: { zh: "新增", en: "Feat", ja: "新機能" },
  fix: { zh: "修复", en: "Fix", ja: "修正" },
  perf: { zh: "性能", en: "Perf", ja: "高速化" },
  refactor: { zh: "重构", en: "Refactor", ja: "改善" },
  docs: { zh: "文档", en: "Docs", ja: "文書" },
  chore: { zh: "维护", en: "Chore", ja: "保守" },
  test: { zh: "测试", en: "Test", ja: "テスト" },
  style: { zh: "样式", en: "Style", ja: "UI" },
};

/**
 * Build rich trilingual preview changelog notes, summary, highlights, and markdown
 * from git commits since the previous preview/stable tag.
 */
export function buildPreviewChangelogNotes({
  commits = [],
  previewVersion = "",
  shortSha = "",
  builtTargets = [],
  prevTag = "",
  repoUrl = "https://github.com/ssesweb/local-mcp",
  maxItems = 6,
} = {}) {
  const cleanRepo = String(repoUrl || "https://github.com/ssesweb/local-mcp")
    .replace(/^git\+/, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
  const pv = String(previewVersion || "").trim();
  const sha = String(shortSha || "").trim();
  const targetsStr = (Array.isArray(builtTargets) ? builtTargets : []).filter(Boolean).join(",");

  const parsed = [];
  const seenSubjects = new Set();
  for (const raw of Array.isArray(commits) ? commits : []) {
    const shaToken = typeof raw === "string" ? "" : String(raw?.sha || "").trim().slice(0, 7);
    const subjectRaw = typeof raw === "string" ? raw : String(raw?.subject || "");
    const subject = subjectRaw.trim();
    if (!subject) continue;
    const m = subject.match(/^(feat|fix|perf|refactor|docs|chore|test|style)(?:\(([^)]+)\))?:\s*(.+)$/i);
    const type = m ? m[1].toLowerCase() : "other";
    const scope = m && m[2] ? m[2].trim() : "";
    const text = (m ? m[3] : subject).trim();
    const dedupeKey = text.toLowerCase();
    if (!text || seenSubjects.has(dedupeKey)) continue;
    seenSubjects.add(dedupeKey);
    const isNoise = type === "chore" && /^(?:merge|release|bump|sync)/i.test(scope || text);
    parsed.push({ sha: shaToken, type, scope, text, isNoise });
  }

  const primary = parsed.filter((c) => !c.isNoise);
  const chosen = (primary.length > 0 ? primary : parsed).slice(0, Math.max(1, Number(maxItems) || 6));

  if (chosen.length === 0) {
    const zhFallback = `预览版 ${pv}（提交 ${sha}${targetsStr ? `，构建端: ${targetsStr}` : ""}）`;
    const enFallback = `Preview ${pv} (commit ${sha}${targetsStr ? `, targets: ${targetsStr}` : ""})`;
    const jaFallback = `プレビュー版 ${pv}（コミット ${sha}${targetsStr ? `、対象: ${targetsStr}` : ""}）`;
    return {
      summary: zhFallback,
      highlights: [zhFallback],
      notes: [enFallback],
      notesI18n: { zh: [zhFallback], en: [enFallback], ja: [jaFallback] },
      markdown: `- ${enFallback}\n`,
    };
  }

  const fmtLine = (c, lang) => {
    const lbl = COMMIT_TYPE_LABELS[c.type]?.[lang];
    const tag = lbl ? `[${lbl}] ` : "";
    const suffix = c.sha ? ` (${c.sha})` : "";
    return `${tag}${c.text}${suffix}`;
  };

  const zhNotes = chosen.map((c) => fmtLine(c, "zh"));
  const enNotes = chosen.map((c) => fmtLine(c, "en"));
  const jaNotes = chosen.map((c) => fmtLine(c, "ja"));

  const zhSummary = prevTag
    ? `较 ${prevTag} 共 ${chosen.length} 项更新（${sha}）`
    : `预览版 ${pv} 共 ${chosen.length} 项更新（${sha}）`;

  const mdLines = chosen.map((c) => {
    const lbl = COMMIT_TYPE_LABELS[c.type]?.en || "Change";
    const scopePart = c.scope ? `(${c.scope})` : "";
    const shaLink = c.sha ? ` ([\`${c.sha}\`](${cleanRepo}/commit/${c.sha}))` : "";
    return `- **${lbl}${scopePart}**: ${c.text}${shaLink}`;
  });

  return {
    summary: zhSummary,
    highlights: zhNotes.slice(0, 5),
    notes: enNotes,
    notesI18n: {
      zh: zhNotes,
      en: enNotes,
      ja: jaNotes,
    },
    markdown: `${mdLines.join("\n")}\n`,
  };
}

function parseArgs(argv) {
  const opts = {
    tag: "",
    sums: "",
    out: "",
    versionJson: path.join(ROOT, "version.json"),
    packageJson: path.join(ROOT, "package.json"),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--tag" && argv[i + 1]) opts.tag = argv[++i];
    else if (arg === "--sums" && argv[i + 1]) opts.sums = argv[++i];
    else if (arg === "--out" && argv[i + 1]) opts.out = argv[++i];
    else if (arg === "--version-json" && argv[i + 1]) opts.versionJson = argv[++i];
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  const pkg = existsSync(opts.packageJson) ? JSON.parse(readFileSync(opts.packageJson, "utf8")) : {};
  const vj = existsSync(opts.versionJson) ? JSON.parse(readFileSync(opts.versionJson, "utf8")) : {};
  const tagName = opts.tag || `v${pkg.version || vj.version || "0.1.0"}`;
  const checksumLines = opts.sums && existsSync(opts.sums)
    ? readFileSync(opts.sums, "utf8").split(/\r?\n/)
    : [];
  const md = buildReleaseNotesMarkdown({
    tagName,
    repoUrl: pkg.repository?.url || "https://github.com/ssesweb/local-mcp",
    versionMeta: vj,
    checksumLines,
  });
  if (opts.out) {
    writeFileSync(opts.out, md, "utf8");
    console.log(`Wrote formatted trilingual release notes for ${tagName} to ${opts.out}`);
  } else {
    process.stdout.write(md);
  }
}
