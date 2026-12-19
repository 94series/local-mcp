/**
 * Full-pane / cross-app drag-and-drop intake & session routing for LocalMCP.
 * Supports:
 * - Wide drop zones covering the entire chat detail pane (or full window)
 * - Both files/images AND dragged text snippets (including Android/vivo native drag hub)
 * - Drop Target Picker modal when dropped outside an active replyable conversation
 */

const INTERNAL_DRAG_MIME = "application/x-lmcp-internal";

export function base64ToFile(base64Data, fileName = "dropped.bin", mimeType = "application/octet-stream") {
  const cleanB64 = String(base64Data || "").replace(/^data:[^;]+;base64,/, "").trim();
  if (!cleanB64) return null;
  let bytes;
  if (typeof atob === "function") {
    const bin = atob(cleanB64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
  } else if (typeof Buffer !== "undefined") {
    bytes = new Uint8Array(Buffer.from(cleanB64, "base64"));
  } else {
    return null;
  }
  const safeName = String(fileName || "dropped.bin").trim() || "dropped.bin";
  const safeMime = String(mimeType || "application/octet-stream").trim() || "application/octet-stream";
  if (typeof File === "function") {
    return new File([bytes], safeName, { type: safeMime, lastModified: Date.now() });
  }
  return { name: safeName, type: safeMime, size: bytes.byteLength, _bytes: bytes };
}

export function hasDroppableTransfer(dataTransfer) {
  if (!dataTransfer) return false;
  const types = Array.from(dataTransfer.types || []).map((t) => String(t || ""));
  if (types.includes(INTERNAL_DRAG_MIME)) return false;
  if (types.includes("Files")) return true;
  if (types.includes("text/plain") || types.includes("text/uri-list")) return true;
  return false;
}

export function extractWebDropPayload(dataTransfer) {
  const files = [];
  if (dataTransfer?.files && dataTransfer.files.length > 0) {
    for (const f of Array.from(dataTransfer.files)) {
      if (f) files.push(f);
    }
  } else if (dataTransfer?.items && dataTransfer.items.length > 0) {
    for (const item of Array.from(dataTransfer.items)) {
      if (item && item.kind === "file" && typeof item.getAsFile === "function") {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
  }

  const texts = [];
  if (files.length === 0 && typeof dataTransfer?.getData === "function") {
    const plain = String(dataTransfer.getData("text/plain") || "").trim();
    if (plain) texts.push(plain);
  }
  return { files, texts };
}

export function extractNativeDropPayload(rawPayload) {
  if (!rawPayload || typeof rawPayload !== "object") {
    return { files: [], texts: [], skippedLarge: 0 };
  }
  const files = [];
  for (const item of Array.isArray(rawPayload.files) ? rawPayload.files : []) {
    if (!item || !item.base64) continue;
    const f = base64ToFile(item.base64, item.name || "dropped.bin", item.mimeType || "application/octet-stream");
    if (f) files.push(f);
  }
  const texts = (Array.isArray(rawPayload.texts) ? rawPayload.texts : [])
    .map((t) => String(t || "").trim())
    .filter(Boolean);
  return {
    files,
    texts,
    skippedLarge: Math.max(0, Number(rawPayload.skippedLarge || 0)),
  };
}

export function shouldRouteDropDirectly({
  isPhone = false,
  mobileDetailOpen = false,
  rightPanelOpen = false,
  activeDetail = null,
  activeRoomId = "",
  canAgents = false,
  hasFiles = false,
  hasTexts = false,
} = {}) {
  if (!canAgents) return false;
  if (isPhone && !mobileDetailOpen) return false;
  if (isPhone && rightPanelOpen) return false;
  if (activeRoomId) {
    // Group room composer accepts text directly; file drops route via target picker to direct/new chat
    return Boolean(!hasFiles && hasTexts);
  }
  if (activeDetail && activeDetail.canReply) {
    return true;
  }
  return false;
}

export function buildDropIntakePreview(files = [], texts = []) {
  const fileItems = (Array.isArray(files) ? files : []).map((f, idx) => {
    const isImage = String(f?.type || "").startsWith("image/");
    let previewUrl = "";
    if (isImage && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      try {
        previewUrl = URL.createObjectURL(f);
      } catch {
        previewUrl = "";
      }
    }
    return {
      key: `drop_${idx}_${Date.now().toString(36)}`,
      name: String(f?.name || `file-${idx + 1}`),
      mimeType: String(f?.type || "application/octet-stream"),
      size: Number(f?.size || 0),
      isImage,
      previewUrl,
    };
  });
  const combinedText = (Array.isArray(texts) ? texts : [])
    .map((t) => String(t || "").trim())
    .filter(Boolean)
    .join("\n\n");
  return {
    files: Array.isArray(files) ? [...files] : [],
    texts: Array.isArray(texts) ? [...texts] : [],
    combinedText,
    fileItems,
  };
}

export function revokeDropIntakePreviews(intake) {
  if (!intake || !Array.isArray(intake.fileItems)) return;
  const urls = intake.fileItems.map((item) => item?.previewUrl).filter(Boolean);
  if (urls.length === 0 || typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
  const revokeAll = () => {
    for (const url of urls) {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    }
  };
  if (typeof setTimeout === "function") {
    setTimeout(revokeAll, 1500);
  } else {
    revokeAll();
  }
}

export function renderDropTargetModalMarkup({
  intake,
  sessions = [],
  searchQuery = "",
  engineLabel = (e) => e,
  shortPath = (p) => p,
  copy = {},
  icons = {},
  esc = (v) => String(v ?? ""),
} = {}) {
  if (!intake) return "";
  const fileItems = Array.isArray(intake.fileItems) ? intake.fileItems : [];
  const previewChips = fileItems
    .slice(0, 4)
    .map((item) =>
      item.isImage && item.previewUrl
        ? `<span class="drop-preview-chip is-image"><img class="drop-preview-thumb" src="${esc(item.previewUrl)}" alt="${esc(item.name)}" /><span class="drop-preview-name">${esc(item.name)}</span></span>`
        : `<span class="drop-preview-chip">${icons.paperclip || ""}<span class="drop-preview-name">${esc(item.name)}</span></span>`
    )
    .join("");
  const extraCount = fileItems.length > 4 ? `<span class="drop-preview-more">+${fileItems.length - 4}</span>` : "";
  const textPreview = intake.combinedText
    ? `<div class="drop-preview-text">${esc(intake.combinedText.slice(0, 180))}${intake.combinedText.length > 180 ? "..." : ""}</div>`
    : "";

  const q = String(searchQuery || "").trim().toLowerCase();
  const replyable = (Array.isArray(sessions) ? sessions : [])
    .filter((s) => s && s.id && s.canReply !== false && !s.archived)
    .filter((s) => {
      if (!q) return true;
      const title = String(s.title || "").toLowerCase();
      const proj = String(s.projectName || s.projectPath || s.cwd || "").toLowerCase();
      const eng = String(engineLabel(s.engine) || s.engine || "").toLowerCase();
      return title.includes(q) || proj.includes(q) || eng.includes(q);
    })
    .slice(0, 12);

  const listHtml =
    replyable.length > 0
      ? replyable
          .map(
            (s) => `
              <button type="button" class="drop-target-session-row" data-action="drop-pick-session" data-id="${esc(s.id)}">
                <div class="drop-target-session-main">
                  <span class="drop-target-session-title">${esc(s.title || copy.untitled || "Untitled")}</span>
                  <span class="drop-target-session-meta">${esc(engineLabel(s.engine))}${s.cwd ? ` · ${esc(shortPath(s.cwd))}` : ""}</span>
                </div>
                <span class="drop-target-session-arrow">${icons.chevronRight || ""}</span>
              </button>
            `
          )
          .join("")
      : `<div class="empty-hint drop-target-empty">${esc(copy.dropPickerNoSessions || "No active conversations")}</div>`;

  return `
    <div class="modal-backdrop" data-action="drop-cancel">
      <div class="modal-card drop-target-modal" data-stop-prop="1">
        <div class="modal-head hg-hatch">
          <div class="modal-head-left">
            <span class="modal-tag">[ ${esc(copy.dropPickerTag || "DROP // TARGET")} ]</span>
            <h3 class="modal-title">${esc(copy.dropPickerTitle || "Send Dropped Content To")}</h3>
          </div>
          <button type="button" class="btn btn-icon btn-compact" data-action="drop-cancel" aria-label="${esc(copy.closePopover || "Close")}">${icons.close || ""}</button>
        </div>
        <div class="modal-body drop-target-body">
          ${
            previewChips || textPreview
              ? `<div class="drop-preview-strip">${previewChips}${extraCount}${textPreview}</div>`
              : ""
          }
          <button type="button" class="btn btn-gold drop-target-new-btn" data-action="drop-pick-new-session">
            ${icons.plus || ""}
            <span>${esc(copy.dropPickerNewSession || "New Conversation with Content")}</span>
          </button>
          <div class="drop-target-section-head">
            <span class="composer-section-label">${esc(copy.dropPickerRecentTitle || "Existing Conversations")}</span>
          </div>
          <div class="combo-search-wrap drop-target-search-wrap">
            <input type="search" id="drop-target-search" class="combo-search-input" value="${esc(searchQuery)}" placeholder="${esc(copy.dropPickerSearchPlaceholder || "Search conversation...")}" autocomplete="off" />
          </div>
          <div class="drop-target-list" id="drop-target-list">${listHtml}</div>
        </div>
      </div>
    </div>
  `;
}

export function createDropIntakeController({
  getRouteContext = () => ({}),
  getCopy = () => ({}),
  onDeliverDirect = () => {},
  onRequestPicker = () => {},
  onRequireOpenSession = () => {},
  onSkippedLarge = () => {},
  consumeNativeDrop = () => null,
} = {}) {
  const OVERLAY_ID = "global-drop-overlay";
  let dragDepth = 0;
  let internalDragActive = false;
  let bound = false;

  function updateOverlay(visible) {
    const el = document.getElementById(OVERLAY_ID);
    if (!el) return;
    if (!visible) {
      el.hidden = true;
      el.classList.remove("is-active", "is-picker-mode", "is-need-session");
      document.getElementById("composer-form")?.classList.remove("is-drag-over");
      return;
    }
    const ctx = getRouteContext() || {};
    if (!ctx.canAgents) {
      el.hidden = true;
      return;
    }
    const c = getCopy() || {};
    const labelEl = el.querySelector("[data-drop-overlay-label]");
    const direct = shouldRouteDropDirectly({ ...ctx, hasFiles: true, hasTexts: true });
    if (!direct) {
      document.getElementById("composer-form")?.classList.remove("is-drag-over");
      if (ctx.isPhone && !ctx.mobileDetailOpen) {
        if (labelEl) {
          labelEl.textContent = c.dropOpenSessionHint || "Open a conversation first";
        }
        el.classList.remove("is-picker-mode");
        el.classList.add("is-need-session", "is-active");
        el.hidden = false;
        return;
      }
      el.hidden = true;
      el.classList.remove("is-active", "is-picker-mode", "is-need-session");
      return;
    }
    if (labelEl) {
      labelEl.textContent = c.dropHereHint || "Drop anywhere to add to conversation";
    }
    el.classList.remove("is-picker-mode", "is-need-session");
    el.hidden = false;
    el.classList.add("is-active");
    document.getElementById("composer-form")?.classList.add("is-drag-over");
  }

  function routePayload({ files = [], texts = [], skippedLarge = 0 } = {}) {
    if (skippedLarge > 0) onSkippedLarge(skippedLarge);
    const cleanFiles = Array.isArray(files) ? files.filter(Boolean) : [];
    const cleanTexts = Array.isArray(texts) ? texts.map((t) => String(t || "").trim()).filter(Boolean) : [];
    if (cleanFiles.length === 0 && cleanTexts.length === 0) return;

    const ctx = getRouteContext() || {};
    if (!ctx.canAgents) return;

    const direct = shouldRouteDropDirectly({
      ...ctx,
      hasFiles: cleanFiles.length > 0,
      hasTexts: cleanTexts.length > 0,
    });
    if (direct) {
      onDeliverDirect({ files: cleanFiles, texts: cleanTexts });
    } else if (ctx.isPhone && !ctx.mobileDetailOpen) {
      onRequireOpenSession({ files: cleanFiles, texts: cleanTexts });
    } else {
      onRequestPicker({ files: cleanFiles, texts: cleanTexts });
    }
  }

  function handleNativeDragState(phase) {
    if (phase === "enter") {
      updateOverlay(true);
    } else {
      dragDepth = 0;
      updateOverlay(false);
    }
  }

  function handleNativeDropReady() {
    dragDepth = 0;
    updateOverlay(false);
    const raw = consumeNativeDrop();
    if (!raw) return;
    routePayload(extractNativeDropPayload(raw));
  }

  function bind() {
    if (bound) return;
    bound = true;

    window.__lmcpOnNativeDragState = handleNativeDragState;
    window.__lmcpOnNativeDropReady = handleNativeDropReady;

    document.addEventListener("dragstart", () => {
      internalDragActive = true;
    });
    document.addEventListener("dragend", () => {
      internalDragActive = false;
      dragDepth = 0;
      updateOverlay(false);
    });

    window.addEventListener("dragenter", (e) => {
      if (internalDragActive || !hasDroppableTransfer(e.dataTransfer)) return;
      const ctx = getRouteContext() || {};
      if (!ctx.canAgents) return;
      e.preventDefault();
      dragDepth += 1;
      updateOverlay(true);
    });

    window.addEventListener("dragover", (e) => {
      if (internalDragActive || !hasDroppableTransfer(e.dataTransfer)) return;
      const ctx = getRouteContext() || {};
      if (!ctx.canAgents) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      updateOverlay(true);
    });

    window.addEventListener("dragleave", (e) => {
      if (dragDepth <= 0) return;
      if (e.relatedTarget === null || e.clientX <= 0 || e.clientY <= 0) {
        dragDepth = 0;
        updateOverlay(false);
        return;
      }
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) updateOverlay(false);
    });

    window.addEventListener("drop", (e) => {
      const wasInternal = internalDragActive;
      internalDragActive = false;
      dragDepth = 0;
      updateOverlay(false);
      if (wasInternal || !hasDroppableTransfer(e.dataTransfer)) return;
      const payload = extractWebDropPayload(e.dataTransfer);
      if (payload.files.length === 0 && payload.texts.length === 0) return;
      e.preventDefault();
      routePayload(payload);
    });
  }

  return {
    bind,
    hideOverlay: () => {
      dragDepth = 0;
      updateOverlay(false);
    },
    routePayload,
  };
}
