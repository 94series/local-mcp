import { escHtml as esc } from "/assets/markdown.js";

function triggerTypeLabel(type, copy) {
  if (type === "mention_or_master") return copy.typeMention || "@Mention";
  if (type === "keyword_regex_slash") return copy.typeKeyword || "Keyword/Slash";
  if (type === "task_lifecycle") return copy.typeLifecycle || "Lifecycle";
  if (type === "schedule_probe") return copy.typeSchedule || "Schedule Probe";
  if (type === "webhook") return copy.typeWebhook || "Webhook";
  return type;
}

function summarizeTriggerRule(trg) {
  const cfg = trg.config || {};
  if (trg.triggerType === "task_lifecycle") {
    const evs = Array.isArray(cfg.events) ? cfg.events.join(",") : "";
    if (cfg.softLimit) return `${evs} · ${cfg.softLimit}/${cfg.hardLimit || 50}`;
    return `${evs}${cfg.roleFilter ? ` · ${cfg.roleFilter}` : ""}`;
  }
  if (trg.triggerType === "keyword_regex_slash") {
    const parts = [];
    if (cfg.slash) parts.push(cfg.slash);
    if (Array.isArray(cfg.keywords) && cfg.keywords.length) parts.push(cfg.keywords.join(","));
    if (cfg.regex) parts.push(`/${cfg.regex}/`);
    return parts.join(" · ") || "match";
  }
  if (trg.triggerType === "schedule_probe") {
    return `${cfg.intervalSeconds || 60}s · ${String(cfg.probeCommand || "timer").slice(0, 32)}`;
  }
  if (trg.triggerType === "webhook") {
    return `${cfg.direction || "inbound"}${cfg.url ? ` · ${String(cfg.url).slice(0, 28)}` : ""}`;
  }
  return cfg.targetAlias ? `@${cfg.targetAlias}` : "@master";
}

export function renderRoomRightPaneMarkup({ detail, roomTab = "nodes", copy = {}, wbCopy = {}, icons = {} } = {}) {
  const room = detail?.room || {};
  const members = Array.isArray(detail?.members) ? detail.members : [];
  const triggers = Array.isArray(detail?.triggers) ? detail.triggers : [];
  const activeTab = roomTab === "triggers" ? "triggers" : "nodes";

  const nodesBody = `
    <div class="room-side-body">
      <div class="room-side-actions">
        <button type="button" class="btn btn-compact room-side-act-btn" data-action="room-open-bind-modal">
          <span>${esc(copy.bindSessionBtn || "+ Bind Session")}</span>
        </button>
        <button type="button" class="btn btn-gold btn-compact room-side-act-btn" data-action="room-open-template-member-modal">
          <span>${esc(copy.fromTemplateBtn || "+ From Template")}</span>
        </button>
      </div>
      <div class="room-node-list">
        ${
          members.length === 0
            ? `<div class="empty-state"><div class="empty-title">${esc(copy.emptyMembers || "No nodes bound")}</div></div>`
            : members
                .map((m) => {
                  const isMaster = m.id === room.masterMemberId || m.role === "master";
                  const roleLabel = isMaster
                    ? copy.roleMaster || "Master"
                    : m.role === "arbiter"
                    ? copy.roleArbiter || "Arbiter"
                    : copy.roleWorker || "Worker";
                  const stClass = `status-${esc(m.status || "ready")}`;
                  return `
                    <div class="room-node-card${isMaster ? " is-master" : ""}">
                      <div class="room-node-row-top">
                        <span class="room-node-alias-wrap">
                          <span class="status-dot ${stClass}"></span>
                          <strong class="room-node-alias">@${esc(m.alias)}</strong>
                          <span class="room-role-badge${isMaster ? " is-master" : ""}">${esc(roleLabel)}</span>
                        </span>
                        <span class="room-node-engine">${esc(m.engine || "auto")}</span>
                      </div>
                      <div class="room-node-row-bot">
                        <span class="room-node-device">${esc(m.deviceLabel || m.deviceId || "Local")}${m.templateId ? " · TPL" : ""}</span>
                        <span class="room-node-btns">
                          ${
                            !isMaster
                              ? `<button type="button" class="btn btn-ghost btn-compact" data-action="room-set-master" data-room-id="${esc(room.id)}" data-member-id="${esc(m.id)}">${esc(copy.setMasterBtn || "Set Master")}</button>`
                              : ""
                          }
                          ${
                            m.sessionKey
                              ? `<button type="button" class="btn btn-ghost btn-compact" data-action="room-drilldown-session" data-session-key="${esc(m.sessionKey)}" data-device-id="${esc(m.deviceId || "")}">${esc(copy.drilldownBtn || "Open Chat")}</button>`
                              : ""
                          }
                          <button type="button" class="btn btn-ghost btn-compact" data-action="room-remove-member" data-room-id="${esc(room.id)}" data-member-id="${esc(m.id)}">${esc(copy.removeBtn || "Remove")}</button>
                        </span>
                      </div>
                    </div>
                  `;
                })
                .join("")
        }
      </div>
    </div>
  `;

  const triggersBody = `
    <div class="room-side-body">
      <div class="room-side-actions">
        <button type="button" class="btn btn-gold btn-compact room-side-act-btn" data-action="room-open-trigger-modal">
          <span>${esc(copy.newTriggerBtn || "+ New Rule")}</span>
        </button>
      </div>
      <div class="room-trigger-list">
        ${
          triggers.length === 0
            ? `<div class="empty-state"><div class="empty-title">${esc(copy.emptyTriggers || "No trigger rules")}</div></div>`
            : triggers
                .map(
                  (trg) => `
                    <div class="room-trigger-card${trg.enabled ? " is-enabled" : ""}" data-trigger-id="${esc(trg.id)}">
                      <div class="room-trigger-line1">
                        <span class="room-trigger-name" title="${esc(trg.name)}">${esc(trg.name)}</span>
                        <span class="room-trigger-type">${esc(triggerTypeLabel(trg.triggerType, copy))}</span>
                        <button
                          type="button"
                          class="room-switch-btn${trg.enabled ? " is-on" : ""}"
                          data-action="room-toggle-trigger"
                          data-room-id="${esc(room.id)}"
                          data-trigger-id="${esc(trg.id)}"
                          aria-pressed="${trg.enabled ? "true" : "false"}"
                        ><span class="room-switch-knob"></span></button>
                      </div>
                      <div class="room-trigger-line2">
                        <span class="room-trigger-meta">${esc(summarizeTriggerRule(trg))} · #${Number(trg.fireCount || 0)}</span>
                        <span class="room-trigger-ops">
                          ${
                            trg.triggerType === "schedule_probe"
                              ? `<button type="button" class="btn btn-ghost btn-compact" data-action="room-fire-trigger" data-room-id="${esc(room.id)}" data-trigger-id="${esc(trg.id)}">${esc(copy.testProbeBtn || "Probe")}</button>`
                              : ""
                          }
                          ${
                            !trg.builtinKey
                              ? `<button type="button" class="btn btn-ghost btn-compact" data-action="room-delete-trigger" data-room-id="${esc(room.id)}" data-trigger-id="${esc(trg.id)}">${esc(copy.deleteBtn || "Delete")}</button>`
                              : ""
                          }
                        </span>
                      </div>
                    </div>
                  `
                )
                .join("")
        }
      </div>
    </div>
  `;

  return `
    <div class="right-pane-head hg-hatch">
      <div class="right-tabs" role="tablist">
        <button type="button" class="right-tab-btn${activeTab === "nodes" ? " is-active" : ""}" data-action="room-set-right-tab" data-tab="nodes">
          ${icons.layers || ""}
          <span>${esc(copy.tabNodes || "Nodes & Roles")}</span>
        </button>
        <button type="button" class="right-tab-btn${activeTab === "triggers" ? " is-active" : ""}" data-action="room-set-right-tab" data-tab="triggers">
          ${icons.sparkles || ""}
          <span>${esc(copy.tabTriggers || "Triggers")}</span>
        </button>
      </div>
      <button type="button" class="btn btn-icon btn-compact" data-action="toggle-right-panel" aria-label="${esc(wbCopy.toolsClose || "Close")}">${icons.close || "×"}</button>
    </div>
    <div class="right-pane-body" data-rendered-tab="room-${esc(activeTab)}">
      ${activeTab === "triggers" ? triggersBody : nodesBody}
    </div>
  `;
}

export function renderRoomModalsMarkup({ state, copy = {}, icons = {} } = {}) {
  const modal = state.roomModal;
  if (!modal) return "";

  if (modal === "create-room") {
    return `
      <div class="modal-backdrop" data-action="close-modals">
        <div class="modal-card room-modal-card" data-stop-prop="1" role="dialog" aria-modal="true">
          <div class="modal-head hg-hatch">
            <div class="modal-head-left">
              <span class="modal-tag">[ ${esc(copy.createRoomTag || "ROOM // NEW")} ]</span>
              <h3 class="modal-title">${esc(copy.createRoomTitle || "New Collab Room")}</h3>
            </div>
            <button type="button" class="btn btn-icon btn-compact" data-action="close-modals">${icons.close || "×"}</button>
          </div>
          <form id="room-create-form" class="modal-form">
            <div class="modal-body">
              <div class="field-group">
                <label class="field-label" for="room-create-title">${esc(copy.roomTitleLabel || "Room Name")}</label>
                <input id="room-create-title" name="title" type="text" class="field-input" required placeholder="${esc(copy.roomTitlePlaceholder || "Release Squad")}" />
              </div>
              <div class="field-group">
                <label class="field-label" for="room-create-soft">${esc(copy.softLimitLabel || "Soft Arbitration Steps")}</label>
                <input id="room-create-soft" name="chainSoftLimit" type="number" min="2" max="49" value="10" class="field-input" />
              </div>
              <label class="toggle-filter">
                <input type="checkbox" name="orchestratorOnly" />
                <span>${esc(copy.orchestratorOnlyLabel || "Orchestrator Only")}</span>
              </label>
            </div>
            <div class="modal-foot">
              <button type="button" class="btn" data-action="close-modals">${esc(copy.cancelBtn || "Cancel")}</button>
              <button type="submit" class="btn btn-gold">${esc(copy.createBtn || "Create Room")}</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  if (modal === "templates") {
    const templates = Array.isArray(state.botTemplates) ? state.botTemplates : [];
    const engines = (Array.isArray(state.engines) ? state.engines : []).map((e) => e.engine).filter(Boolean);
    const engineOpts = Array.from(new Set(["auto", "codex", "claude", "antigravity", "dsh", "opencode", ...engines]));
    return `
      <div class="modal-backdrop" data-action="close-modals">
        <div class="modal-card room-modal-card room-modal-wide" data-stop-prop="1" role="dialog" aria-modal="true">
          <div class="modal-head hg-hatch">
            <div class="modal-head-left">
              <span class="modal-tag">[ ${esc(copy.templatesTag || "BOT // TEMPLATES")} ]</span>
              <h3 class="modal-title">${esc(copy.templatesTitle || "Bot Templates")}</h3>
            </div>
            <button type="button" class="btn btn-icon btn-compact" data-action="close-modals">${icons.close || "×"}</button>
          </div>
          <div class="modal-body">
            <div class="room-tpl-list">
              ${
                templates.length === 0
                  ? `<div class="combo-empty">${esc(copy.emptyTemplates || "No templates yet")}</div>`
                  : templates
                      .map(
                        (tpl) => `
                          <div class="room-tpl-row">
                            <span class="room-tpl-info">
                              <strong>${esc(tpl.name)}</strong>
                              <span class="room-fui-badge">${esc(tpl.engine)}${tpl.defaultModel ? ` · ${esc(tpl.defaultModel)}` : ""}</span>
                            </span>
                            <button type="button" class="btn btn-ghost btn-compact" data-action="room-delete-template" data-template-id="${esc(tpl.id)}">${esc(copy.deleteBtn || "Delete")}</button>
                          </div>
                        `
                      )
                      .join("")
              }
            </div>
            <form id="room-template-form" class="room-tpl-form">
              <div class="room-form-grid">
                <div class="field-group">
                  <label class="field-label" for="tpl-name">${esc(copy.templateNameLabel || "Template Name")}</label>
                  <input id="tpl-name" name="name" type="text" class="field-input" required />
                </div>
                <div class="field-group">
                  <label class="field-label" for="tpl-engine">${esc(copy.templateEngineLabel || "Engine")}</label>
                  <select id="tpl-engine" name="engine" class="field-input">
                    ${engineOpts.map((eng) => `<option value="${esc(eng)}">${esc(eng)}</option>`).join("")}
                  </select>
                </div>
                <div class="field-group">
                  <label class="field-label" for="tpl-model">${esc(copy.templateModelLabel || "Default Model")}</label>
                  <input id="tpl-model" name="defaultModel" type="text" class="field-input" />
                </div>
                <div class="field-group">
                  <label class="field-label" for="tpl-sandbox">${esc(copy.templateSandboxLabel || "Sandbox Root")}</label>
                  <input id="tpl-sandbox" name="sandboxRoot" type="text" class="field-input" value="${esc(state.allowedRoots?.[0] || "")}" />
                </div>
              </div>
              <div class="field-group">
                <label class="field-label" for="tpl-mounts">${esc(copy.templateMountsLabel || "Mount Boundaries (comma)")}</label>
                <input id="tpl-mounts" name="mountBoundaries" type="text" class="field-input" />
              </div>
              <div class="field-group">
                <label class="field-label" for="tpl-policy">${esc(copy.templatePolicyLabel || "POLICY.md")}</label>
                <textarea id="tpl-policy" name="policyMd" rows="2" class="field-input field-textarea"></textarea>
              </div>
              <div class="room-form-grid">
                <div class="field-group">
                  <label class="field-label" for="tpl-ack">${esc(copy.templateAckLabel || "POLICY_ACK Token")}</label>
                  <input id="tpl-ack" name="policyAckToken" type="text" class="field-input" />
                </div>
                <div class="field-group">
                  <label class="field-label" for="tpl-role">${esc(copy.templateRoleLabel || "Role Directive")}</label>
                  <input id="tpl-role" name="rolePrompt" type="text" class="field-input" />
                </div>
              </div>
            </form>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn" data-action="close-modals">${esc(copy.cancelBtn || "Cancel")}</button>
            <button type="submit" form="room-template-form" class="btn btn-gold">${esc(copy.addTemplateBtn || "Save Template")}</button>
          </div>
        </div>
      </div>
    `;
  }

  if (modal === "bind-member") {
    const sessions = Array.isArray(state.sessions) ? state.sessions.slice(0, 40) : [];
    const devices = [
      { id: state.hostDeviceId || state.deviceId || "local", label: state.serverName || "Local" },
      ...(Array.isArray(state.peersDevices) ? state.peersDevices.map((p) => ({ id: p.deviceId, label: p.alias || p.hostname || p.deviceId })) : []),
    ];
    return `
      <div class="modal-backdrop" data-action="close-modals">
        <div class="modal-card room-modal-card" data-stop-prop="1" role="dialog" aria-modal="true">
          <div class="modal-head hg-hatch">
            <div class="modal-head-left">
              <span class="modal-tag">[ ${esc(copy.bindModalTag || "NODE // BIND")} ]</span>
              <h3 class="modal-title">${esc(copy.bindModalTitle || "Bind Live Session")}</h3>
            </div>
            <button type="button" class="btn btn-icon btn-compact" data-action="close-modals">${icons.close || "×"}</button>
          </div>
          <form id="room-bind-member-form" class="modal-form">
            <div class="modal-body">
              <div class="field-group">
                <label class="field-label" for="bind-device">${esc(copy.deviceLabel || "Device")}</label>
                <select id="bind-device" name="deviceId" class="field-input">
                  ${devices.map((d) => `<option value="${esc(d.id)}">${esc(d.label)}</option>`).join("")}
                </select>
              </div>
              <div class="field-group">
                <label class="field-label" for="bind-session">${esc(copy.sessionLabel || "Live Session")}</label>
                <select id="bind-session" name="sessionKey" class="field-input">
                  ${sessions
                    .map((s) => `<option value="${esc(s.id)}">${esc(`[${s.engine}] ${(s.title || s.sessionId || s.id).slice(0, 48)}`)}</option>`)
                    .join("")}
                </select>
              </div>
              <div class="room-form-grid">
                <div class="field-group">
                  <label class="field-label" for="bind-alias">${esc(copy.aliasLabel || "Node Alias")}</label>
                  <input id="bind-alias" name="alias" type="text" class="field-input" required placeholder="worker-1" />
                </div>
                <div class="field-group">
                  <label class="field-label" for="bind-role">${esc(copy.roleLabel || "Role")}</label>
                  <select id="bind-role" name="role" class="field-input">
                    <option value="worker">${esc(copy.roleWorker || "Worker")}</option>
                    <option value="master">${esc(copy.roleMaster || "Master")}</option>
                    <option value="arbiter">${esc(copy.roleArbiter || "Arbiter")}</option>
                  </select>
                </div>
              </div>
            </div>
            <div class="modal-foot">
              <button type="button" class="btn" data-action="close-modals">${esc(copy.cancelBtn || "Cancel")}</button>
              <button type="submit" class="btn btn-gold">${esc(copy.bindConfirmBtn || "Bind Node")}</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  if (modal === "template-member") {
    const templates = Array.isArray(state.botTemplates) ? state.botTemplates : [];
    return `
      <div class="modal-backdrop" data-action="close-modals">
        <div class="modal-card room-modal-card" data-stop-prop="1" role="dialog" aria-modal="true">
          <div class="modal-head hg-hatch">
            <div class="modal-head-left">
              <span class="modal-tag">[ ${esc(copy.tplMemberTag || "NODE // TEMPLATE")} ]</span>
              <h3 class="modal-title">${esc(copy.tplMemberTitle || "New Node from Template")}</h3>
            </div>
            <button type="button" class="btn btn-icon btn-compact" data-action="close-modals">${icons.close || "×"}</button>
          </div>
          <form id="room-tpl-member-form" class="modal-form">
            <div class="modal-body">
              <div class="field-group">
                <label class="field-label" for="tpl-member-select">${esc(copy.selectTemplateLabel || "Template")}</label>
                <select id="tpl-member-select" name="templateId" class="field-input" required>
                  ${templates.map((t) => `<option value="${esc(t.id)}">${esc(`${t.name} (${t.engine})`)}</option>`).join("")}
                </select>
              </div>
              <div class="room-form-grid">
                <div class="field-group">
                  <label class="field-label" for="tpl-member-alias">${esc(copy.aliasLabel || "Node Alias")}</label>
                  <input id="tpl-member-alias" name="alias" type="text" class="field-input" placeholder="reviewer" />
                </div>
                <div class="field-group">
                  <label class="field-label" for="tpl-member-role">${esc(copy.roleLabel || "Role")}</label>
                  <select id="tpl-member-role" name="role" class="field-input">
                    <option value="worker">${esc(copy.roleWorker || "Worker")}</option>
                    <option value="master">${esc(copy.roleMaster || "Master")}</option>
                    <option value="arbiter">${esc(copy.roleArbiter || "Arbiter")}</option>
                  </select>
                </div>
              </div>
              <label class="toggle-filter">
                <input type="checkbox" name="instantiateNow" />
                <span>${esc(copy.instantiateNowLabel || "Start Session Now")}</span>
              </label>
            </div>
            <div class="modal-foot">
              <button type="button" class="btn" data-action="close-modals">${esc(copy.cancelBtn || "Cancel")}</button>
              <button type="submit" class="btn btn-gold" ${templates.length === 0 ? "disabled" : ""}>${esc(copy.tplConfirmBtn || "Create Node")}</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  if (modal === "create-trigger") {
    return `
      <div class="modal-backdrop" data-action="close-modals">
        <div class="modal-card room-modal-card" data-stop-prop="1" role="dialog" aria-modal="true">
          <div class="modal-head hg-hatch">
            <div class="modal-head-left">
              <span class="modal-tag">[ ${esc(copy.triggerModalTag || "TRIGGER // RULE")} ]</span>
              <h3 class="modal-title">${esc(copy.triggerModalTitle || "New Trigger Rule")}</h3>
            </div>
            <button type="button" class="btn btn-icon btn-compact" data-action="close-modals">${icons.close || "×"}</button>
          </div>
          <form id="room-trigger-form" class="modal-form">
            <div class="modal-body">
              <div class="field-group">
                <label class="field-label" for="trg-name">${esc(copy.triggerNameLabel || "Rule Name")}</label>
                <input id="trg-name" name="name" type="text" class="field-input" required />
              </div>
              <div class="field-group">
                <label class="field-label" for="trg-type">${esc(copy.triggerTypeLabel || "Trigger Source")}</label>
                <select id="trg-type" name="triggerType" class="field-input">
                  <option value="keyword_regex_slash">${esc(copy.typeKeyword || "Keyword/Slash")}</option>
                  <option value="mention_or_master">${esc(copy.typeMention || "@Mention")}</option>
                  <option value="task_lifecycle">${esc(copy.typeLifecycle || "Lifecycle")}</option>
                  <option value="schedule_probe">${esc(copy.typeSchedule || "Schedule Probe")}</option>
                  <option value="webhook">${esc(copy.typeWebhook || "Webhook")}</option>
                </select>
              </div>
              <div class="field-group">
                <label class="field-label" for="trg-cond">${esc(copy.triggerConfigLabel || "Match Condition")}</label>
                <input id="trg-cond" name="condition" type="text" class="field-input" placeholder="/deploy | keyword | git status -s | https://..." />
              </div>
              <div class="field-group">
                <label class="field-label" for="trg-target">${esc(copy.triggerTargetLabel || "Target Alias")}</label>
                <input id="trg-target" name="targetAlias" type="text" class="field-input" placeholder="master" />
              </div>
            </div>
            <div class="modal-foot">
              <button type="button" class="btn" data-action="close-modals">${esc(copy.cancelBtn || "Cancel")}</button>
              <button type="submit" class="btn btn-gold">${esc(copy.triggerSaveBtn || "Add Rule")}</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  return "";
}
