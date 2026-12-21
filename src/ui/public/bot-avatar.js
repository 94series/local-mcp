import {
  fluffy,
  glass,
  mountAvatar,
  renderAvatarSvg,
  validateAvatar,
} from "./bot-avatar-runtime.js";
import {
  BOT_AVATAR_GALLERY,
  BOT_AVATAR_MATERIALS,
  BOT_AVATAR_PALETTE,
  BOT_AVATAR_STATES,
  defaultColorForShape,
  getGalleryAvatarById,
  randomBotAvatar,
  seedBotAvatar,
} from "./bot-avatar-gallery.js";

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const LOCAL_AVATAR_PATH_RE = /^\/api\/ui\/bots\/avatars\/[a-f0-9]{16,64}\.(?:png|webp|jpg|jpeg)$/i;
const mountedHosts = new Map();
let cachedWebGL2 = null;

export {
  BOT_AVATAR_GALLERY,
  BOT_AVATAR_MATERIALS,
  BOT_AVATAR_PALETTE,
  BOT_AVATAR_STATES,
  getGalleryAvatarById,
  randomBotAvatar,
  seedBotAvatar,
};

export function supportsWebGL2() {
  if (cachedWebGL2 !== null) return cachedWebGL2;
  if (typeof document === "undefined") {
    cachedWebGL2 = false;
    return cachedWebGL2;
  }
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false });
    cachedWebGL2 = Boolean(gl);
  } catch {
    cachedWebGL2 = false;
  }
  return cachedWebGL2;
}

export function safeAvatarImageUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (LOCAL_AVATAR_PATH_RE.test(raw)) return raw;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}

export function resolveBotAvatarConfig(avatar, seedName = "Bot") {
  if (typeof avatar === "string") {
    const trimmed = avatar.trim();
    if (trimmed.startsWith("{")) {
      try {
        return resolveBotAvatarConfig(JSON.parse(trimmed), seedName);
      } catch {}
    }
    const imgUrl = safeAvatarImageUrl(trimmed);
    if (imgUrl) {
      return { kind: "image", url: imgUrl };
    }
    return seedBotAvatar(seedName);
  }
  if (avatar && typeof avatar === "object" && !Array.isArray(avatar)) {
    const defCandidate = avatar.kind === "open-bot-avatar" ? avatar.definition : avatar;
    const res = validateAvatar(defCandidate);
    if (res.ok) {
      const rawColor = String(avatar.color || "").trim();
      const color = HEX_COLOR_RE.test(rawColor) ? rawColor.toLowerCase() : defaultColorForShape(res.value.id, seedName);
      const rawMat = String(avatar.material || "flat").trim();
      const material = BOT_AVATAR_MATERIALS.includes(rawMat) ? rawMat : "flat";
      return {
        kind: "open-bot-avatar",
        definition: res.value,
        color,
        material,
      };
    }
  }
  return seedBotAvatar(seedName);
}

export function resolveAvatarStateFromRuntime({
  bot = null,
  runtime = null,
  session = null,
  member = null,
  pendingStatus = "",
  permissionReady = true,
} = {}) {
  const memStatus = String(member?.status || "").toLowerCase();
  const memPhase = String(member?.telemetry?.phase || "").toLowerCase();
  const sessStatus = String(session?.status || "").toLowerCase();
  const pending = String(pendingStatus || "").toLowerCase();
  const distillStatus = String(runtime?.state?.memoryDistill?.status || "").toLowerCase();
  const privacyPending = Boolean(runtime?.state?.memoryDistill?.privacyPending);

  if (
    bot?.enabled === false ||
    permissionReady === false ||
    memStatus === "error" ||
    memStatus === "tripped" ||
    memStatus === "killed" ||
    memStatus === "offline" ||
    sessStatus === "error" ||
    sessStatus === "failed" ||
    pending === "failed" ||
    pending === "cancelled"
  ) {
    return "blocked";
  }
  if (
    memStatus === "waiting" ||
    sessStatus === "waiting" ||
    sessStatus === "input_required" ||
    pending === "uncertain" ||
    privacyPending
  ) {
    return "waiting";
  }
  if (
    memPhase === "arbitrating" ||
    memStatus === "arbitrating" ||
    distillStatus === "running" ||
    sessStatus === "queued" ||
    pending === "thinking"
  ) {
    return "thinking";
  }
  if (
    memStatus === "running" ||
    memStatus === "working" ||
    sessStatus === "running" ||
    sessStatus === "busy" ||
    sessStatus === "working" ||
    pending === "running"
  ) {
    return "working";
  }
  if (
    memStatus === "done" ||
    memStatus === "completed" ||
    sessStatus === "done" ||
    sessStatus === "completed" ||
    pending === "completed"
  ) {
    return "done";
  }
  const serverState = String(bot?.avatarState || "").toLowerCase();
  if (BOT_AVATAR_STATES.includes(serverState)) {
    return serverState;
  }
  return "idle";
}

export function resolveBotStateLabel(avatarState, copy = {}) {
  const c = copy || {};
  const map = {
    idle: c.botStateIdle || "Idle",
    thinking: c.botStateThinking || "Thinking",
    working: c.botStateWorking || "Working",
    waiting: c.botStateWaiting || "Waiting",
    blocked: c.botStateBlocked || "Blocked",
    done: c.botStateDone || "Done",
  };
  return map[avatarState] || map.idle;
}

function resolveRenderMaterial(materialName) {
  if (materialName === "fluffy" && supportsWebGL2()) return fluffy;
  if (materialName === "glass" && supportsWebGL2()) return glass;
  return "flat";
}

function escAttr(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderBotAvatarMarkup({
  avatar = "",
  seedName = "Bot",
  state = "idle",
  size = 34,
  className = "",
  still = false,
  followPointer = false,
  showStateDot = false,
  copy = {},
} = {}) {
  const safeState = BOT_AVATAR_STATES.includes(state) ? state : "idle";
  const cfg = resolveBotAvatarConfig(avatar, seedName);
  const dotTitle = resolveBotStateLabel(safeState, copy);
  const dotHtml = showStateDot
    ? `<span class="oba-state-dot is-${escAttr(safeState)}" title="${escAttr(dotTitle)}" aria-hidden="true"></span>`
    : "";
  const extraClass = className ? ` ${escAttr(className)}` : "";
  if (cfg.kind === "image") {
    return `<span class="oba-avatar-shell is-image${extraClass}" data-oba-state="${escAttr(safeState)}" style="--oba-size:${Number(size) || 34}px"><img class="oba-avatar-img" src="${escAttr(cfg.url)}" alt="" loading="lazy" referrerpolicy="no-referrer" />${dotHtml}</span>`;
  }
  const svg = renderAvatarSvg(cfg.definition, {
    color: cfg.color,
    state: safeState,
    size: Number(size) || 34,
  });
  const payload = JSON.stringify({
    definition: cfg.definition,
    color: cfg.color,
    material: cfg.material || "flat",
  });
  return `<span class="oba-avatar-shell${extraClass}" data-oba-state="${escAttr(safeState)}" style="--oba-size:${Number(size) || 34}px"><span class="oba-avatar-host" data-oba-avatar="${escAttr(payload)}" data-oba-state="${escAttr(safeState)}" data-oba-size="${Number(size) || 34}" data-oba-still="${still ? "1" : "0"}" data-oba-follow="${followPointer ? "1" : "0"}">${svg}</span>${dotHtml}</span>`;
}

export function pruneDetachedBotAvatars() {
  for (const [host, rec] of mountedHosts.entries()) {
    if (!host.isConnected) {
      try {
        rec.instance?.destroy?.();
      } catch {}
      mountedHosts.delete(host);
    }
  }
}

export function syncBotAvatarHosts(rootEl) {
  if (typeof document === "undefined") return;
  pruneDetachedBotAvatars();
  const container = rootEl || document;
  const hosts = container.querySelectorAll?.("[data-oba-avatar]") || [];
  for (const host of hosts) {
    const raw = host.getAttribute("data-oba-avatar") || "";
    const state = host.getAttribute("data-oba-state") || "idle";
    const still = host.getAttribute("data-oba-still") === "1";
    const followPointer = host.getAttribute("data-oba-follow") === "1";
    if (!raw) continue;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    const validation = validateAvatar(parsed?.definition);
    if (!validation.ok) continue;
    const color = HEX_COLOR_RE.test(String(parsed.color || "")) ? parsed.color : defaultColorForShape(validation.value.id);
    const matName = BOT_AVATAR_MATERIALS.includes(parsed.material) ? parsed.material : "flat";
    const effectiveMatName = (matName === "fluffy" || matName === "glass") && !supportsWebGL2() ? "flat" : matName;
    if (still && effectiveMatName === "flat") {
      const existing = mountedHosts.get(host);
      if (existing) {
        try {
          existing.instance?.destroy?.();
        } catch {}
        mountedHosts.delete(host);
      }
      continue;
    }
    const sig = `${validation.value.id}|${validation.value.body.path}|${effectiveMatName}|${followPointer ? 1 : 0}|${still ? 1 : 0}`;
    const existing = mountedHosts.get(host);
    const resolvedMaterial = resolveRenderMaterial(effectiveMatName);
    if (existing && existing.sig === sig && host.firstChild) {
      if (existing.state !== state || existing.color !== color) {
        try {
          existing.instance.update({ state, color, material: resolvedMaterial });
          existing.state = state;
          existing.color = color;
        } catch {}
      }
      continue;
    }
    if (existing) {
      try {
        existing.instance?.destroy?.();
      } catch {}
      mountedHosts.delete(host);
    }
    host.innerHTML = "";
    try {
      const instance = mountAvatar(host, {
        definition: validation.value,
        color,
        material: resolvedMaterial,
        state: BOT_AVATAR_STATES.includes(state) ? state : "idle",
        followPointer,
        still,
        reducedMotion: "system",
        label: "",
      });
      mountedHosts.set(host, { instance, sig, state, color });
    } catch {}
  }
}

export function renderBotAvatarPickerMarkup({
  avatar = "",
  seedName = "Bot",
  urlValue = "",
  copy = {},
  escape: esc = escAttr,
  urlInputId = "bot-avatar-url",
  urlInputName = "avatar",
  urlMaxLength = 2048,
  showUrlInput = true,
  disabled = false,
} = {}) {
  const c = copy || {};
  const dis = disabled ? "disabled" : "";
  const cfg = resolveBotAvatarConfig(avatar, seedName);
  const customImageUrl = cfg.kind === "image" ? cfg.url : safeAvatarImageUrl(urlValue);
  const generatedCfg = cfg.kind === "open-bot-avatar" ? cfg : seedBotAvatar(seedName);
  const activeShapeId = generatedCfg.definition.id;
  const activeColor = generatedCfg.color;
  const activeMaterial = generatedCfg.material || "flat";
  const webgl2 = supportsWebGL2();
  const previewHtml = customImageUrl
    ? renderBotAvatarMarkup({ avatar: customImageUrl, seedName, state: "idle", size: 68, className: "is-picker-preview" })
    : renderBotAvatarMarkup({ avatar: generatedCfg, seedName, state: "idle", size: 68, className: "is-picker-preview", followPointer: true });

  const shapeButtons = BOT_AVATAR_GALLERY.map((shape) => {
    const selected = !customImageUrl && shape.id === activeShapeId;
    const thumbSvg = renderAvatarSvg(shape, { color: activeColor, size: 26, state: "idle" });
    return `<button type="button" class="oba-shape-btn${selected ? " is-selected" : ""}" data-action="bot-avatar-select-shape" data-shape-id="${esc(shape.id)}" title="${esc(shape.name)}" aria-label="${esc(shape.name)}" aria-pressed="${selected ? "true" : "false"}" ${dis}>${thumbSvg}</button>`;
  }).join("");

  const colorButtons = BOT_AVATAR_PALETTE.map((swatch) => {
    const selected = !customImageUrl && swatch.value.toLowerCase() === String(activeColor || "").toLowerCase();
    return `<button type="button" class="oba-color-btn${selected ? " is-selected" : ""}" data-action="bot-avatar-select-color" data-color="${esc(swatch.value)}" title="${esc(swatch.name)}" aria-label="${esc(swatch.name)}" aria-pressed="${selected ? "true" : "false"}" style="background:${esc(swatch.value)}" ${dis}></button>`;
  }).join("");

  const materialLabels = {
    flat: c.botAvatarMaterialFlat || "Flat",
    fluffy: c.botAvatarMaterialFluffy || "Fluffy",
    glass: c.botAvatarMaterialGlass || "Glass",
  };
  const materialButtons = BOT_AVATAR_MATERIALS.map((mat) => {
    const needsGl = mat === "fluffy" || mat === "glass";
    const matDisabled = Boolean(disabled || (needsGl && !webgl2) || customImageUrl);
    const selected = activeMaterial === mat;
    return `<button type="button" class="btn btn-compact oba-mat-btn${selected ? " is-selected" : ""}" data-action="bot-avatar-select-material" data-material="${esc(mat)}" aria-pressed="${selected ? "true" : "false"}" ${needsGl && !webgl2 ? `title="${esc(c.botAvatarWebglHint || "Fluffy/Glass require WebGL2")}"` : ""} ${matDisabled ? "disabled" : ""}>${esc(materialLabels[mat] || mat)}</button>`;
  }).join("");

  return `<div class="oba-picker" data-oba-picker="1">
    <input type="hidden" name="avatarConfig" value="${esc(JSON.stringify(generatedCfg))}" />
    <div class="oba-picker-top">
      <div class="oba-picker-preview">${previewHtml}</div>
      <div class="oba-picker-controls">
        <div class="oba-picker-actions">
          <button type="button" class="btn btn-compact" data-action="bot-avatar-shuffle" ${dis}>${esc(c.botAvatarShuffle || "Shuffle")}</button>
          <button type="button" class="btn btn-compact" data-action="bot-avatar-upload-trigger" ${dis}>${esc(c.botAvatarUpload || "Upload")}</button>
          <input type="file" class="oba-file-input" data-oba-file-input="1" accept="image/png,image/jpeg,image/webp" hidden ${dis} />
          ${customImageUrl ? `<button type="button" class="btn btn-ghost btn-compact" data-action="bot-avatar-reset-generated" ${dis}>${esc(c.botAvatarResetGenerated || "Use generated")}</button>` : ""}
        </div>
        <div class="oba-material-row">
          <span class="oba-sub-label">${esc(c.botAvatarMaterial || "Finish")}</span>
          <div class="oba-material-seg" role="group">${materialButtons}</div>
        </div>
        ${!webgl2 ? `<span class="field-hint">${esc(c.botAvatarWebglHint || "Fluffy/Glass require WebGL2")}</span>` : ""}
      </div>
    </div>
    <div class="oba-picker-section">
      <span class="oba-sub-label">${esc(c.botAvatarShape || "Shape")}</span>
      <div class="oba-shape-grid">${shapeButtons}</div>
    </div>
    <div class="oba-picker-section">
      <span class="oba-sub-label">${esc(c.botAvatarColor || "Color")}</span>
      <div class="oba-color-row">${colorButtons}</div>
    </div>
    ${showUrlInput ? `<div class="oba-picker-url"><label class="field-label" for="${esc(urlInputId)}">${esc(c.botAvatarUrlLabel || c.externalBotAvatar || "Image URL")}</label><input id="${esc(urlInputId)}" name="${esc(urlInputName)}" class="field-input" type="url" inputmode="url" placeholder="https://" maxlength="${Number(urlMaxLength) || 2048}" value="${esc(urlValue)}" autocomplete="off" ${dis} /></div>` : ""}
  </div>`;
}

export function getPresetTemplateSpecs(copy = {}) {
  const c = copy || {};
  return [
    {
      preset: "arbiter",
      name: c.tplPresetArbiterName || "Arbiter",
      desc: c.tplPresetArbiterDesc || "Review plans and gate merges",
      restrictedSandbox: true,
      role: "arbiter",
      avatar: { kind: "open-bot-avatar", definition: getGalleryAvatarById("shield") || seedBotAvatar("arbiter").definition, color: "#1f7cf2", material: "flat" },
      rolePrompt: "Review proposed changes, verify test and static check evidence, resolve conflicts, and gate merges strictly.",
    },
    {
      preset: "executor",
      name: c.tplPresetExecutorName || "Executor",
      desc: c.tplPresetExecutorDesc || "Implement code and deliver tasks",
      restrictedSandbox: false,
      role: "worker",
      avatar: { kind: "open-bot-avatar", definition: getGalleryAvatarById("rocket") || seedBotAvatar("executor").definition, color: "#ff6a1a", material: "flat" },
      rolePrompt: "Implement requested features and bug fixes cleanly in an isolated branch, keeping diffs minimal and well-tested.",
    },
    {
      preset: "verifier",
      name: c.tplPresetVerifierName || "Verifier",
      desc: c.tplPresetVerifierDesc || "Run tests and verify outcomes",
      restrictedSandbox: true,
      role: "worker",
      avatar: { kind: "open-bot-avatar", definition: getGalleryAvatarById("magnifier") || seedBotAvatar("verifier").definition, color: "#1fbf68", material: "flat" },
      rolePrompt: "Verify changes against acceptance criteria by running automated tests, static checks, and inspecting live UI output.",
    },
    {
      preset: "external",
      name: c.tplPresetExternalName || "External Bot",
      desc: c.tplPresetExternalDesc || "Connect remote webhook or poll",
      isExternal: true,
      avatar: { kind: "open-bot-avatar", definition: getGalleryAvatarById("cloud") || seedBotAvatar("external").definition, color: "#14b3a5", material: "flat" },
    },
  ];
}

export function renderTemplatePresetCardsMarkup({ copy = {}, escape: esc = escAttr, icons = {} } = {}) {
  const c = copy || {};
  const specs = getPresetTemplateSpecs(c);
  return `<div class="tpl-presets-wrap">
    <div class="tpl-presets-head">${esc(c.tplPresetsLabel || "Quick presets")}</div>
    <div class="tpl-presets-grid">
      ${specs
        .map((item) => {
          const action = item.isExternal ? "room-create-preset-external-bot" : "room-create-preset-template";
          const avatarHtml = renderBotAvatarMarkup({
            avatar: item.avatar,
            seedName: item.name,
            state: "idle",
            size: 32,
            still: true,
          });
          return `<button type="button" class="tpl-preset-card" data-action="${esc(action)}" data-preset="${esc(item.preset)}">
            ${avatarHtml}
            <span class="tpl-preset-body">
              <span class="tpl-preset-title">${esc(item.name)}</span>
              <span class="tpl-preset-desc">${esc(item.desc)}</span>
            </span>
            <span class="tpl-preset-plus" aria-hidden="true">${icons.plus || "+"}</span>
          </button>`;
        })
        .join("")}
    </div>
  </div>`;
}
