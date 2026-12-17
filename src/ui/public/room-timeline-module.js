import { escHtml as esc, renderMarkdown } from "/assets/markdown.js";
import { renderAskUserQuestionCardMarkup } from "/assets/mobile-tabs-module.js";

const ROOM_MD_CACHE = new Map();
const MAX_ROOM_MD_CACHE = 320;

function renderRoomMarkdownCached(text) {
  const src = String(text || "");
  if (!src) return "";
  const hit = ROOM_MD_CACHE.get(src);
  if (hit !== undefined) {
    ROOM_MD_CACHE.delete(src);
    ROOM_MD_CACHE.set(src, hit);
    return hit;
  }
  const html = renderMarkdown(src);
  ROOM_MD_CACHE.set(src, html);
  if (ROOM_MD_CACHE.size > MAX_ROOM_MD_CACHE) {
    const oldest = ROOM_MD_CACHE.keys().next().value;
    if (oldest !== undefined) ROOM_MD_CACHE.delete(oldest);
  }
  return html;
}

function formatDurationCompact(ms) {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1000) return `${Math.round(n)}ms`;
  return `${(n / 1000).toFixed(1)}s`;
}

function stripDeviceWrapper(rawLabel) {
  const text = String(rawLabel || "").trim();
  const match = text.match(/^LocalMCP\s*[(\uFF08](.+)[)\uFF09]$/i);
  return match && match[1].trim() ? match[1].trim() : text;
}

function formatDeviceBadge(deviceId, rawLabel) {
  const short = stripDeviceWrapper(rawLabel);
  const id = String(deviceId || "").toLowerCase();
  const lower = short.toLowerCase();
  if (id.startsWith("mac_") || lower === "mac" || lower.includes("mac")) {
    return short && !/^mac$/i.test(short) ? `Mac · ${short}` : "Mac";
  }
  if (id.startsWith("win_") || lower.includes("win")) {
    return short && !/^win(?:dows)?$/i.test(short) ? `Win · ${short}` : "Win";
  }
  if (id.startsWith("linux_") || id.startsWith("lnx_")) {
    return short ? `Linux · ${short}` : "Linux";
  }
  return short || "";
}

function resolveMemberToneIndex(memberId, alias, members) {
  const list = Array.isArray(members) ? members : [];
  const idx = list.findIndex((x) => (memberId && x.id === memberId) || (alias && x.alias === alias));
  if (idx >= 0) return idx % 6;
  const seed = String(memberId || alias || "bot");
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return h % 6;
}

function resolveAvatarMonogram({ member, deviceId, deviceLabel, alias, members }) {
  const list = Array.isArray(members) ? members : [];
  const distinctDevices = new Set(list.map((x) => String(x?.deviceId || "")).filter(Boolean));
  const id = String(deviceId || member?.deviceId || "").toLowerCase();
  const shortDev = stripDeviceWrapper(deviceLabel || member?.deviceLabel || "");
  if (distinctDevices.size > 1) {
    const sameDevCount = list.filter((x) => String(x?.deviceId || "").toLowerCase() === id).length;
    if (sameDevCount <= 1) {
      if (id.startsWith("mac_") || /^mac/i.test(shortDev)) return "MAC";
      if (id.startsWith("win_") || /^win/i.test(shortDev)) return "WIN";
      if (id.startsWith("linux_") || id.startsWith("lnx_")) return "LNX";
      if (shortDev) return shortDev.replace(/[^A-Za-z0-9\u4e00-\u9fa5]/g, "").slice(0, 3).toUpperCase() || "DEV";
    }
  }
  const cleanAlias = String(alias || "B").trim();
  const numMatch = cleanAlias.match(/^(.)[^0-9]*([0-9]+)$/);
  if (numMatch) {
    return `${numMatch[1].toUpperCase()}${numMatch[2]}`.slice(0, 3);
  }
  return cleanAlias.slice(0, 2).toUpperCase();
}

function formatCwdBasename(cwd) {
  const raw = String(cwd || "").trim().replace(/[\\/]+$/, "");
  if (!raw) return "";
  const parts = raw.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || raw;
}

export function renderRoomHeaderMarkup({
  detail,
  rightPanelOpen = false,
  pcSidebarCollapsed = false,
  killing = false,
  copy = {},
  navCopy = {},
  wbCopy = {},
  icons = {},
} = {}) {
  const room = detail?.room || {};
  const members = Array.isArray(detail?.members) ? detail.members : [];
  const hasRunning =
    members.some((m) => m.status === "running" || m.status === "waiting") ||
    Boolean(room.activeChain) ||
    room.status === "running" ||
    room.status === "arbitrating";
  const memberCountText = (copy.memberCountLabel || "{n} members").replace("{n}", String(members.length));
  const infoLabel = copy.groupInfoTitle || copy.tabNodes || "Group Info";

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
      <button
        type="button"
        class="detail-heading-wrap room-heading-wrap room-header-trigger"
        data-action="toggle-right-panel"
        title="${esc(infoLabel)}"
        aria-label="${esc(infoLabel)}"
      >
        <div class="detail-title-row">
          <h2 class="detail-title">${esc(room.title || room.id)}</h2>
        </div>
        <div class="detail-sub room-header-sub">
          <span class="room-header-members">${esc(memberCountText)}</span>
          ${
            room.activeChain
              ? `<span class="room-chain-pill">${esc(`${room.activeChain.stepCount}/${room.activeChain.softLimit}`)}</span>`
              : ""
          }
        </div>
      </button>
    </div>
    <div class="detail-header-actions room-header-actions">
      <button
        type="button"
        class="btn btn-icon room-kill-btn${hasRunning ? " is-active" : ""}"
        data-action="room-kill"
        data-room-id="${esc(room.id)}"
        title="${esc(copy.killSwitchLabel || "Stop active tasks")}"
        aria-label="${esc(copy.killSwitchLabel || "Stop active tasks")}"
        ${killing ? "disabled" : ""}
      >${icons.stop || "■"}</button>
      <button
        type="button"
        class="btn btn-icon-mobile edge-action-btn${rightPanelOpen ? " btn-gold" : ""}"
        data-action="toggle-right-panel"
        title="${esc(rightPanelOpen ? wbCopy.toolsClose || "Close" : infoLabel)}"
        aria-label="${esc(rightPanelOpen ? wbCopy.toolsClose || "Close" : infoLabel)}"
      >
        ${icons.panelRight || ""}
        <span class="btn-label-desktop">${esc(infoLabel)}</span>
      </button>
    </div>
  `;
}

export function renderRoomTimelineMarkup({
  detail,
  pendingQuestions = [],
  questionDrafts = new Map(),
  searchOpen = false,
  searchQuery = "",
  announcementExpanded = false,
  copy = {},
  icons = {},
  formatRelativeTime = (x) => x || "",
} = {}) {
  const room = detail?.room || {};
  const members = Array.isArray(detail?.members) ? detail.members : [];
  const allMessages = Array.isArray(detail?.messages) ? detail.messages : [];
  const showNicknames = room.showMemberNicknames !== false;
  const searchTerm = searchOpen ? String(searchQuery || "").trim().toLowerCase() : "";
  const messages = searchTerm
    ? allMessages.filter((m) => {
        const hay = `${m.content || ""} ${m.senderAlias || ""} ${m.summary || ""}`.toLowerCase();
        return hay.includes(searchTerm);
      })
    : allMessages;
  const memberById = new Map(members.map((m) => [m.id, m]));
  const questionById = new Map((Array.isArray(pendingQuestions) ? pendingQuestions : []).map((q) => [q.id, q]));
  const runningMembers = members.filter((m) => m.kind !== "human" && (m.status === "running" || m.status === "waiting"));

  const cleanAnnouncement = String(room.announcement || "").trim();
  const announcementBannerHtml = cleanAnnouncement
    ? `<button type="button" class="room-announcement-bar${announcementExpanded ? " is-expanded" : ""}" data-action="room-toggle-announcement-expand">
        <span class="room-announcement-tag">${esc(copy.announcementLabel || "Notice")}</span>
        <span class="room-announcement-text">${esc(cleanAnnouncement)}</span>
      </button>`
    : "";

  const searchBarHtml = searchOpen
    ? `<div class="room-chat-search-bar">
        <span class="room-chat-search-icon" aria-hidden="true">${icons.search || ""}</span>
        <input
          type="text"
          id="room-chat-search-input"
          class="field-input room-chat-search-input"
          data-action="room-chat-search-input"
          value="${esc(searchQuery || "")}"
          placeholder="${esc(copy.searchChatPlaceholder || "Search room messages...")}"
          autocomplete="off"
        />
        ${
          searchTerm
            ? `<span class="room-chat-search-count">${esc((copy.searchChatCount || "{n} matches").replace("{n}", String(messages.length)))}</span>`
            : ""
        }
        <button type="button" class="btn btn-ghost btn-icon btn-compact" data-action="room-close-search" aria-label="${esc(copy.cancelBtn || "Close")}">${icons.close || "×"}</button>
      </div>`
    : "";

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
        const senderMember = memberById.get(m.senderId) || null;
        const senderLabel =
          senderMember?.nickname ||
          senderMember?.displayName ||
          (m.senderAlias && m.senderAlias !== "User" ? m.senderAlias : "") ||
          room.selfNickname ||
          copy.defaultSelfName ||
          "Me";
        return `
          <div class="turn-item turn-user room-msg-user" data-room-seq="${m.seq}">
            <div class="user-bubble">
              <div class="room-msg-meta-row">
                ${showNicknames && senderLabel ? `<span class="room-user-sender">${esc(senderLabel)}</span>` : ""}
                <span class="room-anchor-tag">${esc(`#${m.seq}`)}</span>
                <span class="room-msg-time">${esc(formatRelativeTime(m.createdAt))}</span>
              </div>
              <div class="user-text">${esc(m.content || "")}</div>
            </div>
          </div>
        `;
      }

      if (m.senderKind === "system" || m.senderKind === "trigger" || m.kind === "breaker" || m.kind === "kill") {
        const rawText = String(m.content || m.summary || "").trim();
        const isKill = m.kind === "kill" || /\[ROOM KILL-SWITCH\]/i.test(rawText);
        const humanText = isKill
          ? copy.systemTasksStopped || "All active tasks stopped"
          : rawText.replace(/^\[[A-Z0-9_\- ]+\]\s*/i, "").trim() || rawText;
        const tone =
          m.kind === "breaker" || m.status === "error" || m.status === "tripped"
            ? "is-danger"
            : m.kind === "arbitration"
            ? "is-gold"
            : "is-quiet";
        return `
          <div class="room-system-pill-row" data-room-seq="${m.seq}">
            <span class="room-system-pill ${tone}">${esc(humanText)}</span>
          </div>
        `;
      }

      const member = memberById.get(m.senderId) || members.find((x) => x.alias === m.senderAlias) || null;
      const drillSessionKey = m.senderSessionKey || m.telemetry?.sessionKey || member?.sessionKey || "";
      const drillDeviceId = m.senderDeviceId || member?.deviceId || "";
      const engine = m.senderEngine || m.telemetry?.engine || member?.engine || "agent";
      const deviceLabel = m.telemetry?.deviceLabel || member?.deviceLabel || "";
      const deviceBadge = formatDeviceBadge(drillDeviceId, deviceLabel);
      const isMaster = Boolean(member && (member.id === room.masterMemberId || member.role === "master"));
      const memberCwdName = formatCwdBasename(member?.cwd || "");
      const toneIdx = resolveMemberToneIndex(member?.id || m.senderId, m.senderAlias, members);
      const toolCount = Number(m.telemetry?.toolCount || 0);
      const durText = formatDurationCompact(m.telemetry?.durationMs);
      const stDotClass = m.status === "error" ? "status-error" : m.status === "running" ? "status-running" : "status-ready";
      const stLabel =
        m.status === "error"
          ? copy.telemetryError || "Error"
          : m.status === "running"
          ? copy.telemetryLive || "Running"
          : copy.telemetryDone || "Done";
      const avatarInitial = resolveAvatarMonogram({
        member,
        deviceId: drillDeviceId,
        deviceLabel,
        alias: m.senderAlias,
        members,
      });
      const canDrill = Boolean(drillSessionKey);

      return `
        <article class="turn-item turn-assistant room-msg-agent" data-room-seq="${m.seq}" data-member-tone="${toneIdx}">
          <div class="room-agent-head">
            <button
              type="button"
              class="room-agent-avatar${canDrill ? " is-clickable" : ""}"
              ${canDrill ? `data-action="room-drilldown-session" data-session-key="${esc(drillSessionKey)}" data-device-id="${esc(drillDeviceId)}"` : "disabled"}
              title="${esc(canDrill ? copy.telemetryClickDrill || "Open native chat stream" : m.senderAlias || "")}"
            >${esc(avatarInitial)}</button>
            <div class="room-agent-meta">
              ${showNicknames ? `<span class="room-agent-alias">@${esc(m.senderAlias || "bot")}</span>` : ""}
              ${deviceBadge ? `<span class="room-device-pill" title="${esc(deviceLabel || drillDeviceId)}">${esc(deviceBadge)}</span>` : ""}
              ${isMaster ? `<span class="room-role-badge is-master">${esc(copy.roleMaster || "Lead")}</span>` : ""}
              ${memberCwdName ? `<span class="room-cwd-pill" title="${esc(member?.cwd || "")}">${esc(memberCwdName)}</span>` : ""}
            </div>
            <div class="room-agent-meta-right">
              <span class="room-anchor-tag" title="${esc(m.anchorUri || `#${m.seq}`)}">#${esc(String(m.seq))}</span>
              <span class="room-msg-time">${esc(formatRelativeTime(m.createdAt))}</span>
            </div>
          </div>
          <div class="md-body room-agent-body">${renderRoomMarkdownCached(m.content || "")}</div>
          <button
            type="button"
            class="room-telemetry-strip ${stDotClass}${canDrill ? " is-clickable" : ""}"
            ${canDrill ? `data-action="room-drilldown-session" data-session-key="${esc(drillSessionKey)}" data-device-id="${esc(drillDeviceId)}"` : "disabled"}
          >
            <span class="status-dot"></span>
            <span class="room-telemetry-engine">${esc(engine)}${deviceBadge ? ` · ${esc(deviceBadge)}` : ""}</span>
            <span class="room-telemetry-stat">${esc(stLabel)}${toolCount > 0 ? ` · ${esc((copy.telemetryTools || "{n} tools").replace("{n}", String(toolCount)))}` : ""}${durText ? ` · ${esc(durText)}` : ""}</span>
            ${canDrill ? `<span class="room-telemetry-link">${esc(copy.drilldownBtn || "Open Chat")} →</span>` : ""}
          </button>
        </article>
      `;
    })
    .join("");

  const liveBarsHtml = runningMembers
    .map((m) => {
      const canDrill = Boolean(m.sessionKey);
      const toneIdx = resolveMemberToneIndex(m.id, m.alias, members);
      const deviceBadge = formatDeviceBadge(m.deviceId, m.deviceLabel);
      return `
        <button
          type="button"
          class="room-telemetry-strip status-running room-live-bar${canDrill ? " is-clickable" : ""}"
          data-member-tone="${toneIdx}"
          ${canDrill ? `data-action="room-drilldown-session" data-session-key="${esc(m.sessionKey)}" data-device-id="${esc(m.deviceId || "")}"` : "disabled"}
        >
          <span class="status-dot"></span>
          <span class="room-telemetry-engine">@${esc(m.alias)}${deviceBadge ? ` · ${esc(deviceBadge)}` : ""} · ${esc(m.engine || "auto")}</span>
          <span class="room-telemetry-stat">${esc(copy.telemetryLive || "Running")}</span>
          ${canDrill ? `<span class="room-telemetry-link">${esc(copy.drilldownBtn || "Open Chat")} →</span>` : ""}
        </button>
      `;
    })
    .join("");

  return `
    <div class="timeline-inner room-timeline-inner" data-room-id="${esc(room.id || "")}">
      ${announcementBannerHtml}
      ${searchBarHtml}
      ${
        msgHtml ||
        `<div class="empty-state"><div class="empty-title">${esc(searchTerm ? copy.searchChatEmpty || "No matching messages" : room.title || "")}</div></div>`
      }
      ${liveBarsHtml}
    </div>
  `;
}

export function renderRoomMentionPopoverMarkup({ detail, open = false, query = "", copy = {}, icons = {} } = {}) {
  if (!open || !detail) return "";
  const room = detail.room || {};
  const members = Array.isArray(detail.members) ? detail.members : [];
  const aiMembers = members.filter((m) => m.kind !== "human");
  const otherHumans = members.filter((m) => m.kind === "human" && m.id !== room.selfMemberId);
  const q = String(query || "").trim().toLowerCase();
  const options = [
    { token: "@master", label: copy.mentionMaster || "@master", meta: detail.room?.masterAlias ? `@${detail.room.masterAlias}` : "" },
    { token: "@all", label: copy.mentionAll || "@all", meta: `${aiMembers.length} BOT` },
    ...aiMembers.map((m) => ({
      token: `@${m.alias}`,
      label: `@${m.alias}`,
      meta: `${m.role === "master" ? copy.roleMaster || "Lead" : m.role.toUpperCase()} · ${m.engine || "auto"}`,
    })),
    ...otherHumans.map((m) => ({
      token: `@${m.alias}`,
      label: `@${m.nickname || m.displayName || m.alias}`,
      meta: m.role === "admin" ? copy.roleAdmin || "Admin" : copy.roleHumanMember || "Member",
    })),
  ].filter((o) => !q || o.token.toLowerCase().includes(q) || o.label.toLowerCase().includes(q) || o.meta.toLowerCase().includes(q));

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
  const aiMembers = members.filter((m) => m.kind !== "human");
  const otherHumans = members.filter((m) => m.kind === "human" && m.id !== room.selfMemberId);
  const chips = [
    { token: "@master", label: copy.mentionMaster || "@master", tone: -1, badge: "" },
    ...aiMembers.map((m) => ({
      token: `@${m.alias}`,
      label: `@${m.alias}`,
      tone: resolveMemberToneIndex(m.id, m.alias, aiMembers),
      badge: formatDeviceBadge(m.deviceId, m.deviceLabel),
    })),
    ...otherHumans.map((m) => ({
      token: `@${m.alias}`,
      label: `@${m.nickname || m.displayName || m.alias}`,
      tone: -1,
      badge: m.role === "admin" ? copy.roleAdmin || "Admin" : "",
    })),
  ];

  return `
    <div class="room-quick-chips" id="room-quick-chips" role="toolbar">
      ${chips
        .map(
          (ch) => `
            <button
              type="button"
              class="room-quick-chip${ch.tone >= 0 ? " has-member-tone" : ""}"
              ${ch.tone >= 0 ? `data-member-tone="${ch.tone}"` : ""}
              data-action="room-insert-mention"
              data-mention="${esc(ch.token)}"
            >${ch.tone >= 0 ? `<span class="room-chip-dot" aria-hidden="true"></span>` : ""}<span>${esc(ch.label)}</span>${ch.badge ? `<span class="room-chip-dev">${esc(ch.badge)}</span>` : ""}</button>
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
        placeholder="${esc(copy.composerPlaceholder || "Message group, or @mention an AI...")}"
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
