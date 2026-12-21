import {
  renderBotAvatarPickerMarkup,
  safeAvatarImageUrl,
  seedBotAvatar,
} from "./bot-avatar.js";

const ALLOWED_TRANSPORTS = new Set(["webhook", "email", "signal_poll"]);

export function externalBotAvatarUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch { return ""; }
}

export function externalBotCreateOutcome(response, now = Date.now()) {
  const data = response?.data;
  if (response?.ok && data?.ok === true && typeof data.bot?.botId === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(data.bot.botId) && typeof data.guide === "string" && data.guide &&
      Number.isSafeInteger(data.expiresAt) && data.expiresAt > now) {
    return { kind: "created", guide: data.guide, expiresAt: data.expiresAt };
  }
  return { kind: "uncertain" };
}

export function externalBotCapabilities(value) {
  if (!value?.ok || value.enabled !== true) return null;
  const transports = (Array.isArray(value.transports) ? value.transports : [])
    .filter((item) => item?.available === true && ALLOWED_TRANSPORTS.has(item.type));
  const tools = (Array.isArray(value.tools) ? value.tools : [])
    .filter((item) => typeof item?.name === "string" && /^[a-z0-9_]{1,80}$/.test(item.name));
  if (!transports.length) return null;
  const maxLength = Math.min(2048, Math.max(0, Number(value.avatar?.maxLength) || 0));
  return { transports, tools, avatar: { maxLength, schemes: Array.isArray(value.avatar?.schemes) ? value.avatar.schemes : [] } };
}

export function renderExternalBotCreate({
  copy: c,
  capabilities: caps,
  escape: esc,
  saving = false,
  name = "",
  avatar = null,
  avatarUrl = "",
  description = "",
  defaultCwd = "",
  projectOptions = [],
  soul = "",
  memory = "",
  advancedOpen = false,
}) {
  const disabled = saving ? "disabled" : "";
  const defaultName = name || c.externalBotExternal || "External Bot";
  const hasSignalPoll = caps.transports.some((item) => item.type === "signal_poll");
  const names = { webhook: c.externalBotWebhook, email: c.externalBotEmail, signal_poll: c.externalBotSignal };
  const transports = caps.transports.map((item, index) => {
    const isDefaultChecked = hasSignalPoll ? item.type === "signal_poll" : index === 0;
    return `<div class="field-group"><label><input type="checkbox" name="transport" value="${esc(item.type)}" ${isDefaultChecked ? "checked" : ""} ${disabled} /> ${esc(names[item.type] || item.type)}</label><label class="field-label" for="external-bot-order-${esc(item.type)}">${esc(c.externalBotPriority)}</label><input id="external-bot-order-${esc(item.type)}" name="priority:${esc(item.type)}" class="field-input" type="number" min="1" max="${caps.transports.length}" value="${index + 1}" ${disabled} />${item.type === "webhook" ? `<label class="field-label" for="external-bot-webhook">${esc(c.externalBotWebhookUrl)}</label><input id="external-bot-webhook" name="webhookUrl" class="field-input" type="text" inputmode="url" autocomplete="off" ${disabled} /><label class="field-label" for="external-bot-bearer">${esc(c.externalBotBearer)}</label><input id="external-bot-bearer" name="bearer" class="field-input" type="password" autocomplete="off" ${disabled} /><span class="field-hint">${esc(c.externalBotBearerHint)}</span>` : item.type === "email" ? `<label class="field-label" for="external-bot-email">${esc(c.externalBotEmailAddress)}</label><input id="external-bot-email" name="email" class="field-input" type="text" inputmode="email" autocomplete="off" ${disabled} />` : ""}</div>`;
  }).join("");
  const tools = caps.tools.map((item) => `<label class="field-group"><span><input type="checkbox" name="tool" value="${esc(item.name)}" ${item.defaultEnabled ? "checked" : ""} ${disabled} /> ${esc(item.name)}</span></label>`).join("");
  const allowUrlInput = Boolean(caps.avatar.maxLength && caps.avatar.schemes.some((value) => String(value).replace(/:$/, "").toLowerCase() === "https"));
  const pickerHtml = renderBotAvatarPickerMarkup({
    avatar: avatar || seedBotAvatar(defaultName),
    seedName: defaultName,
    urlValue: avatarUrl,
    copy: c,
    escape: esc,
    urlInputId: "external-bot-avatar",
    urlInputName: "avatar",
    urlMaxLength: caps.avatar.maxLength || 2048,
    showUrlInput: allowUrlInput,
    disabled: saving,
  });
  const cwdList = Array.isArray(projectOptions) ? projectOptions.filter((item) => item?.path) : [];
  const hasDefaultCwd = defaultCwd && cwdList.some((item) => item.path === defaultCwd);
  const cwdSelectHtml = `<div class="field-group"><label class="field-label" for="external-bot-cwd">${esc(c.botCwd || "Working Directory")}</label><select id="external-bot-cwd" name="defaultCwd" class="field-input" ${disabled}><option value="">${esc(c.botCwdAuto || "Default directory")}</option>${defaultCwd && !hasDefaultCwd ? `<option value="${esc(defaultCwd)}" selected>${esc(defaultCwd)}</option>` : ""}${cwdList.map((item) => `<option value="${esc(item.path)}"${item.path === defaultCwd ? " selected" : ""}>${esc(item.name || item.path)}${item.sub && item.sub !== item.name ? ` (${esc(item.sub)})` : ""}</option>`).join("")}</select></div>`;
  return `<form id="external-bot-create-form" class="modal-form"><div class="modal-body"><fieldset style="border:0;padding:0;margin:0;min-width:0" ${disabled}>
    <div class="field-group"><label class="field-label" for="external-bot-name">${esc(c.botName)}</label><input id="external-bot-name" name="name" class="field-input" value="${esc(defaultName)}" maxlength="100" required /></div>
    <div class="field-group"><span class="field-label">${esc(c.externalBotAvatar)}</span>${pickerHtml}</div>
    <div class="field-group"><span class="field-label">${esc(c.externalBotRuntime)}</span><span>${esc(c.externalBotExternal)}</span></div>
    ${cwdSelectHtml}
    <div class="field-group"><label class="field-label" for="external-bot-soul">${esc(c.botSoul || "SOUL.md")}</label><textarea id="external-bot-soul" name="soul" class="field-input field-textarea" rows="2" maxlength="64000">${esc(soul)}</textarea></div>
    <div class="field-group"><label class="field-label" for="external-bot-memory">${esc(c.botMemory || "MEMORY.md")}</label><textarea id="external-bot-memory" name="memory" class="field-input field-textarea" rows="2" maxlength="8000">${esc(memory)}</textarea></div>
    <details id="external-bot-advanced" class="external-bot-advanced"${advancedOpen ? " open" : ""}>
      <summary class="external-bot-advanced-summary">${esc(c.externalBotAdvanced || "Advanced settings")}</summary>
      <div class="external-bot-advanced-body">
        <div class="field-group"><label class="field-label" for="external-bot-description">${esc(c.externalBotDescription)}</label><textarea id="external-bot-description" name="description" class="field-input field-textarea" rows="2" maxlength="1000">${esc(description)}</textarea></div>
        <fieldset class="external-bot-fields"><legend>${esc(c.externalBotAdapters)}</legend>${transports}</fieldset>
        <fieldset class="external-bot-fields"><legend>${esc(c.externalBotTools)}</legend>${tools}</fieldset>
      </div>
    </details>
    </fieldset></div><div class="modal-foot"><button type="button" class="btn" data-action="close-modals" ${disabled}>${esc(c.cancelBtn)}</button><button type="submit" class="btn btn-gold" ${disabled}>${esc(c.externalBotCreate)}</button></div></form>`;
}

export function externalBotCreatePayload(form, caps, requestId) {
  const fd = new FormData(form);
  const name = String(fd.get("name") || "").trim();
  if (!name || name.length > 100) throw new Error("name");
  const avatarInput = String(fd.get("avatar") || "").trim();
  const description = String(fd.get("description") || "").trim();
  const defaultCwd = String(fd.get("defaultCwd") || "").trim();
  const soul = String(fd.get("soul") || "");
  const memory = String(fd.get("memory") || "");
  if (description.length > 1000 || avatarInput.length > caps.avatar.maxLength || defaultCwd.length > 1024 || soul.length > 64000 || memory.length > 8000) throw new Error("profile");
  let avatar = "";
  if (avatarInput) {
    const localUrl = safeAvatarImageUrl(avatarInput);
    if (localUrl && localUrl.startsWith("/api/ui/bots/avatars/")) {
      avatar = localUrl;
    } else {
      let url;
      try { url = new URL(avatarInput); } catch { throw new Error("avatar"); }
      const schemes = caps.avatar.schemes.map((item) => String(item).replace(/:$/, "").toLowerCase());
      if (url.protocol !== "https:" || !schemes.includes("https") || url.username || url.password) throw new Error("avatar");
      avatar = url.href;
    }
  } else {
    const rawConfig = String(fd.get("avatarConfig") || "").trim();
    if (rawConfig) {
      try {
        const parsed = JSON.parse(rawConfig);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) avatar = parsed;
      } catch { throw new Error("avatar"); }
    }
  }
  const selected = new Set(fd.getAll("transport").map(String));
  const chosen = caps.transports.filter((item) => selected.has(item.type)).map((item) => ({ ...item, priority: Number(fd.get(`priority:${item.type}`)) }));
  if (chosen.some((item) => !Number.isInteger(item.priority) || item.priority < 1 || item.priority > caps.transports.length) || new Set(chosen.map((item) => item.priority)).size !== chosen.length) throw new Error("priority");
  const transports = chosen.sort((a, b) => a.priority - b.priority).map((item) => {
    if (item.type === "webhook") return { type: item.type, url: String(fd.get("webhookUrl") || "").trim(), bearer: String(fd.get("bearer") || "") };
    if (item.type === "email") return { type: item.type, address: String(fd.get("email") || "").trim() };
    return { type: item.type };
  });
  if (!transports.length || transports.some((item) => (item.type === "webhook" && (!item.url || !item.bearer)) || (item.type === "email" && !item.address))) throw new Error("transport");
  for (const item of transports) {
    if (item.type !== "webhook") continue;
    let url;
    try { url = new URL(item.url); } catch { throw new Error("transport"); }
    if (url.protocol !== "https:" || url.username || url.password || /[\r\n]/.test(item.bearer)) throw new Error("transport");
  }
  const selectedTools = new Set(fd.getAll("tool").map(String));
  const tools = caps.tools.filter((item) => selectedTools.has(item.name)).map((item) => item.name);
  return {
    requestId,
    name,
    avatar,
    description,
    ...(defaultCwd ? { defaultCwd } : {}),
    ...(soul ? { soul } : {}),
    ...(memory ? { memory } : {}),
    permissions: { tools },
    transports,
  };
}
