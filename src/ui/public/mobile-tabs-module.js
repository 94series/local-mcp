import { escHtml as esc } from "/assets/markdown.js";
import {
  buildReportIssueUrl,
  buildSanitizedDiagnostics,
  resolveCommunityLink,
} from "/assets/about-feedback.js";
import { externalBotAvatarUrl } from "./external-bot-create.js";
import { getTechnicalDetailsLabel, pickTechnicalDetails, renderReleaseNotesHtml } from "./release-notes.js";
import {
  renderBotAvatarMarkup,
  renderTemplatePresetCardsMarkup,
  resolveAvatarStateFromRuntime,
  resolveBotStateLabel,
} from "./bot-avatar.js";

export function resolveExternalBotContactFields(bot, copy = {}) {
  const c = copy || {};
  const transports = Array.isArray(bot?.contactTransports) ? bot.contactTransports : [];
  const source = String(bot?.source || "").trim() || c.externalBotExternal || "External Bot";
  const transportLabel = (type) => {
    if (type === "webhook") return c.externalBotWebhook || "Webhook";
    if (type === "email") return c.externalBotEmail || "Email";
    if (type === "signal_poll") return c.externalBotSignal || "Signal Poll";
    return String(type || "").trim();
  };
  const transportText = transports.map((item) => transportLabel(item?.type)).filter(Boolean).join(" · ");
  const sourceText = transportText ? `${source} · ${transportText}` : source;
  const addressText = transports.map((item) => String(item?.address || "").trim()).filter(Boolean).join(" · ");
  return { sourceText, addressText, transportText };
}

function renderEngineAvatarIcon(engine, size, renderEngineIcon) {
  const fn = typeof renderEngineIcon === "function" ? renderEngineIcon : globalThis?.__lmcpRenderEngineIcon;
  if (typeof fn === "function") return fn(engine, { size });
  return `<span class="engine-brand-icon is-mono is-fallback" data-engine="fallback" aria-hidden="true"><svg viewBox="0 0 24 24" width="${size}" height="${size}" focusable="false" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" d="M12 3.2 19.6 7.6v8.8L12 20.8 4.4 16.4V7.6L12 3.2Z"/><circle cx="12" cy="12" r="2.3" fill="currentColor"/></svg></span>`;
}

export function formatCleanDeviceName(rawLabel, fallback = "LocalMCP") {
  let text = String(rawLabel || "").trim();
  if (!text) return fallback;
  const wrapped = text.match(/^LocalMCP\s*[(\uFF08]\s*(.+?)\s*[)\uFF09]$/i);
  if (wrapped && wrapped[1].trim()) {
    text = wrapped[1].trim();
  }
  const withoutLocal = text.replace(/\.local$/i, "").trim();
  return withoutLocal || text || fallback;
}

export function renderAskUserQuestionCardMarkup(
  q,
  { draft = null, copy = {}, icons = {}, formatRelativeTime = (x) => x || "", highlightedId = "" } = {}
) {
  if (!q) return "";
  const c = copy || {};
  const isPending = q.status === "pending";
  const isHighlighted = Boolean(highlightedId && highlightedId === q.id);
  const selectedSet = draft?.selected instanceof Set ? draft.selected : new Set(Array.isArray(q.selectedOptions) ? q.selectedOptions : []);
  const freeText = draft && typeof draft.freeText === "string" ? draft.freeText : q.answerText || "";
  const submitting = Boolean(draft?.submitting);
  const options = Array.isArray(q.options) ? q.options : [];
  const caller = q.callerAgent || q.engine || "agent";
  const statusLabel = isPending ? c.askPendingBadge || "Pending" : c.askAnsweredBadge || "Answered";

  return `
    <div class="ask-durable-card${isPending ? " is-pending" : " is-settled"}${isHighlighted ? " is-highlighted" : ""}" data-question-id="${esc(q.id)}">
      <div class="ask-durable-head">
        <div class="ask-durable-caller">
          <span class="status-dot ${isPending ? "status-running" : "status-ready"}" aria-hidden="true"></span>
          <span class="ask-durable-agent">@${esc(caller)}</span>
        </div>
        <div class="ask-durable-head-right">
          <span class="ask-durable-badge${isPending ? " is-gold" : ""}">${esc(statusLabel)}</span>
          ${q.createdAt ? `<span class="session-time">${esc(formatRelativeTime(q.createdAt))}</span>` : ""}
        </div>
      </div>
      <div class="ask-durable-title">${esc(q.title || "")}</div>
      ${
        q.contextSummary && q.contextSummary !== q.title
          ? `<div class="ask-durable-ctx">${esc(q.contextSummary)}</div>`
          : ""
      }
      ${
        isPending
          ? `
            ${
              options.length > 0
                ? `<div class="ask-durable-options" role="group" aria-label="${esc(q.multiSelect ? c.askMultiHint || "Multi-select" : c.askSingleHint || "Single-select")}">
                    ${options
                      .map((opt) => {
                        const active = selectedSet.has(opt);
                        return `
                          <button
                            type="button"
                            class="ask-durable-opt-btn${active ? " is-selected" : ""}"
                            data-action="ask-toggle-option"
                            data-question-id="${esc(q.id)}"
                            data-option="${esc(opt)}"
                            data-multi="${q.multiSelect ? "1" : "0"}"
                            aria-pressed="${active ? "true" : "false"}"
                            ${submitting ? "disabled" : ""}
                          >
                            <span class="ask-opt-mark">${active ? icons.check || "✓" : ""}</span>
                            <span>${esc(opt)}</span>
                          </button>
                        `;
                      })
                      .join("")}
                  </div>`
                : ""
            }
            ${
              q.allowFreeText !== false
                ? `<input
                    type="text"
                    class="ask-freetext-input"
                    data-question-id="${esc(q.id)}"
                    value="${esc(freeText)}"
                    placeholder="${esc(c.askFreeTextPlaceholder || "Add custom note (optional)...")}"
                    autocomplete="off"
                    ${submitting ? "disabled" : ""}
                  />`
                : ""
            }
            <div class="ask-durable-actions">
              <button
                type="button"
                class="btn btn-gold btn-compact"
                data-action="ask-submit"
                data-question-id="${esc(q.id)}"
                ${submitting ? "disabled" : ""}
              >${esc(c.askSubmitBtn || "Submit & Wake")}</button>
              <button
                type="button"
                class="btn btn-ghost btn-compact"
                data-action="ask-dismiss"
                data-question-id="${esc(q.id)}"
                ${submitting ? "disabled" : ""}
              >${esc(c.askDismissBtn || "Dismiss")}</button>
            </div>
          `
          : `
            <div class="ask-durable-answer-summary">
              ${
                Array.isArray(q.selectedOptions) && q.selectedOptions.length > 0
                  ? `<span class="ask-durable-ans-pill">${esc(q.selectedOptions.join(" · "))}</span>`
                  : ""
              }
              ${q.answerText ? `<span class="ask-durable-ans-text">${esc(q.answerText)}</span>` : ""}
            </div>
          `
      }
    </div>
  `;
}

export function renderMobileQuickAddPopoverMarkup({
  open = false,
  isAndroid = false,
  batchMode = false,
  copy = {},
  icons = {},
} = {}) {
  if (!open) return "";
  const c = copy || {};
  return `
    <div class="combo-popover mobile-quick-add-popover" role="menu" data-combo-popover="mobile-quick-add">
      <button type="button" class="topbar-more-item" data-action="open-create">
        <span class="topbar-more-item-main">${icons.plus || "+"}<span>${esc(c.quickNewDirect || "New Direct Chat")}</span></span>
      </button>
      ${
        isAndroid
          ? `<button type="button" class="topbar-more-item" data-action="connect-start-qr">
              <span class="topbar-more-item-main">${icons.qrCode || icons.smartphone || icons.laptop || ""}<span>${esc(c.quickScanDevice || "Scan to Connect PC")}</span></span>
            </button>`
          : ""
      }
      <div class="topbar-more-divider"></div>
      <button type="button" class="topbar-more-item" data-action="room-open-templates-modal">
        <span class="topbar-more-item-main">${icons.sliders || ""}<span>${esc(c.templatesTitle || "Bot Templates")}</span></span>
      </button>
      <button type="button" class="topbar-more-item" data-action="toggle-batch-mode">
        <span class="topbar-more-item-main">${icons.check || ""}<span>${esc(batchMode ? c.cancelBtn || "Done" : c.quickBatchManage || "Batch Manage")}</span></span>
      </button>
    </div>
  `;
}

export function renderDesktopLeftRailMarkup({
  activeTab = "messages",
  pendingQuestionCount = 0,
  hasUpdateAvailable = false,
  connectDotTone = "",
  themeMode = "auto",
  themeLabel = "",
  copy = {},
  icons = {},
} = {}) {
  const c = copy || {};
  const badgeNum = Number(pendingQuestionCount || 0);
  const topItems = [
    {
      id: "messages",
      label: c.tabMessages || "Chats",
      icon: icons.messageSquare || icons.terminal || "",
      badge: badgeNum,
    },
    {
      id: "contacts",
      label: c.tabContacts || "Contacts",
      icon: icons.users || icons.layers || "",
    },
    {
      id: "connect",
      label: c.tabConnect || "Connect",
      icon: icons.power || icons.radio || icons.laptop || "",
      dotTone: connectDotTone || "",
    },
  ];
  const settingsItem = {
    id: "me",
    label: c.tabMe || "Settings",
    icon: icons.sliders || icons.user || icons.shield || "",
    dot: Boolean(hasUpdateAvailable),
  };
  const renderRailBtn = (item) => `
    <button
      type="button"
      role="tab"
      class="desktop-rail-tab${activeTab === item.id ? " is-active" : ""}"
      data-action="mobile-switch-tab"
      data-mobile-tab="${esc(item.id)}"
      title="${esc(item.label)}"
      aria-label="${esc(item.label)}"
      aria-selected="${activeTab === item.id ? "true" : "false"}"
    >
      <span class="desktop-rail-icon">
        ${item.icon}
        ${
          item.badge > 0
            ? `<span class="desktop-rail-badge">${item.badge > 99 ? "99+" : item.badge}</span>`
            : item.dotTone
              ? `<span class="desktop-rail-dot tone-${esc(item.dotTone)}" aria-hidden="true"></span>`
              : item.dot
                ? `<span class="desktop-rail-dot" aria-hidden="true"></span>`
                : ""
        }
      </span>
      <span class="desktop-rail-label">${esc(item.label)}</span>
    </button>
  `;
  const curTheme = themeMode === "light" || themeMode === "dark" ? themeMode : "auto";
  const themeIcon = curTheme === "light" ? icons.sun || "" : curTheme === "dark" ? icons.moon || "" : icons.monitor || icons.sun || "";
  const themeOrder = ["auto", "light", "dark"];
  return `
    <nav id="desktop-left-rail" class="desktop-left-rail" role="tablist" aria-orientation="vertical" aria-label="Primary">
      <div class="desktop-rail-main">
        ${topItems.map(renderRailBtn).join("")}
      </div>
      <div class="desktop-rail-footer">
        <button
          type="button"
          class="desktop-rail-theme-btn"
          data-action="toggle-theme"
          title="${esc(themeLabel || curTheme)}"
          aria-label="${esc(themeLabel || curTheme)}"
        >
          <span class="desktop-rail-icon">${themeIcon}</span>
          <span class="desktop-rail-theme-dots" aria-hidden="true">
            ${themeOrder.map((m) => `<span class="theme-dot${curTheme === m ? " is-active" : ""}"></span>`).join("")}
          </span>
        </button>
        ${renderRailBtn(settingsItem)}
      </div>
    </nav>
  `;
}

export function renderMobileBottomNavMarkup({
  activeTab = "messages",
  pendingQuestionCount = 0,
  hasUpdateAvailable = false,
  connectDotTone = "",
  copy = {},
  icons = {},
} = {}) {
  const c = copy || {};
  const badgeNum = Number(pendingQuestionCount || 0);
  const items = [
    {
      id: "messages",
      label: c.tabMessages || "Chats",
      icon: icons.messageSquare || icons.terminal || "",
      badge: badgeNum,
    },
    {
      id: "contacts",
      label: c.tabContacts || "Contacts",
      icon: icons.users || icons.layers || "",
    },
    {
      id: "connect",
      label: c.tabConnect || "Connect",
      icon: icons.power || icons.radio || icons.laptop || "",
      dotTone: connectDotTone || "",
    },
    {
      id: "me",
      label: c.tabMe || "Settings",
      icon: icons.sliders || icons.user || icons.shield || "",
      dot: Boolean(hasUpdateAvailable),
    },
  ];
  return `
    <nav id="mobile-bottom-nav" class="mobile-bottom-nav" role="tablist" aria-label="Primary">
      ${items
        .map(
          (item) => `
            <button
              type="button"
              role="tab"
              class="mobile-bottom-tab${activeTab === item.id ? " is-active" : ""}"
              data-action="mobile-switch-tab"
              data-mobile-tab="${esc(item.id)}"
              aria-selected="${activeTab === item.id ? "true" : "false"}"
            >
              <span class="mobile-bottom-tab-icon">
                ${item.icon}
                ${
                  item.badge > 0
                    ? `<span class="mobile-tab-badge">${item.badge > 99 ? "99+" : item.badge}</span>`
                    : item.dotTone
                      ? `<span class="mobile-tab-dot tone-${esc(item.dotTone)}" aria-hidden="true"></span>`
                      : item.dot
                        ? `<span class="mobile-tab-dot" aria-hidden="true"></span>`
                        : ""
                }
              </span>
              <span class="mobile-bottom-tab-label">${esc(item.label)}</span>
            </button>
          `
        )
        .join("")}
    </nav>
  `;
}

export function renderMobileConnectLanListMarkup({ lanPeers = [], copy = {}, icons = {} } = {}) {
  const c = copy || {};
  const list = Array.isArray(lanPeers) ? lanPeers.filter((p) => p && (p.origin || p.host)) : [];
  if (list.length === 0) {
    return `<div class="connect-lan-empty">${esc(c.connectLanEmpty || "Open LocalMCP on a PC on the same Wi-Fi")}</div>`;
  }
  return list
    .map((peer) => {
      const origin = String(peer.origin || (peer.host && peer.port ? `http://${peer.host}:${peer.port}` : "")).trim();
      const title = formatCleanDeviceName(peer.serverName || peer.alias || peer.hostname || peer.host || "LocalMCP");
      const sub = origin.replace(/^https?:\/\//i, "");
      return `
        <div class="mobile-contact-row is-split">
          <div class="mobile-contact-main-btn">
            ${renderDeviceAvatarMarkup(peer, { icons })}
            <span class="mobile-contact-body">
              <span class="mobile-contact-title">${esc(title)}</span>
              <span class="mobile-contact-meta">${esc(sub)}</span>
            </span>
          </div>
          <span class="mobile-contact-actions">
            <button
              type="button"
              class="btn btn-compact btn-gold"
              data-action="connect-lan-peer"
              data-origin="${esc(origin)}"
              data-device-id="${esc(peer.deviceId || "")}"
              data-alias="${esc(title)}"
            >${icons.zap || ""}<span>${esc(c.connectLanDirectBtn || "Direct")}</span></button>
          </span>
        </div>
      `;
    })
    .join("");
}

export function buildOwnDeviceList({ isAndroid = false, savedDevices = [], peerDevices = [], activeDeviceId = "", deviceId = "", activeOrigin = "", serverName = "LocalMCP" } = {}) {
  const activeDevId = String(activeDeviceId || deviceId || "").trim();
  const saved = isAndroid && Array.isArray(savedDevices) ? savedDevices.filter(Boolean) : [];
  const peers = Array.isArray(peerDevices) ? peerDevices.filter((d) => d && d.contactType !== "contact") : [];
  const normHostKey = (raw) =>
    String(raw || "")
      .trim()
      .replace(/^https?:\/\//i, "")
      .replace(/\/.*$/, "")
      .toLowerCase();
  const isHostLikeLabel = (val) => {
    const s = String(val || "").trim();
    if (!s) return true;
    return /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\/?$/i.test(s) || /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?$/.test(s);
  };
  const collectHostKeys = (d) => {
    const keys = new Set();
    for (const raw of [d?.origin, d?.publicUrl, d?.tunnelUrl, d?.endpoint, d?.baseUrl, d?.url]) {
      const h = normHostKey(raw);
      if (h && h !== "appassets.androidplatform.net" && h !== "localhost" && !h.startsWith("127.0.0.1")) {
        keys.add(h);
      }
    }
    const labelHost = normHostKey(d?.alias || d?.name);
    if (labelHost && isHostLikeLabel(d?.alias || d?.name)) keys.add(labelHost);
    return keys;
  };
  const activeHostKey = normHostKey(activeOrigin);
  const displayDevices = [];
  for (const dev of [...saved.map((d) => ({ ...d, savedMobile: true })), ...peers]) {
    const devKeys = collectHostKeys(dev);
    let existing = displayDevices.find((item) => item.deviceId && dev.deviceId && item.deviceId === dev.deviceId);
    if (!existing && devKeys.size > 0) {
      existing = displayDevices.find((item) => {
        const itemKeys = collectHostKeys(item);
        for (const k of devKeys) {
          if (itemKeys.has(k)) return true;
        }
        return false;
      });
    }
    if (!existing && dev.isSelf && activeHostKey && activeHostKey !== "appassets.androidplatform.net") {
      existing = displayDevices.find(
        (item) => item.savedMobile && !item.peerMerged && collectHostKeys(item).has(activeHostKey)
      );
    }
    if (existing) {
      const savedAlias = existing.alias || existing.name || "";
      const savedOrigin = existing.origin || existing.publicUrl || "";
      const savedDeviceId = existing.savedMobile ? existing.savedDeviceId || existing.deviceId || "" : "";
      Object.assign(existing, dev, {
        savedMobile: Boolean(existing.savedMobile),
        peerMerged: Boolean(existing.peerMerged || !dev.savedMobile),
        ...(savedDeviceId ? { savedDeviceId } : {}),
      });
      if (!existing.origin && savedOrigin) existing.origin = savedOrigin;
      if (isHostLikeLabel(existing.alias || existing.name) && savedAlias && !isHostLikeLabel(savedAlias)) {
        existing.alias = savedAlias;
      }
    } else {
      displayDevices.push({ ...dev });
    }
  }
  if (!displayDevices.length) {
    displayDevices.push({ deviceId: activeDevId || "local", alias: serverName || "LocalMCP", origin: activeOrigin, isSelf: true, online: true });
  }
  return displayDevices;
}

export function renderMobileConnectTabMarkup({
  serverName = "LocalMCP",
  deviceId = "",
  activeOrigin = "",
  netTelemetryText = "",
  netTone = "ok",
  isAndroid = false,
  isAndroidExternalBrowser = false,
  openInAppUrl = "",
  preferNativeApp = false,
  savedDevices = [],
  peerDevices = [],
  activeDeviceId = "",
  nativeDeviceId = "",
  detailDeviceId = "",
  deviceNameDraft = null,
  deviceNoteDraft = null,
  deviceMetaSaving = false,
  deviceMetaOverrides = null,
  lanPeers = [],
  addOpen = false,
  manualOpen = false,
  endpointDraft = "",
  keyDraft = "",
  connectBusy = false,
  connectError = "",
  copy = {},
  wbCopy = {},
  icons = {},
} = {}) {
  const c = copy || {};
  const pCopy = wbCopy?.peers || {};
  const activeDevId = String(activeDeviceId || deviceId || "").trim();
  const nativeId = String(nativeDeviceId || "").trim();
  const overrides = deviceMetaOverrides && typeof deviceMetaOverrides === "object" ? deviceMetaOverrides : {};
  const displayDevices = buildOwnDeviceList({ isAndroid, savedDevices, peerDevices, activeDeviceId, deviceId, activeOrigin, serverName });
  const resolveRowDeviceId = (dev) => String(dev?.savedMobile ? dev.savedDeviceId || dev.deviceId || "" : dev?.deviceId || "").trim();
  const resolveDevOverride = (dev) => {
    const rid = resolveRowDeviceId(dev);
    return (rid && overrides[rid]) || (dev?.deviceId && overrides[dev.deviceId]) || null;
  };
  const resolveDevLabel = (dev) => {
    const ov = resolveDevOverride(dev);
    const useOverride = Boolean(dev?.savedMobile && !dev?.peerMerged && ov?.alias);
    const raw = useOverride ? ov.alias : dev?.alias || dev?.name || dev?.hostname || dev?.deviceId || "LocalMCP";
    return formatCleanDeviceName(raw, "LocalMCP");
  };
  const resolveDevNote = (dev) => {
    const ov = resolveDevOverride(dev);
    if (dev?.savedMobile && !dev?.peerMerged && ov && typeof ov.note === "string") {
      return ov.note.trim();
    }
    return String(dev?.contactProfile?.note || dev?.note || "").trim();
  };
  const resolveDevHost = (dev) => {
    const raw = dev?.origin || dev?.publicUrl || dev?.tunnelUrl || dev?.endpoints?.publicHttpUrl || dev?.remoteAddress || "";
    const cleaned = String(raw || "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
    if (!cleaned || /^appassets\.androidplatform\.net\b/i.test(cleaned)) return "";
    return cleaned;
  };
  const isDevActive = (dev) => {
    const rid = resolveRowDeviceId(dev);
    return Boolean((activeDevId && (dev?.deviceId === activeDevId || rid === activeDevId)) || (!activeDevId && dev?.isSelf));
  };
  const isDevOnline = (dev) => Boolean(dev?.isSelf || dev?.online || dev?.status === "online");
  const isDevRemovableSaved = (dev) => {
    const rid = resolveRowDeviceId(dev);
    return Boolean(
      dev?.savedMobile &&
        !isDevActive(dev) &&
        rid &&
        rid !== nativeId &&
        String(dev?.deviceId || "") !== nativeId
    );
  };
  const isDevManagedPeer = (dev) => Boolean(dev && !dev.isSelf && (!dev.savedMobile || dev.peerMerged));
  const detailKey = String(detailDeviceId || "").trim();
  const detailDev = detailKey
    ? displayDevices.find((d) => {
        const rid = resolveRowDeviceId(d);
        return rid === detailKey || String(d?.deviceId || "") === detailKey;
      }) || null
    : null;
  if (detailDev) {
    const dRowId = resolveRowDeviceId(detailDev);
    const dPeerId = String(detailDev.deviceId || dRowId).trim();
    const dName = resolveDevLabel(detailDev);
    const dNote = resolveDevNote(detailDev);
    const dHost = resolveDevHost(detailDev);
    const dActive = isDevActive(detailDev);
    const dOnline = isDevOnline(detailDev);
    const dToneCls = dActive ? "tone-gold" : dOnline ? "tone-ok" : "tone-muted";
    const dStatusParts = [];
    if (dActive) dStatusParts.push(c.connectActiveBadge || "Active");
    dStatusParts.push(dOnline ? c.contactsOnlineTag || pCopy.statusOnline || "Online" : c.contactsOfflineTag || pCopy.statusReconnecting || "Offline");
    if (!detailDev.isSelf && dOnline && typeof detailDev.rttMs === "number" && Number.isFinite(detailDev.rttMs)) {
      dStatusParts.push(`${detailDev.rttMs} ms`);
    }
    const metaParts = [];
    if (dHost) metaParts.push(dHost);
    if (detailDev.osLabel) metaParts.push(String(detailDev.osLabel));
    const canSwitch = !dActive && Boolean(dRowId || dPeerId);
    const switchAction = detailDev.savedMobile ? "connect-switch-saved-device" : "select-peer-device";
    const switchTargetId = detailDev.savedMobile ? dRowId : dPeerId;
    const canManageTrust = isDevManagedPeer(detailDev) && detailDev.contactType !== "contact" && detailDev.permission !== "readonly";
    const canRemovePeer = isDevManagedPeer(detailDev);
    const canRemoveSaved = isDevRemovableSaved(detailDev);
    const nameInputVal = deviceNameDraft !== null && deviceNameDraft !== undefined ? deviceNameDraft : dName;
    const noteInputVal = deviceNoteDraft !== null && deviceNoteDraft !== undefined ? deviceNoteDraft : dNote;
    const backIcon = icons.back || "";
    const chev = icons.chevronRight || "";
    const rootLabel = c.tabConnect || "Connect";
    return `
      <div class="mobile-tab-panel connect-tab-panel tg-settings-panel" data-tab-panel="connect" data-connect-subview="device" data-device-id="${esc(dRowId || dPeerId)}">
        <div class="tg-settings-header">
          <button type="button" class="tg-settings-back" data-action="connect-device-detail-back" aria-label="${esc(c.meBackLabel || "Back")}">
            ${backIcon}
            <span class="tg-settings-crumb-parent">${esc(rootLabel)}</span>
            <span class="tg-settings-crumb-sep" aria-hidden="true">/</span>
            <span class="tg-settings-crumb-cur">${esc(dName)}</span>
          </button>
        </div>

        <section class="connect-hero-card">
          <div class="connect-hero-body">
            <div class="connect-hero-top">
              <div class="connect-detail-ident">
                ${renderDeviceAvatarMarkup(detailDev, { icons, active: dActive, extraClass: "connect-dev-avatar" })}
                <div class="connect-detail-ident-body">
                  <span class="connect-hero-title-row">
                    <span class="status-dot ${dToneCls}" aria-hidden="true"></span>
                    <span class="connect-hero-title">${esc(dName)}</span>
                  </span>
                  ${metaParts.length > 0 ? `<div class="connect-detail-origin">${esc(metaParts.join(" · "))}</div>` : ""}
                </div>
              </div>
              <span class="connect-hero-status"><span>${esc(dStatusParts.join(" · "))}</span></span>
            </div>
            ${
              canSwitch
                ? `<div class="connect-detail-primary-action">
                    <button type="button" class="btn btn-gold connect-hero-btn" data-action="${esc(switchAction)}" data-device-id="${esc(switchTargetId)}">
                      ${icons.zap || ""}<span>${esc(c.connectSwitchCurrentBtn || c.connectSwitchBtn || "Switch to this device")}</span>
                    </button>
                  </div>`
                : ""
            }
          </div>
        </section>

        <section class="mobile-tab-section">
          <div class="mobile-tab-sec-head">
            <span class="connect-sec-kicker">${esc(c.connectDeviceInfoTag || "Device info")}</span>
          </div>
          <form id="connect-device-meta-form" class="connect-device-meta-form" autocomplete="off" data-device-id="${esc(dRowId || dPeerId)}">
            <label class="connect-meta-field">
              <span class="connect-meta-label">${esc(c.connectDeviceNameLabel || "Device name")}</span>
              <input
                id="connect-device-name-input"
                class="connect-manual-input"
                type="text"
                maxlength="64"
                value="${esc(nameInputVal)}"
                placeholder="${esc(c.connectDeviceNamePlaceholder || "Enter device name")}"
                spellcheck="false"
                ${deviceMetaSaving ? "disabled" : ""}
              />
            </label>
            <label class="connect-meta-field">
              <span class="connect-meta-label">${esc(c.connectDeviceNoteLabel || "Note")}</span>
              <input
                id="connect-device-note-input"
                class="connect-manual-input"
                type="text"
                maxlength="240"
                value="${esc(noteInputVal)}"
                placeholder="${esc(c.connectDeviceNotePlaceholder || "Add a note")}"
                spellcheck="false"
                ${deviceMetaSaving ? "disabled" : ""}
              />
            </label>
            <div class="connect-meta-actions">
              <button type="submit" class="btn btn-gold connect-meta-save-btn" ${deviceMetaSaving ? "disabled" : ""}>
                ${esc(c.connectSaveBtn || "Save")}
              </button>
            </div>
          </form>
        </section>

        <section class="mobile-tab-section">
          <div class="mobile-tab-sec-head">
            <span class="connect-sec-kicker">${esc(c.connectKeysSectionTag || "Connection & Key")}</span>
          </div>
          <div class="tg-settings-list">
            <button type="button" class="tg-settings-row" data-action="connect-copy-device-url" data-device-id="${esc(dRowId || dPeerId)}">
              <span class="tg-settings-row-icon">${icons.copy || icons.link || ""}</span>
              <span class="tg-settings-row-label">${esc(c.connectCopyUrlBtn || "Copy URL")}</span>
              <span class="tg-settings-row-chev">${chev}</span>
            </button>
            <button type="button" class="tg-settings-row" data-action="connect-copy-device-key" data-device-id="${esc(dRowId || dPeerId)}">
              <span class="tg-settings-row-icon">${icons.key || icons.lock || ""}</span>
              <span class="tg-settings-row-label">${esc(c.connectCopyKeyBtn || "Copy access key")}</span>
              <span class="tg-settings-row-chev">${chev}</span>
            </button>
          </div>
        </section>

        ${
          canManageTrust || canRemovePeer || canRemoveSaved
            ? `<section class="mobile-tab-section">
                <div class="mobile-tab-sec-head">
                  <span class="connect-sec-kicker">${esc(c.connectManageSectionTag || "Manage")}</span>
                </div>
                <div class="tg-settings-list">
                  ${
                    canManageTrust
                      ? `<button type="button" class="tg-settings-row" data-action="peer-toggle-owner-access" data-device-id="${esc(dPeerId)}" data-enabled="${detailDev.ownerAccess ? "1" : "0"}">
                          <span class="tg-settings-row-icon">${icons.shield || icons.lock || ""}</span>
                          <span class="tg-settings-row-label">${esc(detailDev.ownerAccess ? c.connectOwnerRevoke || "Revoke key access" : c.connectOwnerAllow || "Allow key access")}</span>
                          <span class="tg-settings-row-chev">${chev}</span>
                        </button>`
                      : ""
                  }
                  ${
                    canRemovePeer
                      ? `<button type="button" class="tg-settings-row is-danger" data-action="peer-remove" data-device-id="${esc(dPeerId)}">
                          <span class="tg-settings-row-icon">${icons.trash || icons.close || ""}</span>
                          <span class="tg-settings-row-label">${esc(c.connectRemoveDeviceBtn || wbCopy.removeBtn || "Remove device")}</span>
                        </button>`
                      : canRemoveSaved
                        ? `<button type="button" class="tg-settings-row is-danger" data-action="connect-remove-saved-device" data-device-id="${esc(dRowId)}">
                            <span class="tg-settings-row-icon">${icons.trash || icons.close || ""}</span>
                            <span class="tg-settings-row-label">${esc(c.connectRemoveDeviceBtn || wbCopy.removeBtn || "Remove device")}</span>
                          </button>`
                        : ""
                  }
                </div>
              </section>`
            : ""
        }
      </div>
    `;
  }
  const toneCls = netTone === "err" ? "tone-err" : netTone === "gold" ? "tone-gold" : netTone === "ok" ? "tone-ok" : "tone-muted";
  const heroSubtitle = netTelemetryText || "";
  const externalAppGroupHtml =
    isAndroidExternalBrowser && openInAppUrl
      ? `<div class="tg-settings-list">
          <a class="tg-settings-row" href="${esc(openInAppUrl)}" data-action="open-in-app">
            <span class="tg-settings-row-icon">${icons.smartphone || ""}</span>
            <span class="tg-settings-row-label">${esc(wbCopy.openInAppContinue || wbCopy.openInApp || "Continue in App")}</span>
            <span class="tg-settings-row-chev">${icons.chevronRight || ""}</span>
          </a>
          <button type="button" class="tg-settings-row" data-action="toggle-prefer-native-app">
            <span class="tg-settings-row-icon">${icons.target || ""}</span>
            <span class="tg-settings-row-label">${esc(wbCopy.openInAppAutoLabel || "Auto-open App")}</span>
            <span class="tg-settings-row-val">${esc(preferNativeApp ? wbCopy.openInAppAutoOn || "On" : wbCopy.openInAppAutoOff || "Off")}</span>
          </button>
        </div>`
      : "";

  const activeSavedOrigin =
    displayDevices.find((d) => d && activeDevId && d.deviceId === activeDevId)?.origin ||
    displayDevices[0]?.origin ||
    "";
  const rawHeroOrigin =
    activeOrigin && !/^https?:\/\/appassets\.androidplatform\.net\b/i.test(activeOrigin)
      ? activeOrigin
      : activeSavedOrigin && !/^https?:\/\/appassets\.androidplatform\.net\b/i.test(activeSavedOrigin)
        ? activeSavedOrigin
        : "";
  const hostOriginText = rawHeroOrigin ? rawHeroOrigin.replace(/^https?:\/\//i, "").replace(/\/+$/, "") : "";
  const heroTitle = String(c.tabConnect || "Connect");
  const showHeroOrigin = Boolean(
    hostOriginText &&
      hostOriginText.toLowerCase() !== heroTitle.toLowerCase() &&
      hostOriginText.toLowerCase() !== String(heroSubtitle || "").trim().toLowerCase()
  );
  const isAddExpanded = Boolean(addOpen || manualOpen || connectError || (Array.isArray(lanPeers) && lanPeers.length > 0));

  return `
    <div class="mobile-tab-panel connect-tab-panel" data-tab-panel="connect">
      <section class="connect-hero-card">
        <div class="connect-hero-body">
          <div class="connect-hero-top">
            <div class="connect-hero-ident">
              <span class="connect-hero-title-row">
                <span class="status-dot ${toneCls}" data-net-profile="tone" aria-hidden="true"></span>
                <span class="connect-hero-title">${esc(heroTitle)}</span>
              </span>
              ${showHeroOrigin ? `<div class="connect-hero-origin">${esc(hostOriginText)}</div>` : ""}
            </div>
            ${
              heroSubtitle
                ? `<span class="connect-hero-status"><span data-net-summary="connect-hero">${esc(heroSubtitle)}</span></span>`
                : `<span class="connect-hero-status" hidden><span data-net-summary="connect-hero"></span></span>`
            }
          </div>
          <div class="connect-hero-actions">
            <button
              type="button"
              class="btn btn-gold connect-hero-btn"
              data-action="${isAndroid ? "connect-toggle-add" : "open-peers-modal"}"
              aria-expanded="${isAndroid ? (isAddExpanded ? "true" : "false") : "false"}"
            >
              ${icons.plus || "+"}<span>${esc(c.connectAddComputerBtn || c.connectAddHostBtn || "Add Computer")}</span>
            </button>
            <button type="button" class="btn connect-hero-btn" data-action="connect-open-network">
              ${icons.activity || icons.radio || ""}<span>${esc(c.connectNetworkBtn || c.meNetworkRow || "Network")}</span>
            </button>
          </div>
        </div>
      </section>

      ${externalAppGroupHtml}

      <section class="mobile-tab-section">
        <div class="mobile-tab-sec-head">
          <span class="connect-sec-kicker">${esc(c.connectDevicesTag || "My Computers")} · ${displayDevices.length}</span>
        </div>
        <div class="tg-settings-list connect-device-list">
          ${displayDevices
            .map((dev) => {
              const rowId = resolveRowDeviceId(dev);
              const name = resolveDevLabel(dev);
              const note = resolveDevNote(dev);
              const host = resolveDevHost(dev);
              const active = isDevActive(dev);
              const online = isDevOnline(dev);
              const statusText = online
                ? c.contactsOnlineTag || pCopy.statusOnline || "Online"
                : c.contactsOfflineTag || pCopy.statusReconnecting || "Offline";
              const subText = note || (host ? `${statusText} · ${host}` : statusText);
              return `
                <button
                  type="button"
                  class="tg-settings-row connect-device-row${active ? " is-active" : ""}"
                  data-action="connect-open-device-detail"
                  data-device-id="${esc(rowId)}"
                >
                  ${renderDeviceAvatarMarkup(dev, { icons, active, extraClass: "connect-dev-avatar" })}
                  <span class="tg-settings-row-text">
                    <span class="tg-settings-row-label">${esc(name)}</span>
                    <span class="tg-settings-row-sub">${esc(subText)}</span>
                  </span>
                  ${
                    active
                      ? `<span class="connect-device-active-badge">${esc(c.connectActiveBadge || "Active")}</span>`
                      : `<span class="connect-device-state-dot ${online ? "is-online" : "is-offline"}" aria-hidden="true"></span>`
                  }
                  <span class="tg-settings-row-chev">${icons.chevronRight || ""}</span>
                </button>
              `;
            })
            .join("")}
        </div>
      </section>

      ${
        isAndroid && isAddExpanded
          ? `<section class="mobile-tab-section connect-add-panel" id="connect-add-panel">
              <div class="connect-add-methods">
                <button type="button" class="btn btn-gold connect-hero-btn" data-action="connect-start-qr">
                  ${icons.qrCode || icons.smartphone || ""}<span>${esc(c.connectScanBtn || "Scan QR")}</span>
                </button>
              </div>
              <div class="mobile-tab-sec-head">
                <span class="connect-sec-kicker">${esc(c.connectNearbyTag || "Nearby Computers")}</span>
                <span class="connect-lan-badge"><span class="status-dot tone-ok" aria-hidden="true"></span><span>${esc(c.connectLanScanning || "Scanning")}</span></span>
              </div>
              <div class="mobile-tab-cards" id="connect-lan-list">
                ${renderMobileConnectLanListMarkup({ lanPeers, copy: c, icons })}
              </div>
              <details class="connect-manual-details" id="connect-manual-details"${manualOpen || connectError ? " open" : ""}>
                <summary class="connect-manual-summary">${esc(c.connectManualSummary || "Manual Pair / Paste Link")}</summary>
                <form id="connect-manual-form" class="connect-manual-form" autocomplete="off">
                  ${connectError ? `<div class="connect-inline-err" role="alert">${esc(connectError)}</div>` : ""}
                  <input
                    id="connect-endpoint-input"
                    class="connect-manual-input"
                    type="text"
                    value="${esc(endpointDraft)}"
                    placeholder="${esc(c.connectEndpointPlaceholder || "Paste pairing code, URL, or LAN address")}"
                    spellcheck="false"
                    data-protocol-paste-ignore="1"
                    ${connectBusy ? "disabled" : ""}
                  />
                  <div class="connect-manual-row">
                    <input
                      id="connect-key-input"
                      class="connect-manual-input"
                      type="password"
                      value="${esc(keyDraft)}"
                      placeholder="${esc(c.connectKeyPlaceholder || "Access key (optional if included)")}"
                      spellcheck="false"
                      data-protocol-paste-ignore="1"
                      ${connectBusy ? "disabled" : ""}
                    />
                    <button type="submit" class="btn btn-gold connect-manual-submit" data-action="connect-submit-manual" ${connectBusy ? "disabled" : ""}>
                      ${esc(connectBusy ? c.connectConnectingBtn || "Connecting..." : c.connectSubmitBtn || "Connect")}
                    </button>
                  </div>
                </form>
              </details>
            </section>`
          : ""
      }
    </div>
  `;
}

export function sortBotsByRecent(bots = []) {
  return [...(Array.isArray(bots) ? bots : [])].sort((a, b) => {
    const ta = Number(a?.lastActiveAt || a?.runtime?.lastInteraction || a?.updatedAt || a?.createdAt || 0);
    const tb = Number(b?.lastActiveAt || b?.runtime?.lastInteraction || b?.updatedAt || b?.createdAt || 0);
    if (tb !== ta) return tb - ta;
    return String(a?.name || a?.botId || "").localeCompare(String(b?.name || b?.botId || "")) ||
      String(a?.botId || "").localeCompare(String(b?.botId || ""));
  });
}

function buildContactsCatalog({
  devices = [],
  engines = [],
  bots = [],
  templates = [],
  rooms = [],
  activeDeviceId = "",
  serverName = "",
} = {}) {
  const devList = Array.isArray(devices) && devices.length > 0
    ? devices
    : [{ deviceId: activeDeviceId || "local", alias: serverName || "LocalMCP", isSelf: true, online: true }];
  const allEngines = (Array.isArray(engines) ? engines : []).filter((e) => e && e.engine);
  const isEngineReady = (e) => Boolean(e.available || e.cliReady || e.running);
  const isEngineStoppedInstalled = (e) =>
    !isEngineReady(e) &&
    Boolean(
      e.canLaunch ||
        (e.installed && (e.desktopInstalled || e.issue === "not_running" || e.activationMode === "needs_desktop_open"))
    );
  const externalContacts = devList.filter((d) => d?.contactType === "contact");
  const roomList = [];
  const botList = sortBotsByRecent(bots);
  const readyEngines = allEngines.filter(isEngineReady);
  const stoppedEngines = allEngines.filter(isEngineStoppedInstalled);
  const templateList = Array.isArray(templates) ? templates : [];
  const entries = [];
  for (const bot of botList) {
    const id = String(bot?.botId || "").trim();
    if (!id) continue;
    entries.push({ key: `bot:${id}`, kind: "bot", data: bot });
  }
  for (const contact of externalContacts) {
    const id = String(contact?.deviceId || "").trim();
    if (!id) continue;
    entries.push({ key: `ext:${id}`, kind: "external", data: contact });
  }
  for (const eng of readyEngines) {
    entries.push({ key: `engine:${eng.engine}`, kind: "engine-ready", data: eng });
  }
  for (const eng of stoppedEngines) {
    entries.push({ key: `engine:${eng.engine}`, kind: "engine-stopped", data: eng });
  }
  for (const tpl of templateList) {
    const id = String(tpl?.id || tpl?.name || "").trim();
    if (!id) continue;
    entries.push({ key: `tpl:${id}`, kind: "template", data: tpl });
  }
  return {
    externalContacts,
    rooms: roomList,
    bots: botList,
    readyEngines,
    stoppedEngines,
    templates: templateList,
    entries,
  };
}

export function resolveSelectedContactKey(params = {}, preferredKey = "") {
  const catalog = buildContactsCatalog(params);
  if (catalog.entries.length === 0) return "";
  const clean = String(preferredKey || "").trim();
  if (clean && catalog.entries.some((entry) => entry.key === clean)) return clean;
  return catalog.entries[0].key;
}

export function renderDesktopContactDetailMarkup({
  devices = [],
  engines = [],
  bots = [],
  canManageBots = true,
  templates = [],
  rooms = [],
  activeDeviceId = "",
  serverName = "",
  selectedContactKey = "",
  pcSidebarCollapsed = false,
  showBackButton = false,
  engineLabel = (e) => e,
  renderEngineIcon = null,
  launchingEngines = null,
  stoppingEngines = null,
  canDispatchAgents = true,
  agentIdleStopMinutes = 0,
  copy = {},
  navCopy = {},
  icons = {},
} = {}) {
  const c = copy || {};
  const catalog = buildContactsCatalog({ devices, engines, bots, templates, rooms, activeDeviceId, serverName });
  const launchingSet = launchingEngines instanceof Set ? launchingEngines : new Set();
  const stoppingSet = stoppingEngines instanceof Set ? stoppingEngines : new Set();
  const idleMinutes = Number(agentIdleStopMinutes || 0) || 0;
  const formatIdleLabel = (m) => (m >= 60 && m % 60 === 0 ? `${m / 60}h` : `${m}m`);
  const activeKey = resolveSelectedContactKey(
    { devices, engines, bots, templates, rooms, activeDeviceId, serverName },
    selectedContactKey
  );
  const entry = catalog.entries.find((item) => item.key === activeKey) || null;
  const topProgressHtml = '<div class="lmcp-top-progress" aria-hidden="true"></div>';
  const expandBtn = showBackButton
    ? `<div class="contact-detail-topbar">
         <button
           type="button"
           class="btn btn-icon contact-detail-back-btn"
           data-action="back-list"
           aria-label="${esc(navCopy.backToList || "Back")}"
         >${icons.back || ""}</button>
         <span class="contact-detail-topbar-title">${esc(c.tabContacts || "Contacts")}</span>
       </div>`
    : pcSidebarCollapsed
      ? `<div class="contact-detail-topbar">
           <button
             type="button"
             class="btn btn-icon session-pane-collapse-btn"
             data-action="toggle-pc-sidebar"
             data-tip="${esc(navCopy.expandSidebar || "Expand sidebar")}"
             aria-label="${esc(navCopy.expandSidebar || "Expand sidebar")}"
           >${icons.sidebar || ""}</button>
           <span class="contact-detail-topbar-title">${esc(c.tabContacts || "Contacts")}</span>
         </div>`
      : "";

  if (!entry) {
    return `
      ${topProgressHtml}
      ${expandBtn}
      <div class="contact-detail-stage">
        <div class="contact-detail-card is-empty">
          <div class="contact-detail-empty-icon" aria-hidden="true">${icons.users || ""}</div>
          <div class="contact-detail-name">${esc(c.tabContacts || "Contacts")}</div>
          <div class="contact-detail-sub">${esc(c.noInstalledEnginesHint || "No installed AI engines available")}</div>
          <div class="contact-detail-actions">
            <button type="button" class="btn btn-gold contact-detail-share-btn" data-action="external-contact-share-invite">${icons.share || icons.link || ""}<span>${esc(c.externalContactShareInviteBtn || "Share Invite Link")}</span></button>
            <button type="button" class="btn" data-action="open-add-external-contact-modal">${icons.plus || "+"}<span>${esc(c.addExternalContactBtn || "Add")}</span></button>
          </div>
        </div>
      </div>
    `;
  }

  const renderInfoRows = (rows) => {
    const valid = rows.filter((row) => row && row.value);
    if (valid.length === 0) return "";
    return `
      <div class="contact-detail-divider"></div>
      <div class="contact-detail-rows">
        ${valid
          .map(
            (row) => `
              <div class="contact-detail-row">
                <span class="contact-detail-label">${esc(row.label)}</span>
                <span class="contact-detail-value${row.mono ? " is-mono" : ""}">${row.html || esc(row.value)}</span>
              </div>
            `
          )
          .join("")}
      </div>
    `;
  };

  let avatarHtml = "";
  let titleText = "";
  let subtitleText = "";
  let statusDotClass = "";
  let infoRows = [];
  let actionsHtml = "";

  if (entry.kind === "external") {
    const contact = entry.data;
    const name = formatCleanDeviceName(contact.alias || contact.name || contact.hostname || contact.deviceId || "Agent", "Agent");
    const online = Boolean(contact.online || contact.status === "online");
    const profile = contact.contactProfile || {};
    const ownerLabel = String(profile.ownerLabel || "").trim();
    const defEngine = String(profile.defaultEngine || "").trim();
    const note = String(profile.note || "").trim();
    avatarHtml = `<div class="contact-detail-avatar">${esc(String(name).slice(0, 2).toUpperCase())}</div>`;
    titleText = name;
    subtitleText = c.contactsExternalTag || "External Agents";
    statusDotClass = online ? "status-ready" : "status-waiting";
    infoRows = [
      { label: c.externalContactPreviewStatus || "Status", value: online ? c.contactsOnlineTag || "Online" : c.contactsOfflineTag || "Offline" },
      { label: c.externalContactPreviewOwner || "Owner", value: ownerLabel },
      { label: c.externalContactEngineLabel || "Engine", value: defEngine ? engineLabel(defEngine) : "" },
      { label: c.externalContactPreviewDevice || "Device", value: String(contact.deviceId || ""), mono: true },
      { label: c.externalContactNoteLabel || "Note", value: note },
    ];
    actionsHtml = `
      <button type="button" class="btn btn-gold" data-action="contact-direct-chat" data-device-id="${esc(contact.deviceId || "")}">${icons.messageSquare || ""}<span>${esc(c.startDirectBtn || "Chat")}</span></button>
      <button type="button" class="btn" data-action="edit-external-contact" data-device-id="${esc(contact.deviceId || "")}">${icons.settings || icons.sliders || ""}<span>${esc(c.externalContactEdit || "Edit")}</span></button>
      <button type="button" class="btn btn-ghost contact-detail-danger-btn" data-action="remove-external-contact" data-device-id="${esc(contact.deviceId || "")}">${icons.trash || ""}<span>${esc(c.deleteBtn || "Delete")}</span></button>
    `;
  } else if (entry.kind === "bot") {
    const bot = entry.data;
    const isExternal = bot.runtimeKind === "external";
    const botState = resolveAvatarStateFromRuntime({ bot, runtime: bot.runtime });
    const stateText = resolveBotStateLabel(botState, c);
    avatarHtml = `<div class="contact-detail-avatar is-oba">${renderBotAvatarMarkup({
      avatar: bot.avatar,
      seedName: bot.name || bot.botId,
      state: botState,
      size: 54,
      followPointer: true,
      showStateDot: true,
      copy: c,
    })}</div>`;
    titleText = bot.name || bot.botId;
    const externalContact = isExternal ? resolveExternalBotContactFields(bot, c) : null;
    subtitleText = isExternal ? externalContact.sourceText : c.externalBotLocal || "Local Engine";
    statusDotClass = botState === "blocked" ? "status-error" : botState === "working" || botState === "thinking" ? "status-running" : botState === "waiting" ? "status-waiting" : isExternal ? (bot.online ? "status-ready" : "status-waiting") : bot.enabled === false ? "status-waiting" : "status-ready";
    infoRows = isExternal
      ? [
          { label: c.externalBotSource || "Source", value: externalContact.sourceText },
          { label: c.externalBotAddress || "Address", value: externalContact.addressText, mono: true },
          {
            label: c.externalContactPreviewStatus || "Status",
            value: `${c.externalBotExternal || "External Bot"} · ${stateText}`,
          },
          { label: c.externalBotDescription || "Description", value: String(bot.description || "").trim() },
          { label: "ID", value: String(bot.botId || ""), mono: true },
        ]
      : [
          {
            label: c.externalContactPreviewStatus || "Status",
            value: bot.enabled === false
              ? c.botUnavailable || "Bot is not ready"
              : `${c.contactsReadyTag || "Ready"} · ${stateText}`,
          },
          { label: c.externalBotRuntime || "Runtime", value: bot.defaultEngine ? engineLabel(bot.defaultEngine) : "Bot" },
          { label: c.botCwd || "Working Directory", value: String(bot.defaultCwd || "").trim(), mono: true },
          { label: c.externalBotDescription || "Description", value: String(bot.description || "").trim() },
          { label: "ID", value: String(bot.botId || ""), mono: true },
        ];
    if (!isExternal && canManageBots) {
      actionsHtml = `
        <button type="button" class="btn btn-gold" data-action="chat-bot" data-bot-id="${esc(bot.botId)}" ${bot.enabled === false ? "disabled" : ""}>${icons.messageSquare || ""}<span>${esc(c.botChat || "Chat")}</span></button>
        <button type="button" class="btn" data-action="edit-bot" data-bot-id="${esc(bot.botId)}">${icons.settings || icons.sliders || ""}<span>${esc(c.botEdit || "Edit Bot")}</span></button>
      `;
    } else if (isExternal && canManageBots) {
      actionsHtml = `
        <button type="button" class="btn btn-gold" data-action="chat-bot" data-bot-id="${esc(bot.botId)}" ${bot.enabled === false ? "disabled" : ""}>${icons.messageSquare || ""}<span>${esc(c.botChat || "Chat")}</span></button>
        <button type="button" class="btn" data-action="open-external-bot-details" data-bot-id="${esc(bot.botId)}">${icons.settings || icons.sliders || ""}<span>${esc(c.externalBotDetails || "Details")}</span></button>
      `;
    }
  } else if (entry.kind === "engine-ready") {
    const eng = entry.data;
    const name = engineLabel(eng.engine);
    const isStopping = stoppingSet.has(eng.engine);
    const showStop = Boolean(canDispatchAgents && (eng.canStopDesktop || eng.remoteLaunched));
    const statusText = eng.remoteLaunched
      ? idleMinutes > 0
        ? (c.remoteLaunchedIdleMeta || "Remotely started · Auto-stop {m}").replace("{m}", formatIdleLabel(idleMinutes))
        : c.remoteLaunchedMeta || "Remotely started"
      : c.contactsReadyTag || "Ready";
    avatarHtml = `<div class="contact-detail-avatar is-engine-avatar" aria-hidden="true">${renderEngineAvatarIcon(eng.engine, 28, renderEngineIcon)}</div>`;
    titleText = name;
    subtitleText = c.contactsBotsTag || "Agents";
    statusDotClass = "status-ready";
    infoRows = [
      { label: c.externalContactPreviewStatus || "Status", value: statusText },
      { label: "ID", value: String(eng.engine || ""), mono: true },
    ];
    actionsHtml = `
      <button type="button" class="btn btn-gold" data-action="contacts-start-engine" data-engine="${esc(eng.engine)}">${icons.messageSquare || ""}<span>${esc(c.startDirectBtn || "Chat")}</span></button>
      ${
        showStop
          ? `<button type="button" class="btn" data-action="stop-engine" data-engine="${esc(eng.engine)}" ${isStopping ? "disabled" : ""}>${esc(isStopping ? c.stoppingEngineBtn || "Stopping..." : c.stopEngineBtn || "Stop")}</button>`
          : ""
      }
    `;
  } else if (entry.kind === "engine-stopped") {
    const eng = entry.data;
    const name = engineLabel(eng.engine);
    const isLaunching = launchingSet.has(eng.engine);
    const launchAllowed = Boolean(canDispatchAgents && eng.canLaunch !== false);
    const btnText = isLaunching ? c.launchingEngineBtn || "Starting..." : c.launchEngineBtn || "Launch";
    const statusText = isLaunching ? c.launchingEngineBtn || "Starting..." : c.installedNotRunningTag || "Installed · Stopped";
    avatarHtml = `<div class="contact-detail-avatar is-engine-avatar" aria-hidden="true">${renderEngineAvatarIcon(eng.engine, 28, renderEngineIcon)}</div>`;
    titleText = name;
    subtitleText = c.contactsBotsTag || "Agents";
    statusDotClass = isLaunching ? "status-running" : "status-waiting";
    infoRows = [
      { label: c.externalContactPreviewStatus || "Status", value: statusText },
      { label: "ID", value: String(eng.engine || ""), mono: true },
    ];
    actionsHtml = `
      <button
        type="button"
        class="btn${launchAllowed ? " btn-gold" : ""}"
        data-action="${launchAllowed ? "launch-engine" : "contacts-start-engine"}"
        data-engine="${esc(eng.engine)}"
        ${isLaunching ? "disabled" : ""}
      >${isLaunching ? `<span class="spin-glyph">${icons.loader || ""}</span>` : icons.play || ""}<span>${esc(btnText)}</span></button>
    `;
  } else if (entry.kind === "template") {
    const tpl = entry.data;
    avatarHtml = `<div class="contact-detail-avatar">${esc(String(tpl.name || "T").slice(0, 2).toUpperCase())}</div>`;
    titleText = tpl.name || "Template";
    subtitleText = c.contactsTemplatesTag || "Bot Templates";
    statusDotClass = "status-ready";
    infoRows = [
      { label: c.externalContactEngineLabel || "Engine", value: String(tpl.engine || "auto"), mono: true },
      { label: c.botPermissions || "Permissions", value: tpl.restrictedSandbox ? c.meRestrictedSandboxTag || "Read-only" : c.meFullCapabilityTag || "Full Access" },
    ];
    actionsHtml = `
      <button type="button" class="btn" data-action="room-open-templates-modal">${icons.settings || icons.sliders || ""}<span>${esc(c.templatesBtn || "Templates")}</span></button>
    `;
  }

  return `
    ${topProgressHtml}
    ${expandBtn}
    <div class="contact-detail-stage" data-contact-detail-key="${esc(entry.key)}">
      <div class="contact-detail-card">
        <div class="contact-detail-head">
          ${avatarHtml}
          <div class="contact-detail-identity">
            <div class="contact-detail-name-row">
              <span class="contact-detail-name">${esc(titleText)}</span>
              ${statusDotClass ? `<span class="status-dot ${statusDotClass}" aria-hidden="true"></span>` : ""}
            </div>
            <div class="contact-detail-sub">${esc(subtitleText)}</div>
          </div>
        </div>
        ${renderInfoRows(infoRows)}
        ${
          actionsHtml
            ? `<div class="contact-detail-divider"></div>
               <div class="contact-detail-actions">${actionsHtml}</div>`
            : ""
        }
      </div>
    </div>
  `;
}

export function renderMobileContactsTabMarkup({
  devices = [],
  engines = [],
  bots = [],
  canManageBots = true,
  templates = [],
  rooms = [],
  activeDeviceId = "",
  serverName = "",
  selectedContactKey = "",
  engineLabel = (e) => e,
  renderEngineIcon = null,
  launchingEngines = null,
  stoppingEngines = null,
  canDispatchAgents = true,
  agentIdleStopMinutes = 0,
  copy = {},
  icons = {},
} = {}) {
  const c = copy || {};
  const devList = Array.isArray(devices) && devices.length > 0
    ? devices
    : [{ deviceId: activeDeviceId || "local", alias: serverName || "LocalMCP", isSelf: true, online: true }];
  const allEngines = (Array.isArray(engines) ? engines : []).filter((e) => e && e.engine);
  const launchingSet = launchingEngines instanceof Set ? launchingEngines : new Set();
  const stoppingSet = stoppingEngines instanceof Set ? stoppingEngines : new Set();
  const isEngineReady = (e) => Boolean(e.available || e.cliReady || e.running);
  const isEngineStoppedInstalled = (e) =>
    !isEngineReady(e) &&
    Boolean(
      e.canLaunch ||
        (e.installed && (e.desktopInstalled || e.issue === "not_running" || e.activationMode === "needs_desktop_open"))
    );
  const readyEngines = allEngines.filter(isEngineReady);
  const stoppedEngines = allEngines.filter(isEngineStoppedInstalled);
  const idleMinutes = Number(agentIdleStopMinutes || 0) || 0;
  const formatIdleLabel = (m) => (m >= 60 && m % 60 === 0 ? `${m / 60}h` : `${m}m`);

  const activeContactKey = String(selectedContactKey || "").trim();
  const isKeySelected = (key) => (activeContactKey && key === activeContactKey ? " is-selected" : "");

  const renderReadyEngineRow = (eng) => {
    const name = engineLabel(eng.engine);
    const key = `engine:${eng.engine}`;
    const isStopping = stoppingSet.has(eng.engine);
    const showStop = Boolean(canDispatchAgents && (eng.canStopDesktop || eng.remoteLaunched));
    const metaText = eng.remoteLaunched
      ? idleMinutes > 0
        ? (c.remoteLaunchedIdleMeta || "Remotely started · Auto-stop {m}").replace("{m}", formatIdleLabel(idleMinutes))
        : c.remoteLaunchedMeta || "Remotely started"
      : c.contactsReadyTag || "Ready";
    if (showStop) {
      return `
        <div class="mobile-contact-row is-split${isKeySelected(key)}" data-contact-key="${esc(key)}">
          <button type="button" class="mobile-contact-main-btn" data-action="contacts-start-engine" data-engine="${esc(eng.engine)}">
            <span class="mobile-contact-avatar is-engine-avatar" aria-hidden="true">${renderEngineAvatarIcon(eng.engine, 18, renderEngineIcon)}</span>
            <span class="mobile-contact-body">
              <span class="mobile-contact-title">${esc(name)}</span>
              <span class="mobile-contact-meta">${esc(metaText)}</span>
            </span>
          </button>
          <span class="mobile-contact-actions">
            <button
              type="button"
              class="btn btn-compact mobile-contact-stop-btn"
              data-action="stop-engine"
              data-engine="${esc(eng.engine)}"
              title="${esc(c.stopEngineTitle || "Stop")}"
              aria-label="${esc(c.stopEngineTitle || "Stop")} ${esc(name)}"
              ${isStopping ? "disabled" : ""}
            >${esc(isStopping ? c.stoppingEngineBtn || "Stopping..." : c.stopEngineBtn || "Stop")}</button>
            <button type="button" class="btn btn-compact btn-gold" data-action="contacts-start-engine" data-engine="${esc(eng.engine)}">${esc(c.startDirectBtn || "Chat")}</button>
          </span>
        </div>
      `;
    }
    return `
      <button type="button" class="mobile-contact-row${isKeySelected(key)}" data-contact-key="${esc(key)}" data-action="contacts-start-engine" data-engine="${esc(eng.engine)}">
        <span class="mobile-contact-avatar is-engine-avatar" aria-hidden="true">${renderEngineAvatarIcon(eng.engine, 18, renderEngineIcon)}</span>
        <span class="mobile-contact-body">
          <span class="mobile-contact-title">${esc(name)}</span>
          <span class="mobile-contact-meta">${esc(metaText)}</span>
        </span>
        <span class="btn btn-compact btn-gold">${esc(c.startDirectBtn || "Chat")}</span>
      </button>
    `;
  };

  const renderStoppedEngineRow = (eng) => {
    const name = engineLabel(eng.engine);
    const key = `engine:${eng.engine}`;
    const isLaunching = launchingSet.has(eng.engine);
    const launchAllowed = Boolean(canDispatchAgents && eng.canLaunch !== false);
    const btnText = isLaunching
      ? c.launchingEngineBtn || "Starting..."
      : c.launchEngineBtn || "Launch";
    const metaText = isLaunching
      ? c.launchingEngineBtn || "Starting..."
      : c.installedNotRunningTag || "Installed · Stopped";
    return `
      <button
        type="button"
        class="mobile-contact-row is-stopped${isLaunching ? " is-launching" : ""}${isKeySelected(key)}"
        data-contact-key="${esc(key)}"
        data-action="${launchAllowed ? "launch-engine" : "contacts-start-engine"}"
        data-engine="${esc(eng.engine)}"
        ${isLaunching ? 'aria-busy="true"' : ""}
      >
        <span class="mobile-contact-avatar is-engine-avatar" aria-hidden="true">${renderEngineAvatarIcon(eng.engine, 18, renderEngineIcon)}</span>
        <span class="mobile-contact-body">
          <span class="mobile-contact-title">${esc(name)}</span>
          <span class="mobile-contact-meta mobile-contact-status-line">
            <span class="status-dot ${isLaunching ? "status-running" : "status-waiting"}" aria-hidden="true"></span>
            <span>${esc(metaText)}</span>
          </span>
        </span>
        <span class="btn btn-compact${launchAllowed ? " btn-gold" : ""}">${isLaunching ? `<span class="spin-glyph">${icons.loader || ""}</span>` : icons.play || ""}<span>${esc(btnText)}</span></span>
      </button>
    `;
  };

  const botList = sortBotsByRecent(bots);
  const activeEngineCount = readyEngines.length + stoppedEngines.length;

  const externalContacts = devList.filter((d) => d?.contactType === "contact");

  const botRowsHtml = botList.map((bot) => {
    const botKey = `bot:${String(bot.botId || "").trim()}`;
    const botState = resolveAvatarStateFromRuntime({ bot, runtime: bot.runtime });
    const stateLabel = resolveBotStateLabel(botState, c);
    const avatarHtml = `<span class="mobile-contact-avatar is-oba">${renderBotAvatarMarkup({
      avatar: bot.avatar,
      seedName: bot.name || bot.botId,
      state: botState,
      size: 34,
      showStateDot: true,
      copy: c,
    })}</span>`;
    const externalContact = bot.runtimeKind === "external" ? resolveExternalBotContactFields(bot, c) : null;
    return bot.runtimeKind === "external"
      ? `<div class="mobile-contact-row is-split${isKeySelected(botKey)}" data-contact-key="${esc(botKey)}"><button type="button" class="mobile-contact-main-btn" data-action="chat-bot" data-bot-id="${esc(bot.botId)}" ${bot.enabled === false ? "disabled" : ""}>${avatarHtml}<span class="mobile-contact-body"><span class="mobile-contact-title">${esc(bot.name || bot.botId)}</span><span class="mobile-contact-meta">${esc(externalContact.sourceText)}</span>${externalContact.addressText ? `<span class="mobile-contact-meta mobile-contact-address">${esc(externalContact.addressText)}</span>` : ""}</span></button><span class="mobile-contact-actions"><button type="button" class="btn btn-compact btn-gold mobile-contact-primary-btn" data-action="chat-bot" data-bot-id="${esc(bot.botId)}" ${bot.enabled === false ? "disabled" : ""}>${esc(c.botChat || "Chat")}</button></span></div>`
      : `<div class="mobile-contact-row is-split${isKeySelected(botKey)}" data-contact-key="${esc(botKey)}"><button type="button" class="mobile-contact-main-btn" data-action="select-contact" data-bot-id="${esc(bot.botId)}">${avatarHtml}<span class="mobile-contact-body"><span class="mobile-contact-title">${esc(bot.name || bot.botId)}</span><span class="mobile-contact-meta">${esc(bot.enabled === false ? c.botUnavailable || "Bot is not ready" : bot.defaultEngine ? engineLabel(bot.defaultEngine) : "Bot")} · ${esc(stateLabel)}</span></span></button><span class="mobile-contact-actions"><button type="button" class="btn btn-compact btn-icon mobile-contact-edit-btn" data-action="edit-bot" data-bot-id="${esc(bot.botId)}" title="${esc(c.botEdit || "Edit Bot")}" aria-label="${esc(c.botEdit || "Edit Bot")}">${icons.settings || icons.sliders || "..."}</button><button type="button" class="btn btn-compact btn-gold mobile-contact-primary-btn" data-action="chat-bot" data-bot-id="${esc(bot.botId)}" ${bot.enabled === false ? "disabled" : ""}>${esc(c.botChat || "Chat")}</button></span></div>`;
  }).join("");

  return `
    <div class="mobile-tab-panel" data-tab-panel="contacts">
      ${botList.length > 0 || canManageBots ? `<section class="mobile-tab-section" data-contacts-bots-top="1">
        <div class="mobile-tab-sec-head">
          <span class="room-section-tag">[ ${esc(c.contactsMyBotsTag || c.botsTitle || "My Bots")} · ${botList.length} ]</span>
          ${canManageBots ? `<span class="mobile-sec-head-actions"><button type="button" class="btn btn-compact btn-icon" data-action="open-bot-manager" title="${esc(c.botsTitle || "My Bots")}" aria-label="${esc(c.botsTitle || "My Bots")}">${icons.settings || icons.sliders || "..."}</button><button type="button" class="btn btn-gold btn-compact" data-action="create-bot" title="${esc(c.botCreate || "Create Bot")}" aria-label="${esc(c.botCreate || "Create Bot")}">${icons.plus || "+"}<span>${esc(c.botCreate || "Create Bot")}</span></button></span>` : ""}
        </div>
        <div class="mobile-tab-cards">
          ${botList.length === 0 ? `<div class="mobile-tab-empty">${esc(c.botsTitle || "My Bots")}</div>` : botRowsHtml}
        </div>
      </section>` : ""}
      <section class="mobile-tab-section">
        <div class="mobile-tab-sec-head">
          <span class="room-section-tag">[ ${esc(c.contactsExternalTag || "External Agents")} · ${externalContacts.length} ]</span>
          <button type="button" class="btn btn-gold btn-compact" data-action="open-add-external-contact-modal" title="${esc(c.addExternalContactBtn || "Add")}" aria-label="${esc(c.addExternalContactBtn || "Add")}">${icons.plus || "+"}<span>${esc(c.addExternalContactBtn || "Add")}</span></button>
        </div>
        <div class="mobile-tab-cards">
          <button type="button" class="btn btn-gold external-contact-share-cta" data-action="external-contact-share-invite">${icons.share || icons.link || ""}<span>${esc(c.externalContactShareInviteBtn || "Share Invite Link")}</span></button>
          ${
            externalContacts.length === 0
              ? `<div class="mobile-tab-empty">${esc(c.emptyExternalContacts || "No external agents yet")}</div>`
              : externalContacts
                  .map((contact) => {
                    const name = formatCleanDeviceName(contact.alias || contact.name || contact.hostname || contact.deviceId || "Agent", "Agent");
                    const online = Boolean(contact.online || contact.status === "online");
                    const profile = contact.contactProfile || {};
                    const ownerLabel = String(profile.ownerLabel || "").trim();
                    const defEngine = String(profile.defaultEngine || "").trim();
                    const metaParts = [
                      online ? c.contactsOnlineTag || "Online" : c.contactsOfflineTag || "Offline",
                      ownerLabel,
                      defEngine ? engineLabel(defEngine) : "",
                    ].filter(Boolean);
                    const extKey = `ext:${String(contact.deviceId || "").trim()}`;
                    return `
                      <div class="mobile-contact-row is-split${contact.deviceId === activeDeviceId ? " is-active" : ""}${isKeySelected(extKey)}" data-contact-key="${esc(extKey)}">
                        <button
                          type="button"
                          class="mobile-contact-main-btn"
                          data-action="contact-direct-chat"
                          data-device-id="${esc(contact.deviceId || "")}"
                        >
                          <span class="mobile-contact-avatar">${esc(String(name).slice(0, 2).toUpperCase())}</span>
                          <span class="mobile-contact-body">
                            <span class="mobile-contact-title">${esc(name)}</span>
                            <span class="mobile-contact-meta">${esc(metaParts.join(" · "))}</span>
                          </span>
                        </button>
                        <div class="mobile-contact-actions">
                          <button type="button" class="btn btn-ghost btn-icon btn-compact" data-action="edit-external-contact" data-device-id="${esc(contact.deviceId || "")}" title="${esc(c.externalContactEdit || "Edit contact")}" aria-label="${esc(c.externalContactEdit || "Edit contact")}">${icons.settings || icons.sliders || "..."}</button>
                          <button type="button" class="btn btn-gold btn-compact" data-action="contact-direct-chat" data-device-id="${esc(contact.deviceId || "")}">${esc(c.directChatBtn || "Chat")}</button>
                          <button type="button" class="btn btn-ghost btn-icon btn-compact" data-action="remove-external-contact" data-device-id="${esc(contact.deviceId || "")}" title="${esc(c.deleteBtn || "Delete")}" aria-label="${esc(c.deleteBtn || "Delete")}">${icons.trash || "×"}</button>
                        </div>
                      </div>
                    `;
                  })
                  .join("")
          }
        </div>
      </section>

      <section class="mobile-tab-section">
        <div class="mobile-tab-sec-head">
          <span class="room-section-tag">[ ${esc(c.contactsBotsTag || "Agent Engines")} · ${activeEngineCount} ]</span>
        </div>
        <div class="mobile-tab-cards">
          ${
            activeEngineCount === 0
              ? `<div class="mobile-tab-empty">${esc(c.noInstalledEnginesHint || "No installed AI engines available")}</div>`
              : `${readyEngines.map((eng) => renderReadyEngineRow(eng)).join("")}${stoppedEngines.map((eng) => renderStoppedEngineRow(eng)).join("")}`
          }
        </div>
      </section>

      ${canManageBots ? `<section class="mobile-tab-section mobile-tab-footer-create" data-contacts-bottom-create="1">
        <div class="mobile-tab-sec-head">
          <span class="room-section-tag">[ ${esc(c.botCreate || "Create Bot")} ]</span>
          <button type="button" class="btn btn-gold btn-compact" data-action="create-bot" title="${esc(c.botCreate || "Create Bot")}" aria-label="${esc(c.botCreate || "Create Bot")}">${icons.plus || "+"}<span>${esc(c.botCreate || "Create Bot")}</span></button>
        </div>
      </section>` : ""}
    </div>
  `;
}

export function renderMobileAutomationTabMarkup({
  questions = [],
  questionDrafts = new Map(),
  rooms = [],
  triggersByRoom = new Map(),
  highlightedQuestionId = "",
  copy = {},
  icons = {},
  formatRelativeTime = (x) => x || "",
} = {}) {
  const c = copy || {};
  const qList = Array.isArray(questions) ? questions : [];
  const pendingCount = qList.filter((q) => q.status === "pending").length;
  const triggerItems = [];
  for (const r of Array.isArray(rooms) ? rooms : []) {
    const trgs = triggersByRoom.get(r.id) || [];
    for (const trg of trgs) {
      triggerItems.push({ room: r, trigger: trg });
    }
  }

  return `
    <div class="mobile-tab-panel" data-tab-panel="automation">
      <section class="mobile-tab-section">
        <div class="mobile-tab-sec-head">
          <span class="room-section-tag">[ ${esc(c.askInboxTag || "Pending Questions")} · ${pendingCount} ]</span>
        </div>
        <div class="mobile-tab-cards">
          ${
            qList.length === 0
              ? `<div class="mobile-tab-empty">${esc(c.askInboxEmpty || "No pending questions")}</div>`
              : qList
                  .map((q) =>
                    renderAskUserQuestionCardMarkup(q, {
                      draft: questionDrafts.get(q.id) || null,
                      highlightedId: highlightedQuestionId,
                      copy: c,
                      icons,
                      formatRelativeTime,
                    })
                  )
                  .join("")
          }
        </div>
      </section>
    </div>
  `;
}

export function renderPairedDevicesSectionMarkup({
  devices = [],
  activeDeviceId = "",
  nativeMobileDeviceId = "",
  isAndroid = false,
  copy = {},
  peersCopy = {},
  wbCopy = {},
  icons = {},
} = {}) {
  const list = Array.isArray(devices) ? devices : [];
  const pCopy = peersCopy || {};
  const c = copy || {};
  const w = wbCopy || {};
  const getLinkLbl = (dev) => {
    if (!dev || dev.isSelf || dev.transportMode === "local") {
      if (isAndroid) return pCopy.currentDeviceTag || "Active";
      return pCopy.linkLocal || "Local";
    }
    if (dev.transportMode === "direct" || dev.directLan) return pCopy.linkDirect || "Direct";
    return pCopy.linkRelay || "Relay";
  };

  return `
    <div class="me-group-block" data-me-paired-devices="1">
      <div class="me-net-section-title">${esc(pCopy.pairedDevicesSettingsRow || pCopy.pairedTitle || "Paired Devices")} · ${list.length}</div>
      <div class="me-paired-devices-card">
        <div class="me-paired-devices-list">
          ${list
            .map((dev) => {
              const devName = formatCleanDeviceName(
                dev.alias || dev.name || dev.hostname || dev.deviceId || "",
                dev.deviceId || ""
              );
              const isOnline = Boolean(dev.isSelf || dev.online || dev.status === "online");
              const linkLbl = getLinkLbl(dev);
              const rttMs =
                !dev.isSelf && isOnline && typeof dev.rttMs === "number" && Number.isFinite(dev.rttMs)
                  ? dev.rttMs
                  : null;
              const savedId = dev.savedDeviceId || dev.deviceId || "";
              const isActive = Boolean(
                activeDeviceId && (dev.deviceId === activeDeviceId || (savedId && savedId === activeDeviceId))
              );
              const switchAction = dev.savedMobile ? "connect-switch-saved-device" : "select-peer-device";
              const actionId = dev.savedMobile ? savedId : dev.deviceId;
              const canManageTrust =
                !dev.isSelf &&
                dev.contactType !== "contact" &&
                dev.permission !== "readonly" &&
                (!dev.savedMobile || dev.peerMerged);
              const trustText = dev.ownerAccess
                ? c.connectOwnerRevoke || "Revoke key access"
                : c.connectOwnerAllow || "Allow key access";
              const canRemoveSaved = Boolean(
                dev.savedMobile &&
                  !isActive &&
                  savedId !== nativeMobileDeviceId &&
                  dev.deviceId !== nativeMobileDeviceId
              );
              const statusText = !isOnline
                ? pCopy.statusReconnecting || "Waiting"
                : rttMs !== null
                  ? `${rttMs} ms`
                  : !dev.isSelf
                    ? pCopy.statusOnline || "Online"
                    : "";
              const iconKind = resolveDeviceIconKind(dev);
              return `
                <div class="me-paired-device-row${isActive ? " is-active" : ""}" data-paired-device-id="${esc(dev.deviceId || savedId)}">
                  <button
                    type="button"
                    class="me-paired-device-main${isActive ? " is-active" : ""}"
                    data-action="${switchAction}"
                    data-device-id="${esc(actionId)}"
                  >
                    <span class="status-dot ${isOnline ? "is-online" : "is-reconnecting"}" aria-hidden="true"></span>
                    <span class="me-paired-device-icon" data-device-icon-kind="${esc(iconKind)}" aria-hidden="true">${renderDeviceTypeIconSvg(dev, { icons })}</span>
                    <span class="me-paired-device-body">
                      <span class="me-paired-device-name" title="${esc(devName)}">${esc(devName)}</span>
                      <span class="me-paired-device-meta">
                        ${statusText ? `<span class="me-paired-device-status">${esc(statusText)}</span>` : ""}
                        <span class="device-link-tag">${esc(linkLbl)}</span>
                        ${!dev.isSelf && dev.permission === "readonly" ? `<span class="device-link-tag">${esc(pCopy.readonlyTag || "Read-only")}</span>` : ""}
                      </span>
                    </span>
                  </button>
                  <span class="me-paired-device-actions">
                    ${
                      canManageTrust
                        ? `<button type="button" class="btn btn-icon btn-compact me-paired-device-ctrl${dev.ownerAccess ? " is-active" : ""}" data-action="peer-toggle-owner-access" data-device-id="${esc(dev.deviceId || "")}" data-enabled="${dev.ownerAccess ? "1" : "0"}" title="${esc(trustText)}" aria-label="${esc(trustText)}">${icons.shield || icons.lock || ""}</button>`
                        : ""
                    }
                    ${
                      canRemoveSaved
                        ? `<button type="button" class="btn btn-icon btn-compact me-paired-device-ctrl" data-action="connect-remove-saved-device" data-device-id="${esc(savedId)}" title="${esc(w.removeBtn || "Remove")}" aria-label="${esc(w.removeBtn || "Remove")}">${icons.close || "×"}</button>`
                        : ""
                    }
                  </span>
                </div>
              `;
            })
            .join("")}
        </div>
        <div class="me-paired-devices-foot">
          <button type="button" class="btn btn-ghost me-paired-add-btn" data-action="open-peers-modal">
            ${icons.plus || "+"}
            <span>${esc(pCopy.addDeviceBtn || "Add Device")}</span>
          </button>
        </div>
      </div>
    </div>
  `;
}

export function renderMobileMeTabMarkup({
  serverName = "LocalMCP",
  deviceId = "",
  activeDeviceId = "",
  nativeMobileDeviceId = "",
  pairedDevices = [],
  policy = null,
  policyDraft = null,
  isAndroid = false,
  isDesktopEmbed = false,
  isAndroidExternalBrowser = false,
  openInAppUrl = "",
  preferNativeApp = false,
  appUpdateSlotHtml = "",
  appVersionName = "",
  nodeCaps = null,
  themeMode = "auto",
  themeDisplayLabel = "",
  langPref = "auto",
  resolvedLang = "",
  runningSendMode = "steer",
  agentIdleStopMinutes = 0,
  mobileNotifMode = "action_only",
  meSubView = "",
  meParentView = "",
  devicesCount = 1,
  pendingQuestionCount = 0,
  updateStatus = null,
  hostUpdateChecking = false,
  hasNativeUpdate = false,
  nativeLatestVersion = "",
  currentVersion = "",
  connectionMode = "",
  netTelemetryText = "",
  netTone = "muted",
  routePref = "auto",
  netDiag = null,
  recentErrors = [],
  communityUrl = "",
  diagnosticChannel = "",
  diagnosticTransport = "",
  diagnosticLatencyMs = null,
  automationHtml = "",
  tempFilesState = null,
  formatBytes = null,
  permsLabel = "",
  quotaLabel = "",
  logoutLabel = "",
  publicShareStats = null,
  remoteDesktopState = null,
  shareCopy = {},
  copy = {},
  wbCopy = {},
  icons = {},
} = {}) {
  const c = copy || {};
  const effPolicy = policyDraft || policy || { policyMd: "", policyAckToken: "", defaultRestrictedSandbox: false };
  const autoLangLabel = c.meRouteAutoShort || wbCopy.langAuto || "Auto";
  const langs = [
    { id: "auto", label: autoLangLabel },
    { id: "zh", label: "简体中文" },
    { id: "zh-Hant", label: "繁體中文" },
    { id: "en", label: "English" },
    { id: "ja", label: "日本語" },
    { id: "es", label: "Español" },
    { id: "ko", label: "한국어" },
    { id: "fr", label: "Français" },
    { id: "de", label: "Deutsch" },
    { id: "pt", label: "Português" },
  ];
  const curLangObj = langs.find((l) => l.id === langPref) || langs[0];
  const chev = icons.chevronRight || "";
  const backIcon = icons.back || "";
  const sub = String(meSubView || "");

  const rootLabel = c.tabMe || "Settings";
  const parentLabel =
    meParentView === "general"
      ? c.meGeneralTag || "General"
      : meParentView === "policy"
        ? c.mePolicyTag || "Collab & Runtime"
        : meParentView === "about"
          ? c.meAboutTag || "About LocalMCP"
          : rootLabel;
  const renderSettingsSubHeader = (title) => `
    <div class="tg-settings-header">
      <button type="button" class="tg-settings-back" data-action="me-subview-back" aria-label="${esc(c.meBackLabel || "Back")}">
        ${backIcon}
        <span class="tg-settings-crumb-parent">${esc(parentLabel)}</span>
        <span class="tg-settings-crumb-sep" aria-hidden="true">/</span>
        <span class="tg-settings-crumb-cur">${esc(title)}</span>
      </button>
    </div>
  `;

  const policyStatusShort = effPolicy.defaultRestrictedSandbox
    ? c.meRestrictedSandboxTag || "Read-only"
    : c.meFullCapabilityTag || "Full Access";
  const themeLabel = themeDisplayLabel || String(themeMode || "auto").toUpperCase();
  const pendingNum = Number(pendingQuestionCount || 0);
  const upd = updateStatus;
  const hasDesktopUpdate =
    Boolean(upd && upd.policy !== "disabled" && (upd.state === "available" || upd.state === "ready_to_restart"));
  const hasRowUpdate = isAndroid ? Boolean(hasNativeUpdate) : hasDesktopUpdate;
  const cleanCurrentVer = String(currentVersion || upd?.updateInfo?.currentVersion || "").replace(/^v/i, "");
  const desktopLatestVer = String(upd?.updateInfo?.latestVersion || "").replace(/^v/i, "");
  const resolvedVer = isAndroid ? appVersionName || currentVersion : currentVersion;
  const rowLatestVer = isAndroid
    ? String(nativeLatestVersion || "").replace(/^v/i, "")
    : desktopLatestVer;
  const updateValueText = hasRowUpdate && rowLatestVer
    ? !isAndroid && cleanCurrentVer && cleanCurrentVer !== rowLatestVer
      ? `v${cleanCurrentVer} → v${rowLatestVer}`
      : `v${rowLatestVer}`
    : !isAndroid && hostUpdateChecking
      ? wbCopy.hostUpdateCheckingBtn || "Checking..."
      : resolvedVer
        ? `v${String(resolvedVer).replace(/^v/i, "")}`
        : c.meUpToDate || "Up to date";
  const updateHref = upd?.updateInfo?.releaseUrl || "https://github.com/ssesweb/local-mcp/releases/latest";

  const pairedDevicesSectionHtml = renderPairedDevicesSectionMarkup({
    devices: pairedDevices,
    activeDeviceId: activeDeviceId || deviceId,
    nativeMobileDeviceId,
    isAndroid,
    copy: c,
    peersCopy: wbCopy?.peers || {},
    wbCopy,
    icons,
  });

  if (sub === "devices") {
    return `
      <div class="mobile-tab-panel tg-settings-panel" data-tab-panel="me" data-me-subview="devices">
        ${renderSettingsSubHeader(wbCopy?.peers?.pairedDevicesSettingsRow || wbCopy?.peers?.pairedTitle || "Paired Devices")}
        ${pairedDevicesSectionHtml}
      </div>
    `;
  }

  if (sub === "policy") {
    return `
      <div class="mobile-tab-panel tg-settings-panel" data-tab-panel="me" data-me-subview="policy">
        ${renderSettingsSubHeader(c.mePolicyTag || "Collab & Runtime")}
        <div class="tg-settings-list">
          <button type="button" class="tg-settings-row" data-action="me-open-subview" data-me-subview="devices" data-me-parent="policy">
            <span class="tg-settings-row-icon">${icons.monitor || icons.laptop || icons.sliders || ""}</span>
            <span class="tg-settings-row-label">${esc(wbCopy?.peers?.pairedDevicesSettingsRow || wbCopy?.peers?.pairedTitle || "Paired Devices")}</span>
            <span class="tg-settings-row-val">${esc(String(Math.max(1, Number(devicesCount || pairedDevices.length || 1))))}</span>
            <span class="tg-settings-row-chev">${chev}</span>
          </button>
          <button type="button" class="tg-settings-row" data-action="me-open-subview" data-me-subview="automation" data-me-parent="policy">
            <span class="tg-settings-row-icon">${icons.zap || icons.sliders || ""}</span>
            <span class="tg-settings-row-label">${esc(c.meAutomationRow || c.tabAutomation || "Automation")}</span>
            ${pendingNum > 0 ? `<span class="tg-settings-row-badge">${pendingNum > 99 ? "99+" : pendingNum}</span>` : ""}
            <span class="tg-settings-row-chev">${chev}</span>
          </button>
          <button type="button" class="tg-settings-row" data-action="open-quota">
            <span class="tg-settings-row-icon">${icons.gauge || ""}</span>
            <span class="tg-settings-row-label">${esc(quotaLabel || c.meQuotaRow || "Quota")}</span>
            <span class="tg-settings-row-chev">${chev}</span>
          </button>
        </div>

        <div class="me-group-block">
          <div class="me-net-section-title">${esc(c.mePolicyRulesTitle || "Collab Rules")}</div>
          <div class="me-policy-card">
            <label class="toggle-filter me-sandbox-toggle">
              <input type="checkbox" id="me-restricted-sandbox-chk" ${effPolicy.defaultRestrictedSandbox ? "checked" : ""} />
              <span>${esc(c.meRestrictedSandboxLabel || "Default read-only sandbox")}</span>
            </label>
            <textarea
              id="me-policy-md-input"
              class="me-policy-textarea"
              rows="6"
              spellcheck="false"
            >${esc(effPolicy.policyMd || "")}</textarea>
            <div class="me-policy-token-row">
              <span class="me-policy-token-label">${esc(c.mePolicyTokenLabel || "Verify Code")}</span>
              <code class="me-policy-token-val">${esc(effPolicy.policyAckToken || "")}</code>
              <button type="button" class="btn btn-compact" data-action="me-rotate-policy-token">${esc(c.mePolicyRotateBtn || "Refresh")}</button>
            </div>
            <div class="me-policy-foot">
              <button type="button" class="btn btn-gold me-policy-save-btn" data-action="me-save-policy">${esc(c.mePolicySaveBtn || "Save Rules")}</button>
            </div>
            <label class="toggle-filter me-sandbox-toggle">
              <input
                type="checkbox"
                id="me-public-share-chk"
                data-action="me-toggle-public-share"
                ${publicShareStats?.enabled !== false ? "checked" : ""}
              />
              <span>${esc(shareCopy.publicShareLabel || "Public Read-Only Share")}</span>
            </label>
            <div class="me-policy-token-row">
              <span class="me-policy-token-label">${esc(shareCopy.publicShareActive || "Active Share Links")}</span>
              <code class="me-policy-token-val">${Number(publicShareStats?.activeCount || 0)}</code>
              <button
                type="button"
                class="btn btn-compact"
                data-action="me-revoke-all-shares"
                ${publicShareStats?.revoking || Number(publicShareStats?.activeCount || 0) === 0 ? "disabled" : ""}
              >${esc(shareCopy.publicShareRevokeAll || "Revoke All")}</button>
            </div>
          </div>
        </div>

        ${(() => {
          const rd = remoteDesktopState || {};
          const rdBusy = Boolean(rd.busy);
          const rdState = String(rd.state || "disabled");
          const rdRunning = Boolean(rd.running);
          const rdInstalled = Boolean(rd.installed);
          const rdSupported = rd.supported !== false;
          const rdStatusText =
            rdState === "running"
              ? shareCopy.rdStatusRunning || "Running"
              : rdState === "downloading"
                ? shareCopy.rdStatusDownloading || "Downloading"
                : rdState === "verifying"
                  ? shareCopy.rdStatusVerifying || "Verifying SHA-256"
                  : rdState === "starting"
                    ? shareCopy.rdStatusStarting || "Starting"
                    : rdState === "unsupported"
                      ? shareCopy.rdStatusUnsupported || "Unsupported platform"
                      : rdState === "error"
                        ? shareCopy.rdStatusError || "Error"
                        : shareCopy.rdStatusDisabled || "Disabled";
          const rdUrl = rdRunning && /^https?:\/\//i.test(String(rd.connectUrl || "")) ? String(rd.connectUrl) : "";
          return `
        <div class="me-group-block" data-remote-desktop-card="true">
          <div class="me-net-section-title">${esc(shareCopy.rdTitle || "Remote Desktop (TailRemote)")}</div>
          <div class="me-policy-card">
            <div class="me-policy-token-row">
              <span class="me-policy-token-label">${esc(rdStatusText)}</span>
              <code class="me-policy-token-val">${esc(String(rd.version || "v2.4.0"))}</code>
              ${
                rdRunning || rd.enabled
                  ? `<button type="button" class="btn btn-compact" data-action="me-rd-disable"${rdBusy ? " disabled" : ""}>${esc(shareCopy.rdDisableBtn || "Disable")}</button>`
                  : `<button type="button" class="btn btn-gold btn-compact" data-action="me-rd-enable"${rdBusy || !rdSupported ? " disabled" : ""}>${esc(shareCopy.rdEnableBtn || "Enable")}</button>`
              }
              ${
                rdInstalled
                  ? `<button type="button" class="btn btn-compact" data-action="me-rd-uninstall"${rdBusy ? " disabled" : ""}>${esc(shareCopy.rdUninstallBtn || "Remove")}</button>`
                  : ""
              }
            </div>
            ${rdUrl ? `<div class="me-policy-token-row"><a class="me-release-link" href="${esc(rdUrl)}" target="_blank" rel="noopener noreferrer">${esc(rdUrl)}</a></div>` : ""}
            ${rdRunning && rd.qrSvg ? `<div class="me-rd-qr">${rd.qrSvg}</div>` : ""}
            ${rd.unsupportedReason ? `<p class="me-release-summary">${esc(rd.unsupportedReason)}</p>` : ""}
            ${rd.error && !rd.unsupportedReason ? `<p class="me-release-summary">${esc(rd.error)}</p>` : ""}
            <p class="me-release-summary">${esc(shareCopy.rdNetworkNote || "LAN / Tailscale only (TCP 7443/7444 + WebRTC UDP). Not exposed to public tunnel.")}</p>
            <p class="me-release-summary">${esc(shareCopy.rdAttribution || "TailRemote is an independent AGPL-3.0 external component by Lewis Orton. Not bundled with LocalMCP.")}</p>
          </div>
        </div>`;
        })()}

        <div class="me-group-block">
          <div class="me-net-section-title">${esc(c.mePolicyRuntimeTitle || "Session Runtime")}</div>
          <div class="me-runtime-card">
            <div class="me-control-block">
              <div class="me-control-head">
                <span class="me-control-title">${esc(c.meRunningSendTag || "Send While Replying")}</span>
                <span class="me-control-hint">${esc(c.meRunningSendHint || "Steer live or queue next")}</span>
              </div>
              <div class="me-seg-control is-cols-2 me-send-mode-seg" role="group" aria-label="${esc(c.meRunningSendTag || "Send While Replying")}">
                <button type="button" class="lang-seg-btn${runningSendMode !== "queue" ? " is-active" : ""}" data-action="set-running-send-mode" data-mode="steer">${esc(c.meRunningSendSteer || "Steer Now")}</button>
                <button type="button" class="lang-seg-btn${runningSendMode === "queue" ? " is-active" : ""}" data-action="set-running-send-mode" data-mode="queue">${esc(c.meRunningSendQueue || "Queue")}</button>
              </div>
            </div>

            <div class="me-control-block">
              <div class="me-control-head">
                <span class="me-control-title">${esc(c.meIdleStopTag || "Auto-Exit Idle Engine")}</span>
                <span class="me-control-hint">${esc(c.meIdleStopHint || "Frees RAM when idle")}</span>
              </div>
              <div class="me-seg-control is-cols-4 me-idle-stop-seg" role="group" aria-label="${esc(c.meIdleStopTag || "Auto-Exit Idle Engine")}">
                ${[
                  [0, c.meIdleStopOff || "Off"],
                  [30, c.meIdleStop30m || "30m"],
                  [60, c.meIdleStop60m || "1h"],
                  [120, c.meIdleStop120m || "2h"],
                ]
                  .map(
                    ([mins, lbl]) =>
                      `<button type="button" class="lang-seg-btn${Number(agentIdleStopMinutes || 0) === mins ? " is-active" : ""}" data-action="set-agent-idle-stop" data-minutes="${mins}">${esc(lbl)}</button>`
                  )
                  .join("")}
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  if (sub === "general") {
    const notifMode = mobileNotifMode === "all" || mobileNotifMode === "off" ? mobileNotifMode : "action_only";
    const notifOptions = [
      {
        id: "all",
        shortLabel: c.meNotifAllShort || "All",
        desc: c.meNotifAllDesc || "Background alerts for approvals, questions, errors, and completions",
      },
      {
        id: "action_only",
        shortLabel: c.meNotifActionShort || "Action Only",
        desc: c.meNotifActionDesc || "Default: background alerts only for approvals, questions, and errors",
      },
      {
        id: "off",
        shortLabel: c.meNotifOffShort || "Off",
        desc: c.meNotifOffDesc || "Mute task notifications (keeps background connection active)",
      },
    ];
    const activeNotifOpt = notifOptions.find((o) => o.id === notifMode) || notifOptions[1];
    return `
      <div class="mobile-tab-panel tg-settings-panel" data-tab-panel="me" data-me-subview="general">
        ${renderSettingsSubHeader(c.meGeneralTag || "General")}
        <div class="tg-settings-list">
          <button type="button" class="tg-settings-row" data-action="toggle-theme">
            <span class="tg-settings-row-icon">${themeMode === "light" ? icons.sun || "" : icons.moon || ""}</span>
            <span class="tg-settings-row-label">${esc(c.meAppearanceTag || "Appearance")}</span>
            <span class="tg-settings-row-val">${esc(themeLabel)}</span>
            <span class="tg-settings-row-chev">${chev}</span>
          </button>

          <button type="button" class="tg-settings-row" data-action="me-open-subview" data-me-subview="language" data-me-parent="general">
            <span class="tg-settings-row-icon">${icons.globe || ""}</span>
            <span class="tg-settings-row-label">${esc(c.meLanguageTag || "Language")}</span>
            <span class="tg-settings-row-val">${esc(curLangObj.label)}</span>
            <span class="tg-settings-row-chev">${chev}</span>
          </button>

          <button type="button" class="tg-settings-row" data-action="me-open-subview" data-me-subview="network" data-me-parent="general">
            <span class="tg-settings-row-icon">${icons.radio || icons.activity || ""}</span>
            <span class="tg-settings-row-label">${esc(c.meNetworkRow || "Network & Route")}</span>
            <span class="tg-settings-row-val" data-net-summary="me-row">${esc(netTelemetryText || "")}</span>
            <span class="tg-settings-row-chev">${chev}</span>
          </button>
        </div>

        <div class="me-group-block">
          <div class="me-net-section-title">${esc(c.meNotifTag || "Notifications")}</div>
          <div class="me-runtime-card">
            <div class="me-control-block">
              <div class="me-seg-control is-cols-3 me-notif-mode-seg" role="group" aria-label="${esc(c.meNotifTag || "Notifications")}">
                ${notifOptions
                  .map(
                    (opt) => `
                      <button
                        type="button"
                        class="lang-seg-btn${notifMode === opt.id ? " is-active" : ""}"
                        data-action="me-set-notif-mode"
                        data-notif-mode="${esc(opt.id)}"
                      >${esc(opt.shortLabel)}</button>
                    `
                  )
                  .join("")}
              </div>
              <span class="me-control-hint">${esc(activeNotifOpt.desc)}</span>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  if (sub === "about") {
    const caps = nodeCaps || {};
    const nodeItems = isAndroid
      ? [
          { label: c.connectCapKeystore || "Keystore Vault", ready: Boolean(caps.keystore) },
          { label: c.connectCapLan || "LAN Discovery", ready: Boolean(caps.lanDiscovery) },
          { label: c.connectCapNotify || "Notifications", ready: Boolean(caps.notifications) },
          { label: c.connectCapA11y || "Accessibility", ready: Boolean(caps.accessibility) },
        ]
      : [];
    const activeLocale = String(resolvedLang || (langPref && langPref !== "auto" ? langPref : "zh") || "zh").trim();
    const pickAboutI18n = (map, fb) => {
      if (map && typeof map === "object") {
        const val =
          map[activeLocale] ??
          (activeLocale === "zh-Hant" ? map.zh : undefined) ??
          map[activeLocale.split("-")[0]] ??
          map.en ??
          map.zh;
        if (Array.isArray(val) && val.length > 0) return val;
        if (typeof val === "string" && val.trim()) return val.trim();
      }
      return fb;
    };
    const infoObj = upd?.updateInfo || upd || {};
    const webSummary = !isAndroid ? String(pickAboutI18n(infoObj.summaryI18n, infoObj.summary) || "").trim() : "";
    const webRawNotes = !isAndroid
      ? pickAboutI18n(
          infoObj.notesI18n,
          Array.isArray(infoObj.highlights) && infoObj.highlights.length > 0 ? infoObj.highlights : infoObj.notes
        )
      : [];
    const webNotes = Array.isArray(webRawNotes)
      ? webRawNotes.map((x) => String(x || "").trim()).filter(Boolean)
      : [];
    const webTechnicalDetails = !isAndroid ? pickTechnicalDetails(infoObj) : [];
    const webReleaseVer = hasDesktopUpdate && rowLatestVer
      ? `v${rowLatestVer}`
      : resolvedVer
        ? `v${String(resolvedVer).replace(/^v/i, "")}`
        : "";
    const webNotesBodyHtml =
      !isAndroid && (webNotes.length > 0 || webTechnicalDetails.length > 0)
        ? renderReleaseNotesHtml(webNotes, {
            technicalDetails: webTechnicalDetails,
            technicalSummary: getTechnicalDetailsLabel(activeLocale),
            locale: activeLocale,
            classPrefix: "rn",
          })
        : "";
    const webReleaseBoxHtml =
      !isAndroid && (webSummary || webNotesBodyHtml)
        ? `<div class="me-release-box" data-web-release-notes="1">
            <div class="me-release-head">
              <span class="me-release-kicker">${esc(c.meWhatsNewTag || "What's New")}</span>
              ${webReleaseVer ? `<span class="me-release-ver">${esc(webReleaseVer)}</span>` : ""}
            </div>
            ${webSummary ? `<p class="me-release-summary">${esc(webSummary)}</p>` : ""}
            ${webNotesBodyHtml ? `<div class="me-release-scroll" data-release-notes-scroll="true">${webNotesBodyHtml}</div>` : ""}
            <a class="me-release-link" href="${esc(updateHref)}" target="_blank" rel="noopener noreferrer">${esc(c.meFullChangelogBtn || "Full Changelog")}</a>
          </div>`
        : "";
    const feedbackCommunityHref = resolveCommunityLink(communityUrl);
    const feedbackDiagText = buildSanitizedDiagnostics({
      version: isAndroid ? appVersionName : resolvedVer,
      platform: isAndroid ? "android" : "web",
      channel: diagnosticChannel,
      transport: diagnosticTransport,
      latencyMs: diagnosticLatencyMs,
      lang: activeLocale,
      errors: Array.isArray(recentErrors) ? recentErrors : [],
    });
    const feedbackIssueHref = buildReportIssueUrl(feedbackDiagText);
    const feedbackCardHtml = `
      <div class="tg-settings-list" data-about-feedback-card="1">
        <button type="button" class="tg-settings-row" data-action="me-copy-diagnostics">
          <span class="tg-settings-row-icon">${icons.copy || ""}</span>
          <span class="tg-settings-row-text">
            <span class="tg-settings-row-label">${esc(c.meCopyDiagnosticsTitle || "Copy Diagnostics")}</span>
            <span class="tg-settings-row-sub">${esc(c.meCopyDiagnosticsSub || "Sanitized for AI troubleshooting")}</span>
          </span>
          <span class="tg-settings-row-chev">${chev}</span>
        </button>
        <a class="tg-settings-row" data-action="me-report-issue" href="${esc(feedbackIssueHref)}" target="_blank" rel="noopener noreferrer">
          <span class="tg-settings-row-icon">${icons.externalLink || icons.share || ""}</span>
          <span class="tg-settings-row-label">${esc(c.meReportIssueTitle || "Report Issue")}</span>
          <span class="tg-settings-row-chev">${chev}</span>
        </a>
        ${
          feedbackCommunityHref
            ? `<a class="tg-settings-row" data-action="me-community" href="${esc(feedbackCommunityHref)}" target="_blank" rel="noopener noreferrer">
                <span class="tg-settings-row-icon">${icons.users || icons.messageSquare || ""}</span>
                <span class="tg-settings-row-label">${esc(c.meCommunityTitle || "Community")}</span>
                <span class="tg-settings-row-chev">${chev}</span>
              </a>`
            : ""
        }
      </div>
    `;
    return `
      <div class="mobile-tab-panel tg-settings-panel" data-tab-panel="me" data-me-subview="about">
        ${renderSettingsSubHeader(c.meAboutFeedbackTitle || c.meAboutTag || "About & Feedback")}
        ${feedbackCardHtml}
        <div class="tg-settings-list">
          ${
            isAndroid
              ? `<div id="me-app-update-slot" class="me-app-update-slot">${appUpdateSlotHtml || ""}</div>
                 ${
                   hasDesktopUpdate && desktopLatestVer
                     ? `<button type="button" class="tg-settings-row is-highlight" data-action="start-host-update" data-host-update-settings-row="true">
                          <span class="tg-settings-row-icon">${icons.download || ""}</span>
                          <span class="tg-settings-row-label">${esc(wbCopy.hostUpdateNowBtn || "Update Now")}</span>
                          <span class="tg-settings-row-val is-gold">${esc(cleanCurrentVer ? `v${cleanCurrentVer} → v${desktopLatestVer}` : `v${desktopLatestVer}`)}</span>
                          <span class="tg-settings-row-chev">${chev}</span>
                        </button>`
                     : ""
                 }`
              : `<button type="button" class="tg-settings-row${hasDesktopUpdate ? " is-highlight" : ""}" data-action="${hasDesktopUpdate ? "start-host-update" : "check-host-update"}" data-host-update-settings-row="true"${hostUpdateChecking ? " disabled" : ""}>
                  <span class="tg-settings-row-icon">${icons.download || ""}</span>
                  <span class="tg-settings-row-label">${esc(c.meVersionRow || c.meUpdateTag || "Updates")}</span>
                  <span class="tg-settings-row-val${hasDesktopUpdate ? " is-gold" : ""}">${esc(updateValueText)}</span>
                  <span class="tg-settings-row-chev">${chev}</span>
                </button>
                ${webReleaseBoxHtml}`
          }
        </div>
        ${
          nodeItems.length > 0
            ? `<div class="me-group-block">
                <div class="me-net-section-title">${esc(c.meDiagnosticsTag || c.connectNodeTag || "Device Status")}</div>
                <div class="connect-node-card">
                  <div class="connect-node-list">
                    ${nodeItems
                      .map(
                        (cap) => `
                          <div class="connect-node-cap">
                            <span class="connect-node-cap-label">${esc(cap.label)}</span>
                            <span class="connect-node-cap-state${cap.ready ? " is-ready" : ""}">
                              <span class="status-dot ${cap.ready ? "tone-ok" : "tone-muted"}" aria-hidden="true"></span>
                              <span>${esc(cap.ready ? c.connectCapReady || "Ready" : c.connectCapPlanned || "Planned")}</span>
                            </span>
                          </div>
                        `
                      )
                      .join("")}
                  </div>
                </div>
              </div>`
            : ""
        }
      </div>
    `;
  }

  if (sub === "language") {
    return `
      <div class="mobile-tab-panel tg-settings-panel" data-tab-panel="me" data-me-subview="language">
        ${renderSettingsSubHeader(c.meLanguageTag || "Language")}
        <div class="tg-settings-list">
          ${langs
            .map(
              (l) => `
                <button
                  type="button"
                  class="tg-settings-row${langPref === l.id ? " is-selected" : ""}"
                  data-action="me-set-lang"
                  data-lang="${esc(l.id)}"
                >
                  <span class="tg-settings-row-label">${esc(l.label)}</span>
                  <span class="tg-settings-row-val">${langPref === l.id ? icons.check || "✓" : ""}</span>
                </button>
              `
            )
            .join("")}
        </div>
      </div>
    `;
  }

  if (sub === "automation") {
    return `
      <div class="mobile-tab-panel tg-settings-panel" data-tab-panel="me" data-me-subview="automation">
        ${renderSettingsSubHeader(c.meAutomationRow || c.tabAutomation || "Automation")}
        ${automationHtml || ""}
      </div>
    `;
  }

  if (sub === "temp-files") {
    const tf = tempFilesState || {};
    const list = Array.isArray(tf.list) ? tf.list : [];
    const draftPath = String(tf.draftPath || "");
    const draftTtl = String(tf.draftTtl || "1h");
    const draftOneTime = Boolean(tf.draftOneTime);
    const creating = Boolean(tf.creating);
    const loading = Boolean(tf.loading);
    const enabled = tf.enabled !== false;
    const qrShareId = String(tf.qrShareId || "");
    const qrSvgById = tf.qrSvgById || {};

    const fmtSize = (n) => {
      if (typeof formatBytes === "function") return formatBytes(n);
      const v = Math.max(0, Number(n) || 0);
      if (v < 1024) return `${v} B`;
      if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
      if (v < 1024 * 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(1)} MB`;
      return `${(v / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    };
    const fmtTtl = (item) => {
      const expMs = Number(item?.expiresAtMs || Date.parse(String(item?.expiresAt || "")));
      if (!Number.isFinite(expMs)) return "--";
      const diffSec = Math.max(0, Math.floor((expMs - Date.now()) / 1000));
      if (diffSec <= 0) return c.tempFilesExpiredTag || "Expired";
      const days = Math.floor(diffSec / 86400);
      const hours = Math.floor((diffSec % 86400) / 3600);
      const mins = Math.floor((diffSec % 3600) / 60);
      const raw = days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${mins}m` : mins > 0 ? `${mins}m` : `${diffSec}s`;
      return (c.tempFilesRemainingTpl || "{ttl} left").replace("{ttl}", raw);
    };
    const shortMime = (mime) => {
      const s = String(mime || "application/octet-stream").split(";")[0].trim();
      const idx = s.indexOf("/");
      if (idx < 0) return s.toUpperCase();
      const subType = s.slice(idx + 1).replace(/^vnd\./i, "").replace(/^x-/i, "");
      return (subType.length > 14 ? s.slice(0, idx) : subType).toUpperCase();
    };
    const transportBadge = (t) => {
      if (t === "lan") return { cls: "is-lan", label: c.tempFilesTransportLan || "LAN" };
      if (t === "p2p") return { cls: "is-p2p", label: c.tempFilesTransportP2p || "P2P" };
      if (t === "tunnel") return { cls: "is-tunnel", label: c.tempFilesTransportTunnel || "Tunnel" };
      return { cls: "is-ready", label: c.tempFilesTransportReady || "Ready" };
    };

    const cardsHtml =
      loading && list.length === 0
        ? `<div class="temp-file-empty">${esc(c.tempFilesLoading || "Loading...")}</div>`
        : list.length === 0
          ? `<div class="temp-file-empty">${esc(c.tempFilesEmpty || "No temporary file links")}</div>`
          : `<div class="temp-file-list">
              ${list
                .map((item) => {
                  const sid = String(item.shareId || "");
                  const shareUrl = String(item.url || item.path || "");
                  const badge = transportBadge(item.lastTransport);
                  const dlStr =
                    item.maxDownloads !== null && item.maxDownloads !== undefined
                      ? (c.tempFilesDownloadsCapTpl || "{count}/{max} dl")
                          .replace("{count}", String(item.downloadCount || 0))
                          .replace("{max}", String(item.maxDownloads))
                      : (c.tempFilesDownloadsTpl || "{count} dl").replace("{count}", String(item.downloadCount || 0));
                  const qrOpen = qrShareId && qrShareId === sid;
                  const qrSvg = qrOpen ? String(qrSvgById[sid] || "") : "";
                  return `
                    <article class="temp-file-card" data-temp-file-id="${esc(sid)}">
                      <div class="temp-file-card-top">
                        <span class="temp-file-card-icon">${icons.fileText || icons.fileRead || ""}</span>
                        <div class="temp-file-card-title-wrap">
                          <div class="temp-file-card-name" title="${esc(item.name || "")}">${esc(item.name || "file")}</div>
                          <div class="temp-file-card-meta">
                            <span>${esc(fmtSize(item.size))}</span>
                            <span class="temp-file-meta-sep" aria-hidden="true">·</span>
                            <span>${esc(shortMime(item.mime))}</span>
                            <span class="temp-file-meta-sep" aria-hidden="true">·</span>
                            <span>${esc(fmtTtl(item))}</span>
                            <span class="temp-file-meta-sep" aria-hidden="true">·</span>
                            <span>${esc(item.exhausted ? c.tempFilesExhaustedTag || "Limit reached" : dlStr)}</span>
                          </div>
                        </div>
                        <span class="temp-file-transport-badge ${badge.cls}">${esc(badge.label)}</span>
                      </div>
                      <div class="temp-file-card-actions">
                        <button type="button" class="btn temp-file-act-btn" data-action="temp-file-copy" data-share-id="${esc(sid)}" data-url="${esc(shareUrl)}">
                          ${icons.copy || icons.link || ""}
                          <span>${esc(c.tempFilesCopyBtn || "Copy Link")}</span>
                        </button>
                        <button type="button" class="btn temp-file-act-btn${qrOpen ? " is-active" : ""}" data-action="temp-file-qr" data-share-id="${esc(sid)}">
                          ${icons.qrCode || ""}
                          <span>${esc(c.tempFilesQrBtn || "QR Code")}</span>
                        </button>
                        <button type="button" class="btn temp-file-act-btn" data-action="temp-file-extend" data-share-id="${esc(sid)}">
                          ${icons.refresh || ""}
                          <span>${esc(c.tempFilesExtendBtn || "+1h TTL")}</span>
                        </button>
                        <button type="button" class="btn temp-file-act-btn is-danger" data-action="temp-file-revoke" data-share-id="${esc(sid)}">
                          ${icons.trash || ""}
                          <span>${esc(c.tempFilesRevokeBtn || "Revoke")}</span>
                        </button>
                      </div>
                      ${
                        qrOpen
                          ? `<div class="temp-file-qr-box">
                              <div class="temp-file-qr-frame">${qrSvg || `<span class="temp-file-empty">${esc(c.tempFilesLoading || "Loading...")}</span>`}</div>
                            </div>`
                          : ""
                      }
                    </article>
                  `;
                })
                .join("")}
            </div>`;

    return `
      <div class="mobile-tab-panel tg-settings-panel" data-tab-panel="me" data-me-subview="temp-files">
        ${renderSettingsSubHeader(c.meTempFilesRow || "Temporary Files")}
        <div class="me-group-block">
          <div class="temp-file-create-card">
            <div class="temp-file-hint">${esc(c.tempFilesHint || "Single-file link: LAN direct → WebRTC P2P chunks → Tunnel Range fallback. Revoking removes the link only.")}</div>
            ${
              !enabled
                ? `<div class="temp-file-disabled-banner">${esc(c.tempFilesDisabledMsg || "Public sharing is disabled in settings")}</div>`
                : `<div class="temp-file-create-row">
                    <input
                      type="text"
                      id="temp-file-path-input"
                      class="temp-file-path-input"
                      value="${esc(draftPath)}"
                      placeholder="${esc(c.tempFilesPathPlaceholder || "File path inside authorized roots...")}"
                      spellcheck="false"
                      autocomplete="off"
                    />
                  </div>
                  <div class="temp-file-create-controls">
                    <div class="me-seg-control is-cols-4 temp-file-ttl-seg" role="group">
                      ${["15m", "1h", "6h", "24h"]
                        .map(
                          (k) =>
                            `<button type="button" class="lang-seg-btn${draftTtl === k ? " is-active" : ""}" data-action="temp-file-set-ttl" data-ttl-key="${k}">${k}</button>`
                        )
                        .join("")}
                    </div>
                    <div class="temp-file-create-foot">
                      <label class="toggle-filter temp-file-onetime-toggle">
                        <input type="checkbox" id="temp-file-onetime-chk" ${draftOneTime ? "checked" : ""} />
                        <span>${esc(c.tempFilesOneTimeLabel || "One-time")}</span>
                      </label>
                      <button type="button" class="btn btn-gold temp-file-create-btn" data-action="temp-file-create" ${creating || loading ? "disabled" : ""}>
                        ${icons.share || icons.link || ""}
                        <span>${esc(creating ? c.tempFilesCreatingBtn || "Creating..." : c.tempFilesCreateBtn || "Share Link")}</span>
                      </button>
                    </div>
                  </div>`
            }
          </div>
        </div>
        <div class="me-group-block">
          ${cardsHtml}
        </div>
      </div>
    `;
  }

  if (sub === "network") {
    const pref = routePref === "p2p_prefer" || routePref === "relay_only" ? routePref : "auto";
    const diag = netDiag || {};
    const routeOptions = [
      {
        id: "auto",
        shortLabel: c.meRouteAutoShort || "Auto",
        desc: c.meRouteAutoDesc || "Default mode; auto-upgrades to WebRTC P2P",
      },
      {
        id: "p2p_prefer",
        shortLabel: c.meRouteP2pShort || "Direct",
        desc: c.meRouteP2pPreferDesc || "Faster P2P retry backoff with Cloud fallback toast",
      },
      {
        id: "relay_only",
        shortLabel: c.meRouteRelayShort || "Relay",
        desc: c.meRouteRelayOnlyDesc || "Disable WebRTC P2P for deterministic relay mode",
      },
    ];
    const activeRouteOpt = routeOptions.find((o) => o.id === pref) || routeOptions[0];
    return `
      <div class="mobile-tab-panel tg-settings-panel" data-tab-panel="me" data-me-subview="network">
        ${renderSettingsSubHeader(c.meNetworkRow || "Network & Route")}
        <div class="me-group-block">
          <div class="me-net-section-title">${esc(c.meNetworkDiagTag || "Live Route Diagnostics")}</div>
          <div class="me-net-diag-card" data-net-card="me-network">
            <div class="me-net-diag-rows">
              <div class="me-net-diag-row">
                <span>${esc(wbCopy.rttModeLabel || "Link Path")}</span>
                <strong class="me-net-diag-route">
                  <span class="status-dot tone-${esc(diag.tone || "muted")}" data-net-diag="tone"></span>
                  <span data-net-diag="route">${esc(diag.routeLabel || wbCopy.netRouteRelay || "Cloud Relay")}</span>
                </strong>
              </div>
              <div class="me-net-diag-row">
                <span>${esc(wbCopy.rttLastLabel || "Ping RTT")}</span>
                <strong data-net-diag="last">${esc(diag.lastText || wbCopy.rttPending || "--ms")}</strong>
              </div>
              <div class="me-net-diag-row">
                <span>${esc(wbCopy.rttAvgLabel || "Avg RTT")}</span>
                <strong data-net-diag="avg">${esc(diag.avgText || wbCopy.rttPending || "--ms")}</strong>
              </div>
              <div class="me-net-diag-row">
                <span>${esc(wbCopy.rttLastDowngradeLabel || "Last Fallback")}</span>
                <strong data-net-diag="downgrade">${esc(diag.downgradeText || wbCopy.rttDowngradeNone || "None")}</strong>
              </div>
            </div>
            <div class="me-net-diag-actions">
              <button type="button" class="btn me-net-probe-btn" data-action="probe-link-rtt" ${diag.probing ? "disabled" : ""}>
                ${icons.activity || ""}
                <span>${esc(diag.probing ? wbCopy.rttProbing || "Probing…" : wbCopy.netProbeNowBtn || wbCopy.rttTestBtn || "Probe Now")}</span>
              </button>
              <button type="button" class="btn" data-action="force-reconnect-p2p" ${pref === "relay_only" ? "disabled" : ""}>
                ${icons.refresh || ""}
                <span>${esc(wbCopy.netReconnectP2pBtn || "Reconnect P2P")}</span>
              </button>
            </div>
          </div>
        </div>
        <div class="me-group-block">
          <div class="me-net-section-title">${esc(c.meNetworkPrefTag || "Route Priority")}</div>
          <div class="me-runtime-card">
            <div class="me-control-block">
              <div class="me-seg-control is-cols-3 me-route-pref-seg" role="group" aria-label="${esc(c.meNetworkPrefTag || "Route Priority")}">
                ${routeOptions
                  .map(
                    (opt) => `
                      <button
                        type="button"
                        class="lang-seg-btn${pref === opt.id ? " is-active" : ""}"
                        data-action="me-set-route-pref"
                        data-route-pref="${esc(opt.id)}"
                      >${esc(opt.shortLabel)}</button>
                    `
                  )
                  .join("")}
              </div>
              <span class="me-control-hint">${esc(activeRouteOpt.desc)}</span>
            </div>
          </div>
        </div>
        ${pairedDevicesSectionHtml}
      </div>
    `;
  }

  const externalAppGroupHtml =
    isAndroidExternalBrowser && openInAppUrl
      ? `<div class="tg-settings-list">
          <a class="tg-settings-row" href="${esc(openInAppUrl)}" data-action="open-in-app">
            <span class="tg-settings-row-icon">${icons.smartphone || ""}</span>
            <span class="tg-settings-row-label">${esc(wbCopy.openInAppContinue || wbCopy.openInApp || "Continue in App")}</span>
            <span class="tg-settings-row-chev">${chev}</span>
          </a>
          <button type="button" class="tg-settings-row" data-action="toggle-prefer-native-app">
            <span class="tg-settings-row-icon">${icons.target || ""}</span>
            <span class="tg-settings-row-label">${esc(wbCopy.openInAppAutoLabel || "Auto-open App")}</span>
            <span class="tg-settings-row-val">${esc(preferNativeApp ? wbCopy.openInAppAutoOn || "On" : wbCopy.openInAppAutoOff || "Off")}</span>
          </button>
        </div>`
      : "";

  return `
    <div class="mobile-tab-panel tg-settings-panel" data-tab-panel="me">
      ${externalAppGroupHtml}

      <div class="tg-settings-list">
        <button type="button" class="tg-settings-row" data-action="me-open-subview" data-me-subview="policy">
          <span class="tg-settings-row-icon">${icons.sliders || icons.shield || ""}</span>
          <span class="tg-settings-row-label">${esc(c.mePolicyTag || "Collab & Runtime")}</span>
          ${pendingNum > 0 ? `<span class="tg-settings-row-badge">${pendingNum > 99 ? "99+" : pendingNum}</span>` : `<span class="tg-settings-row-val">${esc(policyStatusShort)}</span>`}
          <span class="tg-settings-row-chev">${chev}</span>
        </button>

        <button type="button" class="tg-settings-row" data-action="me-open-subview" data-me-subview="temp-files">
          <span class="tg-settings-row-icon">${icons.fileText || icons.share || ""}</span>
          <span class="tg-settings-row-label">${esc(c.meTempFilesRow || "Temporary Files")}</span>
          ${Array.isArray(tempFilesState?.list) && tempFilesState.list.length > 0 ? `<span class="tg-settings-row-badge">${tempFilesState.list.length > 99 ? "99+" : tempFilesState.list.length}</span>` : ""}
          <span class="tg-settings-row-chev">${chev}</span>
        </button>

        ${
          !isDesktopEmbed
            ? `<button type="button" class="tg-settings-row" data-action="open-perms">
          <span class="tg-settings-row-icon">${icons.shield || ""}</span>
          <span class="tg-settings-row-label">${esc(c.mePermsRow || permsLabel || "Permissions")}</span>
          <span class="tg-settings-row-chev">${chev}</span>
        </button>`
            : `<button type="button" class="tg-settings-row" data-action="me-open-subview" data-me-subview="devices">
          <span class="tg-settings-row-icon">${icons.monitor || icons.laptop || ""}</span>
          <span class="tg-settings-row-label">${esc(wbCopy?.peers?.pairedDevicesSettingsRow || wbCopy?.peers?.pairedTitle || "Paired Devices")}</span>
          <span class="tg-settings-row-val">${esc(String(Math.max(1, Number(devicesCount || pairedDevices.length || 1))))}</span>
          <span class="tg-settings-row-chev">${chev}</span>
        </button>`
        }
      </div>

      ${
        !isDesktopEmbed
          ? `<div class="tg-settings-list">
              <button type="button" class="tg-settings-row" data-action="me-open-subview" data-me-subview="general">
                <span class="tg-settings-row-icon">${icons.globe || icons.sun || ""}</span>
                <span class="tg-settings-row-label">${esc(c.meGeneralTag || "General")}</span>
                <span class="tg-settings-row-chev">${chev}</span>
              </button>

              <button type="button" class="tg-settings-row${hasRowUpdate ? " is-highlight" : ""}" data-action="me-open-subview" data-me-subview="about">
                <span class="tg-settings-row-icon">${icons.download || icons.terminal || ""}</span>
                <span class="tg-settings-row-label">${esc(c.meAboutTag || "About LocalMCP")}</span>
                ${updateValueText ? `<span class="tg-settings-row-val${hasRowUpdate ? " is-gold" : ""}">${esc(updateValueText)}</span>` : ""}
                <span class="tg-settings-row-chev">${chev}</span>
              </button>
            </div>`
          : ""
      }

      ${
        !isDesktopEmbed && connectionMode !== "local"
          ? `<div class="tg-settings-list">
              <button type="button" class="tg-settings-row is-danger" data-action="logout">
                <span class="tg-settings-row-icon">${icons.logout || ""}</span>
                <span class="tg-settings-row-label">${esc(logoutLabel || "Log out")}</span>
              </button>
            </div>`
          : ""
      }
    </div>
  `;
}

const DEVICE_ICON_SVG_ATTR =
  'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

const DEVICE_ICON_FALLBACK_SVGS = Object.freeze({
  monitor: `<svg width="15" height="15" ${DEVICE_ICON_SVG_ATTR}><rect width="20" height="14" x="2" y="3" rx="2"></rect><line x1="8" x2="16" y1="21" y2="21"></line><line x1="12" x2="12" y1="17" y2="21"></line></svg>`,
  laptop: `<svg width="15" height="15" ${DEVICE_ICON_SVG_ATTR}><path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"></path></svg>`,
  smartphone: `<svg width="15" height="15" ${DEVICE_ICON_SVG_ATTR}><rect width="14" height="20" x="5" y="2" rx="2" ry="2"></rect><path d="M12 18h.01"></path></svg>`,
  server: `<svg width="15" height="15" ${DEVICE_ICON_SVG_ATTR}><rect width="20" height="8" x="2" y="2" rx="2" ry="2"></rect><rect width="20" height="8" x="2" y="14" rx="2" ry="2"></rect><line x1="6" x2="6.01" y1="6" y2="6"></line><line x1="6" x2="6.01" y1="18" y2="18"></line></svg>`,
  user: `<svg width="15" height="15" ${DEVICE_ICON_SVG_ATTR}><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>`,
});

const VALID_DEVICE_ICON_KINDS = new Set(Object.keys(DEVICE_ICON_FALLBACK_SVGS));

const MOBILE_NAME_RE =
  /android|iphone|ipad|smartphone|(?:^|[\s._\-/()[\]])(?:pixel|galaxy|oneplus|xiaomi|redmi|huawei|oppo|vivo|honor|mobile|phone)(?=$|[\s._\-/()[\]0-9])|手机|安卓/i;
const DESKTOP_MAC_NAME_RE =
  /(?:^|[\s._\-/()[\]])(?:imac|mac[\s._-]?mini|mac[\s._-]?studio|mac[\s._-]?pro)(?=$|[\s._\-/()[\]0-9])/i;
const LAPTOP_NAME_RE =
  /macbook|thinkpad|ideapad|matebook|zenbook|vivobook|chromebook|ultrabook|elitebook|probook|omnibook|zbook|(?:^|[\s._\-/()[\]])(?:mbp|mba|xps|latitude|inspiron|spectre|envy|surface|legion|rog|gram|yoga|laptop|notebook|mac|macos)(?=$|[\s._\-/()[\]0-9])|笔记本/i;
const SERVER_NAME_RE =
  /(?:^|[\s._\-/()[\]])(?:server|vps|nas|cloud|ecs|rack|docker|k8s|cluster|ubuntu|debian|centos|alpine|fedora|homelab)(?=$|[\s._\-/()[\]0-9])|服务器|云主机/i;
const DESKTOP_PC_NAME_RE =
  /(?:^|[\s._\-/()[\]])(?:desktop|workstation|tower|windows|win10|win11|win32|win|pc)(?=$|[\s._\-/()[\]0-9])|台式|工作站/i;

export function resolveDeviceIconKind(device, { fallback = "monitor" } = {}) {
  const safeFallback = VALID_DEVICE_ICON_KINDS.has(fallback) ? fallback : "monitor";
  if (!device) return safeFallback;
  const dev = typeof device === "string" ? { deviceId: device, alias: device } : device;
  if (typeof dev !== "object") return safeFallback;

  if (dev.isAccount || dev.isHuman || dev.isUser) return "user";

  const explicitKind = String(dev.iconKind || dev.deviceType || dev.kind || dev.type || dev.role || "")
    .trim()
    .toLowerCase();
  if (explicitKind) {
    if (/^(?:user|account|human|contact|member|person)$/.test(explicitKind)) return "user";
    if (/^(?:phone|mobile|smartphone|android|ios|iphone|ipad|tablet)$/.test(explicitKind)) return "smartphone";
    if (/^(?:laptop|notebook|macbook|portable)$/.test(explicitKind)) return "laptop";
    if (/^(?:desktop|monitor|pc|workstation|imac|windows|win|win32)$/.test(explicitKind)) return "monitor";
    if (/^(?:server|cloud|vps|nas|docker|container|rack|linux|node)$/.test(explicitKind)) return "server";
  }

  const deviceId = String(dev.deviceId || dev.hubId || dev.id || "").trim();
  if (/^(?:android|and|ios|mobile|phone)[_-]/i.test(deviceId)) return "smartphone";
  if (/^(?:user|usr|acct|account|human)[_-]/i.test(deviceId)) return "user";

  const labelHaystack = [dev.hostname, dev.alias, dev.name, dev.serverName, dev.displayName, dev.model]
    .map((v) => String(v || "").trim())
    .filter(Boolean)
    .join(" ");

  if (labelHaystack) {
    if (MOBILE_NAME_RE.test(labelHaystack)) return "smartphone";
    if (DESKTOP_MAC_NAME_RE.test(labelHaystack)) return "monitor";
    if (LAPTOP_NAME_RE.test(labelHaystack)) return "laptop";
    if (SERVER_NAME_RE.test(labelHaystack)) return "server";
    if (DESKTOP_PC_NAME_RE.test(labelHaystack)) return "monitor";
  }

  if (/^(?:mac|darwin|osx)[_-]/i.test(deviceId)) return "laptop";
  if (/^(?:win|windows|pc)[_-]/i.test(deviceId)) return "monitor";
  if (/^(?:lnx|linux|srv|server|vps|cloud)[_-]/i.test(deviceId)) return "server";

  const osHaystack = [dev.platform, dev.os, dev.osLabel]
    .map((v) => String(v || "").trim())
    .filter(Boolean)
    .join(" ");

  if (osHaystack) {
    if (/(?:^|[\s._\-/()])(?:android|ios|iphoneos|ipados)(?=$|[\s._\-/()0-9])/i.test(osHaystack)) return "smartphone";
    if (/(?:^|[\s._\-/()])(?:darwin|macos|mac\s*os|osx)(?=$|[\s._\-/()0-9])/i.test(osHaystack)) return "laptop";
    if (/(?:^|[\s._\-/()])(?:win32|win64|windows|win)(?=$|[\s._\-/()0-9])/i.test(osHaystack)) return "monitor";
    if (
      /(?:^|[\s._\-/()])(?:linux|freebsd|openbsd|netbsd|ubuntu|debian|centos|alpine|arch|fedora|unix)(?=$|[\s._\-/()0-9])/i.test(
        osHaystack
      )
    ) {
      return "server";
    }
  }

  const hasHostSignal = Boolean(
    deviceId || dev.origin || dev.publicUrl || dev.host || dev.port || dev.hostname || dev.serverName || dev.isSelf
  );
  if (!hasHostSignal && (dev.email || dev.username || dev.accountId || dev.name || dev.alias || dev.displayName)) {
    return "user";
  }

  return safeFallback;
}

export function renderDeviceTypeIconSvg(device, { icons = {}, fallback = "monitor" } = {}) {
  const kind = resolveDeviceIconKind(device, { fallback });
  const map = icons && typeof icons === "object" ? icons : {};
  return map[kind] || DEVICE_ICON_FALLBACK_SVGS[kind] || DEVICE_ICON_FALLBACK_SVGS.monitor;
}

export function renderDeviceAvatarMarkup(
  device,
  { icons = {}, active = false, extraClass = "", fallback = "monitor" } = {}
) {
  const kind = resolveDeviceIconKind(device, { fallback });
  const svg = renderDeviceTypeIconSvg(device, { icons, fallback });
  const extra = String(extraClass || "").trim();
  return `<span class="mobile-contact-avatar is-device-avatar${active ? " is-active" : ""}${extra ? ` ${esc(extra)}` : ""}" data-device-icon-kind="${esc(kind)}" aria-hidden="true">${svg}</span>`;
}
