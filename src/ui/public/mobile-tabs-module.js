import { escHtml as esc } from "/assets/markdown.js";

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
          ${q.roomId ? `<span class="room-fui-badge">${esc(q.roomId)}</span>` : ""}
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
      <button type="button" class="topbar-more-item" data-action="room-open-create-modal">
        <span class="topbar-more-item-main">${icons.layers || icons.plus || "+"}<span>${esc(c.quickNewRoom || "New Group Room")}</span></span>
      </button>
      <button type="button" class="topbar-more-item" data-action="open-create">
        <span class="topbar-more-item-main">${icons.plus || "+"}<span>${esc(c.quickNewDirect || "New Direct Chat")}</span></span>
      </button>
      ${
        isAndroid
          ? `<button type="button" class="topbar-more-item" data-action="me-open-connect">
              <span class="topbar-more-item-main">${icons.smartphone || icons.laptop || ""}<span>${esc(c.quickScanDevice || "Scan to Connect PC")}</span></span>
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
  copy = {},
  icons = {},
} = {}) {
  const c = copy || {};
  const badgeNum = Number(pendingQuestionCount || 0);
  const items = [
    { id: "messages", label: c.tabMessages || "Chats", icon: icons.messageSquare || icons.terminal || "" },
    { id: "contacts", label: c.tabContacts || "Contacts", icon: icons.users || icons.layers || "" },
    { id: "automation", label: c.tabAutomation || "Automation", icon: icons.zap || icons.sliders || "", badge: badgeNum },
    { id: "me", label: c.tabMe || "Me", icon: icons.user || icons.shield || "" },
  ];
  return `
    <nav id="desktop-left-rail" class="desktop-left-rail" role="tablist" aria-orientation="vertical" aria-label="Primary">
      ${items
        .map(
          (item) => `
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
                ${item.badge > 0 ? `<span class="desktop-rail-badge">${item.badge > 99 ? "99+" : item.badge}</span>` : ""}
              </span>
              <span class="desktop-rail-label">${esc(item.label)}</span>
            </button>
          `
        )
        .join("")}
    </nav>
  `;
}

export function renderMobileBottomNavMarkup({
  activeTab = "messages",
  pendingQuestionCount = 0,
  copy = {},
  icons = {},
} = {}) {
  const c = copy || {};
  const badgeNum = Number(pendingQuestionCount || 0);
  const items = [
    { id: "messages", label: c.tabMessages || "Chats", icon: icons.messageSquare || icons.terminal || "" },
    { id: "contacts", label: c.tabContacts || "Contacts", icon: icons.users || icons.layers || "" },
    { id: "automation", label: c.tabAutomation || "Automation", icon: icons.zap || icons.sliders || "", badge: badgeNum },
    { id: "me", label: c.tabMe || "Me", icon: icons.user || icons.shield || "" },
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
                ${item.badge > 0 ? `<span class="mobile-tab-badge">${item.badge > 99 ? "99+" : item.badge}</span>` : ""}
              </span>
              <span class="mobile-bottom-tab-label">${esc(item.label)}</span>
            </button>
          `
        )
        .join("")}
    </nav>
  `;
}

export function renderMobileContactsTabMarkup({
  devices = [],
  engines = [],
  templates = [],
  rooms = [],
  activeDeviceId = "",
  serverName = "",
  engineLabel = (e) => e,
  copy = {},
  icons = {},
} = {}) {
  const c = copy || {};
  const devList = Array.isArray(devices) && devices.length > 0
    ? devices
    : [{ deviceId: activeDeviceId || "local", alias: serverName || "LocalMCP", isSelf: true, online: true }];
  const availableEngines = (Array.isArray(engines) ? engines : []).filter((e) => e && e.engine);

  return `
    <div class="mobile-tab-panel" data-tab-panel="contacts">
      <section class="mobile-tab-section">
        <div class="mobile-tab-sec-head">
          <span class="room-section-tag">[ ${esc(c.contactsDevicesTag || "Connected Devices")} · ${devList.length} ]</span>
          <button type="button" class="btn btn-compact" data-action="open-peers-modal">${icons.plus || "+"}</button>
        </div>
        <div class="mobile-tab-cards">
          ${devList
            .map((dev) => {
              const name = dev.alias || dev.name || dev.hostname || dev.deviceId || "Device";
              const online = Boolean(dev.isSelf || dev.online || dev.status === "online");
              const active = !activeDeviceId ? Boolean(dev.isSelf) : dev.deviceId === activeDeviceId;
              return `
                <button
                  type="button"
                  class="mobile-contact-row${active ? " is-active" : ""}"
                  data-action="select-peer-device"
                  data-device-id="${esc(dev.deviceId || "")}"
                >
                  <span class="mobile-contact-avatar">${esc(String(name).slice(0, 2).toUpperCase())}</span>
                  <span class="mobile-contact-body">
                    <span class="mobile-contact-title">${esc(name)}</span>
                    <span class="mobile-contact-meta">${esc(dev.deviceId || "")}</span>
                  </span>
                  <span class="status-pill ${online ? "status-ready" : "status-waiting"}"><span class="status-dot"></span></span>
                </button>
              `;
            })
            .join("")}
        </div>
      </section>

      <section class="mobile-tab-section">
        <div class="mobile-tab-sec-head">
          <span class="room-section-tag">[ ${esc(c.contactsRoomsTag || "Collab Rooms")} · ${rooms.length} ]</span>
          <button type="button" class="btn btn-gold btn-compact" data-action="room-open-create-modal">${icons.plus || "+"}<span>${esc(c.newRoomBtn || "Room")}</span></button>
        </div>
        <div class="mobile-tab-cards">
          ${
            rooms.length === 0
              ? `<div class="mobile-tab-empty">${esc(c.emptyRoomsTitle || "No rooms yet")}</div>`
              : rooms
                  .map(
                    (r) => `
                      <button type="button" class="mobile-contact-row" data-action="room-select" data-room-id="${esc(r.id)}">
                        <span class="room-avatar-grid" aria-hidden="true"><span></span><span></span><span></span><span></span></span>
                        <span class="mobile-contact-body">
                          <span class="mobile-contact-title">${esc(r.title || r.id)}</span>
                          <span class="mobile-contact-meta">${esc(r.telemetryBadge || `[${r.deviceCount || 0} DEV · ${r.memberCount || 0} BOT]`)}</span>
                        </span>
                        <span class="btn btn-ghost btn-compact">${esc(c.openRoomBtn || "Open")}</span>
                      </button>
                    `
                  )
                  .join("")
          }
        </div>
      </section>

      <section class="mobile-tab-section">
        <div class="mobile-tab-sec-head">
          <span class="room-section-tag">[ ${esc(c.contactsBotsTag || "Agent Engines")} · ${availableEngines.length} ]</span>
        </div>
        <div class="mobile-tab-cards">
          ${availableEngines
            .map((eng) => {
              const name = engineLabel(eng.engine);
              const ready = Boolean(eng.available || eng.cliReady || eng.running);
              return `
                <button type="button" class="mobile-contact-row" data-action="contacts-start-engine" data-engine="${esc(eng.engine)}">
                  <span class="mobile-contact-avatar">${esc(String(name).slice(0, 2).toUpperCase())}</span>
                  <span class="mobile-contact-body">
                    <span class="mobile-contact-title">${esc(name)}</span>
                    <span class="mobile-contact-meta">${esc(eng.engine)}</span>
                  </span>
                  <span class="btn btn-compact${ready ? " btn-gold" : ""}">${esc(c.startDirectBtn || "Chat")}</span>
                </button>
              `;
            })
            .join("")}
        </div>
      </section>

      <section class="mobile-tab-section">
        <div class="mobile-tab-sec-head">
          <span class="room-section-tag">[ ${esc(c.contactsTemplatesTag || "Bot Templates")} · ${templates.length} ]</span>
          <button type="button" class="btn btn-compact" data-action="room-open-templates-modal">${icons.plus || "+"}<span>${esc(c.templatesBtn || "Templates")}</span></button>
        </div>
        <div class="mobile-tab-cards">
          ${
            templates.length === 0
              ? `<div class="mobile-tab-empty">${esc(c.emptyTemplates || "No templates yet")}</div>`
              : templates
                  .map(
                    (tpl) => `
                      <div class="mobile-contact-row is-static">
                        <span class="mobile-contact-avatar">${esc(String(tpl.name || "T").slice(0, 2).toUpperCase())}</span>
                        <span class="mobile-contact-body">
                          <span class="mobile-contact-title">${esc(tpl.name)}</span>
                          <span class="mobile-contact-meta">${esc(tpl.engine || "auto")} · ${esc(tpl.restrictedSandbox ? c.meRestrictedSandboxTag || "Read-only Sandbox" : c.meFullCapabilityTag || "POLICY_ACK Full")}</span>
                        </span>
                      </div>
                    `
                  )
                  .join("")
          }
        </div>
      </section>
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

      <section class="mobile-tab-section">
        <div class="mobile-tab-sec-head">
          <span class="room-section-tag">[ ${esc(c.automationTriggersTag || "Trigger Rules")} · ${triggerItems.length} ]</span>
        </div>
        <div class="mobile-tab-cards">
          ${
            triggerItems.length === 0
              ? `<div class="mobile-tab-empty">${esc(c.automationEmptyTriggers || "No trigger rules yet")}</div>`
              : triggerItems
                  .map(
                    ({ room, trigger }) => `
                      <div class="room-trigger-card${trigger.enabled ? "" : " is-disabled"}" data-trigger-id="${esc(trigger.id)}">
                        <div class="room-trigger-row-top">
                          <span class="room-trigger-name">${esc(trigger.name)}</span>
                          <button
                            type="button"
                            class="room-switch-btn${trigger.enabled ? " is-on" : ""}"
                            data-action="room-toggle-trigger"
                            data-room-id="${esc(room.id)}"
                            data-trigger-id="${esc(trigger.id)}"
                            data-next-enabled="${trigger.enabled ? "0" : "1"}"
                            aria-pressed="${trigger.enabled ? "true" : "false"}"
                          ><span class="room-switch-knob"></span></button>
                        </div>
                        <div class="room-trigger-row-bot">
                          <span class="room-fui-badge">${esc(room.title || room.id)}</span>
                          <span class="room-trigger-meta">${esc(trigger.triggerType)} · #${Number(trigger.fireCount || 0)}</span>
                        </div>
                      </div>
                    `
                  )
                  .join("")
          }
        </div>
      </section>
    </div>
  `;
}

export function renderMobileMeTabMarkup({
  serverName = "LocalMCP",
  deviceId = "",
  policy = null,
  policyDraft = null,
  isAndroid = false,
  appUpdateSlotHtml = "",
  themeMode = "auto",
  langPref = "auto",
  copy = {},
  wbCopy = {},
  icons = {},
} = {}) {
  const c = copy || {};
  const effPolicy = policyDraft || policy || { policyMd: "", policyAckToken: "", defaultRestrictedSandbox: false };
  const langs = [
    { id: "auto", label: wbCopy.langAuto || "Auto" },
    { id: "zh", label: "中文" },
    { id: "en", label: "EN" },
    { id: "ja", label: "日本語" },
  ];

  return `
    <div class="mobile-tab-panel" data-tab-panel="me">
      <section class="mobile-tab-section">
        <div class="mobile-tab-sec-head">
          <span class="room-section-tag">[ ${esc(c.meDeviceTag || "This Device")} ]</span>
        </div>
        <div class="me-identity-card">
          <div class="me-identity-top">
            <span class="mobile-contact-avatar is-gold">${esc(String(serverName || "LM").slice(0, 2).toUpperCase())}</span>
            <div class="mobile-contact-body">
              <div class="mobile-contact-title">${esc(serverName || "LocalMCP")}</div>
              ${deviceId ? `<div class="mobile-contact-meta">${esc(deviceId)}</div>` : ""}
            </div>
          </div>
          <div class="me-identity-actions">
            ${
              isAndroid
                ? `<button type="button" class="btn btn-gold" data-action="me-open-connect">${icons.smartphone || ""}<span>${esc(c.meSwitchDeviceBtn || "Switch / Scan PC")}</span></button>`
                : `<button type="button" class="btn btn-gold" data-action="open-peers-modal">${icons.laptop || ""}<span>${esc(c.meSwitchDeviceBtn || "Switch / Scan PC")}</span></button>`
            }
          </div>
        </div>
      </section>

      <section class="mobile-tab-section">
        <div class="mobile-tab-sec-head">
          <span class="room-section-tag">[ ${esc(c.mePolicyTag || "Global POLICY.md")} ]</span>
          <span class="room-fui-badge">${esc(effPolicy.defaultRestrictedSandbox ? c.meRestrictedSandboxTag || "Read-only Sandbox" : c.meFullCapabilityTag || "POLICY_ACK Full")}</span>
        </div>
        <div class="me-policy-card">
          <div class="me-policy-token-row">
            <span class="me-policy-token-label">${esc(c.mePolicyTokenLabel || "POLICY_ACK")}</span>
            <code class="me-policy-token-val">${esc(effPolicy.policyAckToken || "")}</code>
            <button type="button" class="btn btn-compact" data-action="me-rotate-policy-token">${esc(c.mePolicyRotateBtn || "Rotate")}</button>
          </div>
          <textarea
            id="me-policy-md-input"
            class="me-policy-textarea"
            rows="4"
            spellcheck="false"
          >${esc(effPolicy.policyMd || "")}</textarea>
          <div class="me-policy-foot">
            <label class="toggle-filter me-sandbox-toggle">
              <input type="checkbox" id="me-restricted-sandbox-chk" ${effPolicy.defaultRestrictedSandbox ? "checked" : ""} />
              <span>${esc(c.meRestrictedSandboxLabel || "Restricted read-only sandbox")}</span>
            </label>
            <button type="button" class="btn btn-gold btn-compact" data-action="me-save-policy">${esc(c.mePolicySaveBtn || "Save Policy")}</button>
          </div>
        </div>
      </section>

      <section class="mobile-tab-section">
        <div class="mobile-tab-sec-head">
          <span class="room-section-tag">[ ${esc(c.meAppearanceTag || "Appearance")} & ${esc(c.meLanguageTag || "Language")} ]</span>
        </div>
        <div class="me-prefs-card">
          <div class="me-pref-row">
            <span>${esc(c.meAppearanceTag || "Appearance")}</span>
            <button type="button" class="btn btn-compact" data-action="toggle-theme">${esc(themeMode.toUpperCase())}</button>
          </div>
          <div class="me-pref-row">
            <span>${esc(c.meLanguageTag || "Language")}</span>
            <div class="me-lang-seg">
              ${langs
                .map(
                  (l) => `
                    <button
                      type="button"
                      class="me-lang-btn${langPref === l.id ? " is-active" : ""}"
                      data-action="me-set-lang"
                      data-lang="${esc(l.id)}"
                    >${esc(l.label)}</button>
                  `
                )
                .join("")}
            </div>
          </div>
        </div>
      </section>

      ${
        isAndroid && appUpdateSlotHtml
          ? `<section class="mobile-tab-section">
              <div class="mobile-tab-sec-head">
                <span class="room-section-tag">[ ${esc(c.meUpdateTag || "App Updates")} ]</span>
              </div>
              <div class="me-update-card">${appUpdateSlotHtml}</div>
            </section>`
          : ""
      }
    </div>
  `;
}
