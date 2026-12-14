import { getUiCopy } from "/assets/copy.js";
import { escHtml as esc, renderMarkdown } from "/assets/markdown.js";
import { highlightCode } from "/assets/syntax-highlight.js";

globalThis.__lmcpHighlightCode = highlightCode;

const ICON_ATTR =
  'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"';

const ICONS = {
  terminal: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"></polyline><line x1="12" y1="19" x2="20" y2="19"></line></svg>`,
  sun: `<svg width="15" height="15" ${ICON_ATTR}><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path></svg>`,
  moon: `<svg width="15" height="15" ${ICON_ATTR}><path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"></path></svg>`,
  file: `<svg width="14" height="14" ${ICON_ATTR}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>`,
  image: `<svg width="14" height="14" ${ICON_ATTR}><rect x="3" y="3" width="18" height="18" rx="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>`,
  download: `<svg width="14" height="14" ${ICON_ATTR}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>`,
  close: `<svg width="15" height="15" ${ICON_ATTR}><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`,
  chevronRight: `<svg width="14" height="14" ${ICON_ATTR}><polyline points="9 18 15 12 9 6"></polyline></svg>`,
  layers: `<svg width="14" height="14" ${ICON_ATTR}><polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline><polyline points="2 12 12 17 22 12"></polyline></svg>`,
  copy: `<svg width="13" height="13" ${ICON_ATTR}><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`,
  code: `<svg width="14" height="14" ${ICON_ATTR}><polyline points="16 18 22 12 16 6"></polyline><polyline points="8 6 2 12 8 18"></polyline></svg>`,
  eye: `<svg width="14" height="14" ${ICON_ATTR}><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`,
};

const token = document.querySelector('meta[name="lmcp-share-token"]')?.getAttribute("content") || "";
const initialLang = document.querySelector('meta[name="lmcp-share-lang"]')?.getAttribute("content") || "zh";
const copyBundle = getUiCopy(initialLang);
const S = copyBundle.share || {};

const state = {
  loading: true,
  error: "",
  errorCode: "",
  share: null,
  drawerOpen: false,
  drawerMode: "list",
  activeArtifactId: "",
  activeArtifactLine: 0,
  activeArtifactEndLine: 0,
  artifactLoading: false,
  artifactError: "",
  artifactData: null,
  artifactViewTab: "preview",
  expandedGroups: new Set(),
  lastUpdatedAt: "",
  pollTimer: null,
};

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatExpiry(iso) {
  if (!iso) return S.metaNeverExpires || "No expiration";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const text = d.toLocaleString(undefined, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    return String(S.metaExpires || "Expires {time}").replace("{time}", text);
  } catch {
    return iso;
  }
}

function actionLabel(type) {
  const map = S.actions || {};
  return map[type] || map.tool || "Use tool";
}

function isDarkTheme() {
  return document.documentElement.classList.contains("dark");
}

function toggleTheme() {
  const nextDark = !isDarkTheme();
  const next = nextDark ? "dark" : "light";
  document.documentElement.classList.toggle("dark", nextDark);
  document.documentElement.dataset.themeMode = next;
  document.documentElement.style.colorScheme = next;
  try {
    localStorage.setItem("lmcp_ui_theme", next);
  } catch {}
  render();
}

function extractArtifactIdFromPath(filePath) {
  const m = /^\/artifacts\/([^/]+)\//.exec(String(filePath || ""));
  return m ? decodeURIComponent(m[1]) : "";
}

function resolveSharedImageUrl(filePath) {
  const artId = extractArtifactIdFromPath(filePath);
  if (!artId || !token) return null;
  const base = `/api/share/${encodeURIComponent(token)}/artifact/${encodeURIComponent(artId)}/raw`;
  return {
    src: `${base}?mode=preview&w=1600`,
    rawSrc: `${base}?mode=raw`,
    deferSrc: false,
  };
}

function renderProcessGroup(group, idx) {
  const gKey = `pg_${idx}`;
  const isOpen = state.expandedGroups.has(gKey);
  const cats = (Array.isArray(group.categories) ? group.categories : [])
    .slice(0, 3)
    .map((c) => `${actionLabel(c.category)} ${c.count}`)
    .join(" · ");
  let summary = "";
  if (group.active) {
    const verb =
      group.latestSummary?.variant === "thinking"
        ? S.thoughtSummary || "Thought process"
        : actionLabel(group.latestSummary?.variant);
    summary = `${S.stepsRunning || "Working"} · ${verb}`;
  } else if (group.count > 0) {
    const head = String(S.stepsDoneTpl || "Completed {n} steps").replace("{n}", String(group.count));
    summary = cats ? `${head}（${cats}）` : head;
  } else {
    summary = S.thoughtSummary || "Thought process";
  }

  const stepsHtml = isOpen
    ? `<div class="share-proc-steps">
        ${(Array.isArray(group.steps) ? group.steps : [])
          .map((st) => {
            if (st.stepKind === "commentary") {
              return `<div class="share-proc-note md-body">${renderMarkdown(st.text || "", {
                resolveLocalImageUrl: resolveSharedImageUrl,
                copyLabel: copyBundle.session?.copyText || "Copy",
              })}</div>`;
            }
            const errCls = st.status === "error" && !st.recovered ? " is-error" : st.status === "running" ? " is-running" : "";
            return `<div class="share-proc-step${errCls}"><span class="share-step-dot"></span><span>${esc(actionLabel(st.actionType))}</span></div>`;
          })
          .join("")}
      </div>`
    : "";

  return `
    <div class="share-proc-group${isOpen ? " is-open" : ""}">
      <button type="button" class="share-proc-toggle" data-action="toggle-group" data-group-key="${esc(gKey)}">
        <span class="share-proc-chevron">${ICONS.chevronRight}</span>
        <span>${esc(summary)}</span>
      </button>
      ${stepsHtml}
    </div>
  `;
}

function renderTimelineItem(item, idx) {
  const mdOpts = {
    resolveLocalImageUrl: resolveSharedImageUrl,
    copyLabel: copyBundle.session?.copyText || "Copy",
  };
  if (item.kind === "user") {
    const bodyHtml = renderMarkdown(item.text || "", mdOpts);
    const attHtml =
      Array.isArray(item.attachments) && item.attachments.length > 0
        ? `<div class="share-msg-attachments">${item.attachments
            .map(
              (a) =>
                `<button type="button" class="md-file-link" data-action="open-artifact" data-artifact-id="${esc(a.id)}">${
                  a.mediaKind === "image" ? ICONS.image : ICONS.file
                }<span class="md-file-link-text">${esc(a.name)}</span></button>`
            )
            .join("")}</div>`
        : "";
    return `<article class="share-msg share-msg-user"><div class="share-user-bubble"><div class="md-body">${bodyHtml}</div>${attHtml}</div></article>`;
  }
  if (item.kind === "assistant") {
    const bodyHtml = renderMarkdown(item.text || "", mdOpts);
    return `<article class="share-msg share-msg-assistant"><div class="md-body">${bodyHtml}</div></article>`;
  }
  if (item.kind === "process_group") {
    return renderProcessGroup(item, idx);
  }
  return "";
}

function renderCodeLines(text, ext, line, endLine) {
  const lang = String(ext || "").replace(/^\./, "");
  const lines = String(text || "").split(/\r?\n/);
  const startHit = Number(line || 0);
  const endHit = Math.max(startHit, Number(endLine || 0));
  return `<div class="share-code-view">${lines
    .map((rawLine, i) => {
      const num = i + 1;
      const hi = startHit > 0 && num >= startHit && num <= endHit;
      const highlighted = highlightCode(rawLine, { lang });
      return `<div class="share-code-line${hi ? " is-highlight" : ""}" data-line="${num}"><span class="share-code-num">${num}</span><span class="share-code-text">${highlighted || " "}</span></div>`;
    })
    .join("")}</div>`;
}

function renderArtifactDrawer() {
  if (!state.drawerOpen || !state.share) return "";
  const artifacts = Array.isArray(state.share.artifacts) ? state.share.artifacts : [];
  let headTitle = S.artifactsBtn || "Artifacts";
  let extraHeadBtns = "";
  let bodyHtml = "";

  if (state.drawerMode === "list") {
    bodyHtml =
      artifacts.length === 0
        ? `<div class="share-drawer-empty">${esc(S.noArtifacts || "No previewable artifacts")}</div>`
        : `<div class="share-art-list">${artifacts
            .map(
              (a) => `
                <button type="button" class="share-art-row" data-action="open-artifact" data-artifact-id="${esc(a.id)}">
                  <span class="share-art-icon">${a.mediaKind === "image" ? ICONS.image : ICONS.file}</span>
                  <span class="share-art-name">${esc(a.name)}</span>
                  <span class="share-art-size">${esc(formatBytes(a.size))}</span>
                </button>
              `
            )
            .join("")}</div>`;
  } else {
    const meta = artifacts.find((a) => a.id === state.activeArtifactId);
    headTitle = state.artifactData?.name || meta?.name || state.activeArtifactId;
    if (state.artifactData?.kind === "html" || state.artifactData?.isMarkdown) {
      const nextTab = state.artifactViewTab === "source" ? "preview" : "source";
      extraHeadBtns += `<button type="button" class="btn btn-compact" data-action="toggle-artifact-tab" data-tab="${esc(nextTab)}">${
        nextTab === "source" ? ICONS.code : ICONS.eye
      }<span>${esc(nextTab === "source" ? copyBundle.workbench?.fileSource || "Source" : copyBundle.workbench?.filePreview || "Preview")}</span></button>`;
    }
    if (state.artifactData?.downloadUrl && state.share.allowDownload !== false) {
      extraHeadBtns += `<a class="btn btn-compact" href="${esc(state.artifactData.downloadUrl)}" download>${ICONS.download}<span>${esc(S.downloadBtn || "Download")}</span></a>`;
    }
    if (artifacts.length > 1) {
      extraHeadBtns = `<button type="button" class="btn btn-compact" data-action="open-artifacts-list">${ICONS.layers}<span>${esc(S.artifactsBtn || "Artifacts")}</span></button>${extraHeadBtns}`;
    }

    if (state.artifactLoading) {
      bodyHtml = `<div class="share-drawer-empty"><span class="status-dot" style="background:var(--gold)"></span><span>${esc(copyBundle.session?.loadingDetail || "Loading...")}</span></div>`;
    } else if (state.artifactError) {
      bodyHtml = `<div class="share-drawer-empty">${esc(state.artifactError)}</div>`;
    } else if (state.artifactData) {
      const d = state.artifactData;
      if (d.kind === "image") {
        bodyHtml = `<div class="share-art-media"><img class="share-art-img" src="${esc(d.previewUrl || d.rawUrl)}" alt="${esc(d.name)}" /></div>`;
      } else if (d.kind === "video") {
        bodyHtml = `<div class="share-art-media"><video class="share-art-video" controls preload="metadata" src="${esc(d.streamUrl)}"></video></div>`;
      } else if (d.kind === "audio") {
        bodyHtml = `<div class="share-art-media"><audio class="share-art-audio" controls preload="metadata" src="${esc(d.streamUrl)}"></audio></div>`;
      } else if (d.kind === "pdf") {
        bodyHtml = `<iframe class="share-art-iframe" src="${esc(d.previewUrl)}" title="${esc(d.name)}"></iframe>`;
      } else if (d.kind === "html") {
        if (state.artifactViewTab === "source") {
          bodyHtml = renderCodeLines(d.content || "", d.ext || ".html", state.activeArtifactLine, state.activeArtifactEndLine);
        } else {
          bodyHtml = `<iframe class="share-art-iframe is-sandbox" sandbox="" srcdoc="${esc(d.content || "")}" title="${esc(d.name)}"></iframe>`;
        }
      } else if (d.kind === "text") {
        if (d.isMarkdown && state.artifactViewTab !== "source") {
          bodyHtml = `<div class="share-art-md md-body">${renderMarkdown(d.content || "", {
            resolveLocalImageUrl: resolveSharedImageUrl,
            copyLabel: copyBundle.session?.copyText || "Copy",
          })}</div>`;
        } else {
          bodyHtml = renderCodeLines(d.content || "", d.ext || "", state.activeArtifactLine, state.activeArtifactEndLine);
        }
      } else {
        bodyHtml = `
          <div class="share-drawer-empty">
            <div>${esc(d.name)} (${esc(formatBytes(d.size))})</div>
            ${
              d.downloadUrl && state.share.allowDownload !== false
                ? `<a class="btn btn-gold" href="${esc(d.downloadUrl)}" download>${ICONS.download}<span>${esc(S.downloadBtn || "Download")}</span></a>`
                : `<div>${esc(S.downloadDisabled || "Preview-only share")}</div>`
            }
          </div>
        `;
      }
    }
  }

  return `
    <div class="modal-backdrop share-drawer-backdrop" data-action="close-drawer">
      <div class="modal-card share-drawer-card" data-stop-prop="1">
        <div class="modal-head hg-hatch">
          <div class="modal-head-left">
            <span class="modal-tag">[ ARTIFACT ]</span>
            <h3 class="modal-title">${esc(headTitle)}</h3>
          </div>
          <div class="share-drawer-actions">
            ${extraHeadBtns}
            <button type="button" class="btn btn-icon btn-compact" data-action="close-drawer" aria-label="${esc(S.closeBtn || "Close")}">${ICONS.close}</button>
          </div>
        </div>
        <div class="modal-body share-drawer-body">${bodyHtml}</div>
      </div>
    </div>
  `;
}

function render() {
  const root = document.getElementById("share-root");
  if (!root) return;

  if (state.loading) {
    root.innerHTML = `<div class="share-loading-state"><span class="status-dot" style="background:var(--gold)"></span><span>${esc(copyBundle.session?.loadingDetail || "Loading...")}</span></div>`;
    return;
  }

  if (state.error || !state.share) {
    root.innerHTML = `
      <main class="share-unavailable-wrap">
        <section class="share-unavailable-card">
          <div class="share-unavailable-head"><span class="share-kicker">${esc(state.errorCode === "PUBLIC_SHARE_DISABLED" ? "403 // SHARE DISABLED" : "404 // SHARE UNAVAILABLE")}</span></div>
          <div class="share-unavailable-body">
            <h1 class="share-unavailable-title">${esc(state.error || "Unavailable")}</h1>
            <div class="share-unavailable-foot">${esc(S.redactedFooter || "")}</div>
          </div>
        </section>
      </main>
    `;
    return;
  }

  const share = state.share;
  const artifacts = Array.isArray(share.artifacts) ? share.artifacts : [];
  const badgeText = share.sourceArchived
    ? S.archivedBadge || "SOURCE ARCHIVED"
    : share.mode === "live"
      ? S.liveBadge || "LIVE · READ-ONLY"
      : S.readonlyBadge || "READ-ONLY";
  const badgeCls = share.sourceArchived ? " is-archived" : share.mode === "live" ? " is-live" : "";
  const timelineHtml = (Array.isArray(share.timeline) ? share.timeline : [])
    .map((item, idx) => renderTimelineItem(item, idx))
    .join("");

  root.innerHTML = `
    <header class="share-topbar">
      <div class="share-topbar-left">
        <span class="share-brand-box">${ICONS.terminal}</span>
        <div class="share-title-block">
          <h1 class="share-title">${esc(share.title || "Shared Conversation")}</h1>
          <div class="share-meta-row">
            <span class="share-badge${badgeCls}">${esc(badgeText)}</span>
            <span class="share-meta-item">${esc(formatExpiry(share.expiresAt))}</span>
          </div>
        </div>
      </div>
      <div class="share-topbar-actions">
        ${
          artifacts.length > 0
            ? `<button type="button" class="btn btn-compact" data-action="open-artifacts-list">${ICONS.layers}<span>${esc(S.artifactsBtn || "Artifacts")} (${artifacts.length})</span></button>`
            : ""
        }
        <button type="button" class="btn btn-icon btn-compact" data-action="toggle-theme" title="${esc(S.themeBtn || "Theme")}" aria-label="${esc(S.themeBtn || "Theme")}">${
          isDarkTheme() ? ICONS.sun : ICONS.moon
        }</button>
      </div>
    </header>
    <main class="share-main">
      <div class="share-stream">${timelineHtml}</div>
    </main>
    <footer class="share-footer">${esc(S.redactedFooter || "")}</footer>
    ${renderArtifactDrawer()}
  `;

  if (state.drawerOpen && state.activeArtifactLine > 0) {
    const hiEl = root.querySelector(`.share-code-line[data-line="${state.activeArtifactLine}"]`);
    if (hiEl) hiEl.scrollIntoView({ block: "center" });
  }
}

async function openArtifact(artifactId, { line = 0, endLine = 0 } = {}) {
  if (!artifactId || !token) return;
  state.drawerOpen = true;
  state.drawerMode = "artifact";
  state.activeArtifactId = artifactId;
  state.activeArtifactLine = Number(line || 0) || 0;
  state.activeArtifactEndLine = Number(endLine || 0) || 0;
  state.artifactLoading = true;
  state.artifactError = "";
  state.artifactData = null;
  state.artifactViewTab = "preview";
  render();

  try {
    const res = await fetch(
      `/api/share/${encodeURIComponent(token)}/artifact/${encodeURIComponent(artifactId)}`,
      { cache: "no-store" }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      state.artifactError =
        data.code === "ARTIFACT_UNAVAILABLE"
          ? S.unavailableArtifact || data.error || "Artifact unavailable"
          : data.error || "Failed to load artifact";
    } else {
      state.artifactData = data;
    }
  } catch (err) {
    state.artifactError = err?.message || "Failed to load artifact";
  } finally {
    state.artifactLoading = false;
    render();
  }
}

async function fetchShare({ silent = false } = {}) {
  if (!token) {
    state.loading = false;
    state.error = "Invalid share link";
    render();
    return;
  }
  if (!silent) {
    state.loading = true;
    render();
  }
  try {
    const res = await fetch(`/api/share/${encodeURIComponent(token)}`, { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !data.share) {
      state.loading = false;
      state.share = null;
      state.errorCode = data.code || "";
      state.error = data.error || "Share unavailable";
      stopPolling();
      render();
      return;
    }
    const nextShare = data.share;
    const sig = `${nextShare.updatedAt || ""}:${(nextShare.timeline || []).length}:${nextShare.sourceArchived ? 1 : 0}`;
    const changed = !silent || sig !== state.lastUpdatedAt;
    state.lastUpdatedAt = sig;
    state.share = nextShare;
    state.error = "";
    state.errorCode = "";
    state.loading = false;
    if (changed) {
      render();
    }
    if (nextShare.mode === "live" && !nextShare.sourceArchived) {
      ensurePolling();
    } else {
      stopPolling();
    }
  } catch (err) {
    if (!silent) {
      state.loading = false;
      state.error = err?.message || "Network error";
      render();
    }
  }
}

function stopPolling() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function ensurePolling() {
  if (state.pollTimer) return;
  state.pollTimer = setInterval(() => {
    if (document.visibilityState === "visible") {
      void fetchShare({ silent: true });
    }
  }, 5000);
}

document.addEventListener("click", (e) => {
  const stopProp = e.target.closest("[data-stop-prop]");
  const actionEl = e.target.closest("[data-action]");
  if (!actionEl) {
    const copyBtn = e.target.closest(".md-copy-btn");
    if (copyBtn) {
      const codeEl = copyBtn.closest(".md-code-block")?.querySelector("code");
      if (codeEl && navigator.clipboard) {
        navigator.clipboard.writeText(codeEl.textContent || "").then(() => {
          const orig = copyBtn.textContent;
          copyBtn.textContent = copyBundle.session?.copiedText || "Copied";
          setTimeout(() => {
            copyBtn.textContent = orig;
          }, 1400);
        }).catch(() => {});
      }
      return;
    }
    const imgEl = e.target.closest("img.md-img[data-local-path]");
    if (imgEl) {
      const artId = extractArtifactIdFromPath(imgEl.getAttribute("data-local-path") || "");
      if (artId) void openArtifact(artId);
    }
    return;
  }

  const action = actionEl.dataset.action;
  if (action === "close-drawer") {
    if (stopProp && !actionEl.classList.contains("btn")) return;
    state.drawerOpen = false;
    render();
    return;
  }
  if (action === "toggle-theme") {
    toggleTheme();
    return;
  }
  if (action === "toggle-group") {
    const key = actionEl.dataset.groupKey || "";
    if (key) {
      if (state.expandedGroups.has(key)) state.expandedGroups.delete(key);
      else state.expandedGroups.add(key);
      render();
    }
    return;
  }
  if (action === "open-artifacts-list") {
    state.drawerOpen = true;
    state.drawerMode = "list";
    render();
    return;
  }
  if (action === "open-artifact") {
    const artId = actionEl.dataset.artifactId || "";
    if (artId) void openArtifact(artId);
    return;
  }
  if (action === "open-file-link") {
    const fp = actionEl.dataset.filePath || "";
    const artId = extractArtifactIdFromPath(fp);
    if (artId) {
      void openArtifact(artId, {
        line: Number(actionEl.dataset.fileLine || 0) || 0,
        endLine: Number(actionEl.dataset.fileEndLine || 0) || 0,
      });
    }
    return;
  }
  if (action === "toggle-artifact-tab") {
    state.artifactViewTab = actionEl.dataset.tab === "source" ? "source" : "preview";
    render();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && state.drawerOpen) {
    state.drawerOpen = false;
    render();
  }
});

void fetchShare();
