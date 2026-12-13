import { escHtml as esc, renderMarkdown } from "/assets/markdown.js";
import { renderAskUserQuestionCardMarkup } from "/assets/mobile-tabs-module.js";

function formatDurationCompact(ms) {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1000) return `${Math.round(n)}ms`;
  return `${(n / 1000).toFixed(1)}s`;
}

export function renderRoomHeaderMarkup({
  detail,
  rightPanelOpen = false,
  pcSidebarCollapsed = false,
  masterMenuOpen = false,
  killing = false,
  copy = {},
  navCopy = {},
  wbCopy = {},
  icons = {},
} = {}) {
  const room = detail?.room || {};
  const members = Array.isArray(detail?.members) ? detail.members : [];
  const master =
    members.find((m) => m.id === room.masterMemberId) ||
    members.find((m) => m.role === "master") ||
    members[0] ||
    null;
  const masterAlias = master?.alias || copy.masterUnset || "Unset";

  const masterPopoverHtml = masterMenuOpen
    ? `
      <div class="combo-popover room-master-popover" data-combo-popover="room-master">
        <div class="composer-popover-head">
          <span class="composer-section-label">${esc(copy.masterMenuTitle || "Switch Room Master")}</span>
          <button type="button" class="btn btn-icon btn-compact" data-action="room-toggle-master-menu" aria-label="${esc(wbCopy.closePopover || "Close")}">${icons.close || "×"}</button>
        </div>
        <div class="room-master-orch-row">
          <span class="room-master-orch-label">${esc(copy.orchestratorOnlyLabel || "Orchestrator Only")}</span>
          <button
            type="button"
            class="room-switch-btn${room.orchestratorOnly ? " is-on" : ""}"
            data-action="room-toggle-orchestrator-only"
            data-room-id="${esc(room.id)}"
            aria-pressed="${room.orchestratorOnly ? "true" : "false"}"
          ><span class="room-switch-knob"></span></button>
        </div>
        <div class="combo-list room-master-list">
          ${
            members.length === 0
              ? `<div class="combo-empty">${esc(copy.emptyMembers || "No nodes bound")}</div>`
              : members
                  .map(
                    (m) => `
                      <button
                        type="button"
                        class="combo-item${m.id === master?.id ? " is-selected" : ""}"
                        data-action="room-set-master"
                        data-room-id="${esc(room.id)}"
                        data-member-id="${esc(m.id)}"
                      >
                        <span class="combo-item-main">@${esc(m.alias)}</span>
                        <span class="combo-item-meta">${esc(m.engine || "auto")} · ${esc(m.deviceLabel || "")}</span>
                      </button>
                    `
                  )
                  .join("")
          }
        </div>
      </div>
    `
    : "";

  return `
    <div class="detail-header-left">
      <button type="button" class="btn btn-icon mobile-back-btn" data-action="back-list" aria-label="${esc(navCopy.backToList || "Back")}">
        ${icons.back || ""}
      </button>
      <button type="button" class="btn tablet-drawer-btn" data-action="toggle-tablet-drawer">
        ${icons.sidebar || ""}
        <span>${esc(navCopy.toggleSidebar || "Sessions")}</span>
      </button>
      ${
        pcSidebarCollapsed
          ? `<button type="button" class="btn btn-icon pc-collapse-btn" data-action="toggle-pc-sidebar" title="${esc(navCopy.expandSidebar || "Expand")}">${icons.sidebar || ""}</button>`
          : ""
      }
      <div class="detail-heading-wrap room-heading-wrap">
        <div class="detail-title-row">
          <h2 class="detail-title">${esc(room.title || room.id)}</h2>
          <span class="room-fui-badge">${esc(room.telemetryBadge || `[${room.deviceCount || 0} DEV · ${members.length} BOT]`)}</span>
        </div>
        <div class="detail-sub room-header-sub">
          <div class="room-master-wrap">
            <button
              type="button"
              class="room-master-capsule${masterMenuOpen ? " is-open" : ""}"
              data-action="room-toggle-master-menu"
              aria-expanded="${masterMenuOpen ? "true" : "false"}"
            >
              <span>[ ${esc(copy.masterPrefix || "MASTER")} // @${esc(masterAlias)} ▾ ]</span>
            </button>
            ${masterPopoverHtml}
          </div>
          ${
            room.activeChain
              ? `<span class="room-chain-pill">${esc(`STEP ${room.activeChain.stepCount}/${room.activeChain.softLimit}`)}</span>`
              : ""
          }
        </div>
      </div>
    </div>
    <div class="detail-header-actions room-header-actions">
      <button
        type="button"
        class="btn btn-icon room-kill-btn"
        data-action="room-kill"
        data-room-id="${esc(room.id)}"
        title="${esc(copy.killSwitchLabel || "Room Kill-Switch")}"
        aria-label="${esc(copy.killSwitchLabel || "Room Kill-Switch")}"
        ${killing ? "disabled" : ""}
      >${icons.stop || "■"}</button>
      <button
        type="button"
        class="btn btn-icon-mobile edge-action-btn${rightPanelOpen ? " btn-gold" : ""}"
        data-action="toggle-right-panel"
        title="${esc(rightPanelOpen ? wbCopy.toolsClose || "Close" : copy.tabNodes || "Nodes")}"
        aria-label="${esc(rightPanelOpen ? wbCopy.toolsClose || "Close" : copy.tabNodes || "Nodes")}"
      >
        ${icons.panelRight || ""}
        <span class="btn-label-desktop">${esc(copy.tabNodes || "Nodes & Roles")}</span>
      </button>
    </div>
  `;
}

export function renderRoomTimelineMarkup({
  detail,
  pendingQuestions = [],
  questionDrafts = new Map(),
  copy = {},
  icons = {},
  formatRelativeTime = (x) => x || "",
} = {}) {
  const room = detail?.room || {};
  const members = Array.isArray(detail?.members) ? detail.members : [];
  const messages = Array.isArray(detail?.messages) ? detail.messages : [];
  const memberById = new Map(members.map((m) => [m.id, m]));
  const questionById = new Map((Array.isArray(pendingQuestions) ? pendingQuestions : []).map((q) => [q.id, q]));
  const runningMembers = members.filter((m) => m.status === "running" || m.status === "waiting");

  const msgHtml = messages
    .map((m) => {
      if (m.kind === "question" && m.meta?.questionId) {
        const liveQ = questionById.get(m.meta.questionId) || {
          id: m.meta.questionId,
          roomId: room.id,
          callerAgent: m.senderAlias || "agent",
          title: m.meta.title || m.content || "",
          contextSummary: m.meta.contextSummary || "",
          options: Array.isArray(m.meta.options) ? m.meta.options : [],
          multiSelect: Boolean(m.meta.multiSelect),
          allowFreeText: m.meta.allowFreeText !== false,
          status: m.meta.questionStatus || m.status || "pending",
          createdAt: m.createdAt,
        };
        return `
          <div class="turn-item room-msg-question" data-room-seq="${m.seq}">
            ${renderAskUserQuestionCardMarkup(liveQ, {
              draft: questionDrafts instanceof Map ? questionDrafts.get(liveQ.id) || null : null,
              copy,
              icons,
              formatRelativeTime,
            })}
          </div>
        `;
      }

      if (m.senderKind === "human") {
        return `
          <div class="turn-item turn-user room-msg-user" data-room-seq="${m.seq}">
            <div class="user-bubble">
              <div class="room-msg-meta-row">
                <span class="room-anchor-tag">${esc(`#${m.seq}`)}</span>
                <span class="room-msg-time">${esc(formatRelativeTime(m.createdAt))}</span>
              </div>
              <div class="user-text">${esc(m.content || "")}</div>
            </div>
          </div>
        `;
      }

      if (m.senderKind === "system" || m.senderKind === "trigger" || m.kind === "breaker" || m.kind === "kill") {
        const tone =
          m.kind === "breaker" || m.kind === "kill" || m.status === "error" || m.status === "tripped"
            ? "is-danger"
            : m.kind === "arbitration"
            ? "is-gold"
            : "is-info";
        return `
          <div class="room-system-strip ${tone}" data-room-seq="${m.seq}">
            <span class="room-system-badge">[ ${esc(m.senderAlias || m.kind.toUpperCase())} · #${m.seq} ]</span>
            <span class="room-system-text">${esc(m.content || m.summary || "")}</span>
          </div>
        `;
      }

      const member = memberById.get(m.senderId) || null;
      const drillSessionKey = m.senderSessionKey || m.telemetry?.sessionKey || member?.sessionKey || "";
      const drillDeviceId = m.senderDeviceId || member?.deviceId || "";
      const engine = m.senderEngine || m.telemetry?.engine || member?.engine || "agent";
      const deviceLabel = m.telemetry?.deviceLabel || member?.deviceLabel || "";
      const toolCount = Number(m.telemetry?.toolCount || 0);
      const durText = formatDurationCompact(m.telemetry?.durationMs);
      const stDotClass = m.status === "error" ? "status-error" : m.status === "running" ? "status-running" : "status-ready";
      const stLabel =
        m.status === "error"
          ? copy.telemetryError || "Error"
          : m.status === "running"
          ? copy.telemetryLive || "Running"
          : copy.telemetryDone || "Done";
      const avatarInitial = String(m.senderAlias || "B").slice(0, 2).toUpperCase();
      const canDrill = Boolean(drillSessionKey);

      return `
        <article class="turn-item turn-assistant room-msg-agent" data-room-seq="${m.seq}">
          <div class="room-agent-head">
            <button
              type="button"
              class="room-agent-avatar${canDrill ? " is-clickable" : ""}"
              ${canDrill ? `data-action="room-drilldown-session" data-session-key="${esc(drillSessionKey)}" data-device-id="${esc(drillDeviceId)}"` : "disabled"}
              title="${esc(canDrill ? copy.telemetryClickDrill || "Open native chat stream" : m.senderAlias || "")}"
            >${esc(avatarInitial)}</button>
            <div class="room-agent-meta">
              <span class="room-agent-alias">@${esc(m.senderAlias || "bot")}</span>
              <span class="room-anchor-tag">${esc(m.anchorUri || `#${m.seq}`)}</span>
              <span class="room-msg-time">${esc(formatRelativeTime(m.createdAt))}</span>
            </div>
          </div>
          <button
            type="button"
            class="room-telemetry-strip ${stDotClass}${canDrill ? " is-clickable" : ""}"
            ${canDrill ? `data-action="room-drilldown-session" data-session-key="${esc(drillSessionKey)}" data-device-id="${esc(drillDeviceId)}"` : "disabled"}
          >
            <span class="status-dot"></span>
            <span class="room-telemetry-engine">${esc(engine)}${deviceLabel ? ` · ${esc(deviceLabel)}` : ""}</span>
            <span class="room-telemetry-stat">${esc(stLabel)}${toolCount > 0 ? ` · ${esc((copy.telemetryTools || "{n} tools").replace("{n}", String(toolCount)))}` : ""}${durText ? ` · ${esc(durText)}` : ""}</span>
            ${canDrill ? `<span class="room-telemetry-link">${esc(copy.drilldownBtn || "Open Chat")} →</span>` : ""}
          </button>
          <div class="md-body room-agent-body">${renderMarkdown(m.content || "")}</div>
        </article>
      `;
    })
    .join("");

  const liveBarsHtml = runningMembers
    .map((m) => {
      const canDrill = Boolean(m.sessionKey);
      return `
        <button
          type="button"
          class="room-telemetry-strip status-running room-live-bar${canDrill ? " is-clickable" : ""}"
          ${canDrill ? `data-action="room-drilldown-session" data-session-key="${esc(m.sessionKey)}" data-device-id="${esc(m.deviceId || "")}"` : "disabled"}
        >
          <span class="status-dot"></span>
          <span class="room-telemetry-engine">@${esc(m.alias)} · ${esc(m.engine || "auto")}</span>
          <span class="room-telemetry-stat">${esc(copy.telemetryLive || "Running")}</span>
          ${canDrill ? `<span class="room-telemetry-link">${esc(copy.drilldownBtn || "Open Chat")} →</span>` : ""}
        </button>
      `;
    })
    .join("");

  return `
    <div class="timeline-inner room-timeline-inner" data-room-id="${esc(room.id || "")}">
      ${
        msgHtml ||
        `<div class="empty-state"><div class="empty-title">${esc(room.title || "")}</div></div>`
      }
      ${liveBarsHtml}
    </div>
  `;
}

export function renderRoomMentionPopoverMarkup({ detail, open = false, query = "", copy = {}, icons = {} } = {}) {
  if (!open || !detail) return "";
  const members = Array.isArray(detail.members) ? detail.members : [];
  const q = String(query || "").trim().toLowerCase();
  const options = [
    { token: "@master", label: copy.mentionMaster || "@master", meta: detail.room?.masterAlias ? `@${detail.room.masterAlias}` : "" },
    { token: "@all", label: copy.mentionAll || "@all", meta: `${members.length} BOT` },
    ...members.map((m) => ({
      token: `@${m.alias}`,
      label: `@${m.alias}`,
      meta: `${m.role.toUpperCase()} · ${m.engine || "auto"}`,
    })),
  ].filter((o) => !q || o.token.toLowerCase().includes(q) || o.meta.toLowerCase().includes(q));

  return `
    <div class="combo-popover composer-popover room-mention-popover" data-combo-popover="room-mention">
      <div class="composer-popover-head">
        <span class="composer-section-label">${esc(copy.typeMention || "@Mention")}</span>
        <button type="button" class="btn btn-icon btn-compact" data-action="room-close-mention">${icons.close || "×"}</button>
      </div>
      <div class="combo-list composer-popover-list">
        ${options
          .map(
            (o) => `
              <button type="button" class="combo-item" data-action="room-insert-mention" data-mention="${esc(o.token)}">
                <span class="combo-item-main">${esc(o.label)}</span>
                <span class="combo-item-meta">${esc(o.meta)}</span>
              </button>
            `
          )
          .join("")}
      </div>
    </div>
  `;
}

export function renderRoomComposerMarkup({
  detail,
  draft = "",
  sending = false,
  mentionOpen = false,
  mentionQuery = "",
  copy = {},
  icons = {},
} = {}) {
  const room = detail?.room || {};
  const members = Array.isArray(detail?.members) ? detail.members : [];
  const chips = [
    { token: "@master", label: copy.mentionMaster || "@master" },
    ...members.map((m) => ({ token: `@${m.alias}`, label: `@${m.alias}` })),
  ];

  return `
    <div class="room-quick-chips" id="room-quick-chips" role="toolbar">
      ${chips
        .map(
          (ch) => `
            <button
              type="button"
              class="room-quick-chip"
              data-action="room-insert-mention"
              data-mention="${esc(ch.token)}"
            >${esc(ch.label)}</button>
          `
        )
        .join("")}
    </div>
    <form id="room-composer-form" class="composer-card" data-room-id="${esc(room.id || "")}">
      ${renderRoomMentionPopoverMarkup({ detail, open: mentionOpen, query: mentionQuery, copy, icons })}
      <textarea
        id="room-composer-input"
        class="composer-textarea"
        rows="2"
        placeholder="${esc(copy.composerPlaceholder || "Message Master, or type @node /handoff ...")}"
      >${esc(draft)}</textarea>
      <div class="composer-bar">
        <button
          type="button"
          class="btn btn-icon composer-plus-btn${mentionOpen ? " is-active" : ""}"
          data-action="room-toggle-mention"
          title="${esc(copy.typeMention || "@Mention")}"
          aria-label="${esc(copy.typeMention || "@Mention")}"
        >${icons.atSign || "@"}</button>
        <div class="composer-bar-spacer"></div>
        <div class="composer-bar-right">
          <button
            type="submit"
            class="btn btn-gold composer-send-btn"
            ${sending || !String(draft || "").trim() ? "disabled" : ""}
          >${icons.send || "→"}</button>
        </div>
      </div>
    </form>
  `;
}
