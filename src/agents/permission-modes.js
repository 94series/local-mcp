/**
 * Single Source of Truth for agent permission / approval modes across native providers and ACP engines.
 */

export const ACP_POLICY_MODE_IDS = Object.freeze(["prompt_all", "balanced", "auto_approve", "strict_deny"]);

export const ACP_POLICY_PERM_OPTIONS = Object.freeze([
  Object.freeze({ id: "prompt_all", labelKey: "agPermRequestReview", label: "Request Review" }),
  Object.freeze({ id: "balanced", labelKey: "permModeDefault", label: "Default" }),
  Object.freeze({ id: "auto_approve", labelKey: "permModeBypass", label: "Full Auto" }),
  Object.freeze({ id: "strict_deny", labelKey: "permModeStrictDeny", label: "Strict" }),
]);

export const ENGINE_PERMISSION_SPECS = Object.freeze({
  antigravity: Object.freeze({
    engine: "antigravity",
    defaultMode: "default",
    allowed: Object.freeze(["request_review", "default", "auto", "turbo"]),
    options: Object.freeze([
      Object.freeze({ id: "request_review", labelKey: "agPermRequestReview", label: "Request Review" }),
      Object.freeze({ id: "default", labelKey: "agPermDefault", label: "Default" }),
      Object.freeze({ id: "auto", labelKey: "agPermAuto", label: "Auto" }),
      Object.freeze({ id: "turbo", labelKey: "agPermTurbo", label: "Turbo" }),
    ]),
  }),
  claude: Object.freeze({
    engine: "claude",
    defaultMode: "default",
    allowed: Object.freeze(["default", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"]),
    options: Object.freeze([
      Object.freeze({ id: "default", labelKey: "permModeDefault", label: "Default" }),
      Object.freeze({ id: "acceptEdits", labelKey: "permModeAcceptEdits", label: "Auto Edit" }),
      Object.freeze({ id: "plan", labelKey: "permModePlan", label: "Plan" }),
      Object.freeze({ id: "auto", labelKey: "agPermAuto", label: "Auto" }),
      Object.freeze({ id: "bypassPermissions", labelKey: "permModeBypass", label: "Full Auto" }),
    ]),
  }),
  codex: Object.freeze({
    engine: "codex",
    defaultMode: "on-request",
    allowed: Object.freeze(["untrusted", "on-request", "on-failure", "never"]),
    options: Object.freeze([
      Object.freeze({ id: "untrusted", labelKey: "permModeUntrusted", label: "Suggest" }),
      Object.freeze({ id: "on-request", labelKey: "permModeOnRequest", label: "On Request" }),
      Object.freeze({ id: "on-failure", labelKey: "permModeOnFailure", label: "Auto Edit" }),
      Object.freeze({ id: "never", labelKey: "permModeNever", label: "Full Auto" }),
    ]),
  }),
  gemini: Object.freeze({
    engine: "gemini",
    defaultMode: "default",
    allowed: Object.freeze(["default", "auto_edit", "yolo"]),
    options: Object.freeze([
      Object.freeze({ id: "default", labelKey: "permModeDefault", label: "Default" }),
      Object.freeze({ id: "auto_edit", labelKey: "permModeAcceptEdits", label: "Auto Edit" }),
      Object.freeze({ id: "yolo", labelKey: "permModeBypass", label: "YOLO" }),
    ]),
  }),
  dsh: Object.freeze({
    engine: "dsh",
    defaultMode: "workspace-write",
    allowed: Object.freeze(["read-only", "workspace-write", "workspace-write-auto", "danger-full-access"]),
    options: Object.freeze([
      Object.freeze({ id: "read-only", labelKey: "permModeReadOnly", label: "Read Only" }),
      Object.freeze({ id: "workspace-write", labelKey: "permModeWorkspaceWrite", label: "Workspace" }),
      Object.freeze({ id: "workspace-write-auto", labelKey: "permModeAcceptEdits", label: "Auto Edit" }),
      Object.freeze({ id: "danger-full-access", labelKey: "permModeBypass", label: "Full Auto" }),
    ]),
  }),
  workbuddy: Object.freeze({
    engine: "workbuddy",
    defaultMode: "default",
    allowed: Object.freeze(["default", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"]),
    options: Object.freeze([
      Object.freeze({ id: "default", labelKey: "permModeDefault", label: "Default" }),
      Object.freeze({ id: "acceptEdits", labelKey: "permModeAcceptEdits", label: "Auto Edit" }),
      Object.freeze({ id: "plan", labelKey: "permModePlan", label: "Plan" }),
      Object.freeze({ id: "auto", labelKey: "agPermAuto", label: "Auto" }),
      Object.freeze({ id: "bypassPermissions", labelKey: "permModeBypass", label: "Full Auto" }),
    ]),
  }),
  zcode: Object.freeze({
    engine: "zcode",
    defaultMode: "build",
    allowed: Object.freeze(["guarded", "plan", "edit", "build", "yolo"]),
    options: Object.freeze([
      Object.freeze({ id: "guarded", labelKey: "permModeGuarded", label: "Guarded" }),
      Object.freeze({ id: "plan", labelKey: "permModePlan", label: "Plan" }),
      Object.freeze({ id: "edit", labelKey: "permModeAcceptEdits", label: "Auto Edit" }),
      Object.freeze({ id: "build", labelKey: "permModeBuild", label: "Build" }),
      Object.freeze({ id: "yolo", labelKey: "permModeBypass", label: "Full Auto" }),
    ]),
  }),
  opencode: Object.freeze({
    engine: "opencode",
    defaultMode: "default",
    allowed: Object.freeze(["default", "plan", "auto"]),
    options: Object.freeze([
      Object.freeze({ id: "default", labelKey: "permModeDefault", label: "Default" }),
      Object.freeze({ id: "plan", labelKey: "permModePlan", label: "Plan" }),
      Object.freeze({ id: "auto", labelKey: "permModeBypass", label: "Full Auto" }),
    ]),
  }),
  mimo: Object.freeze({
    engine: "mimo",
    defaultMode: "default",
    allowed: Object.freeze(["default", "plan", "auto"]),
    options: Object.freeze([
      Object.freeze({ id: "default", labelKey: "permModeDefault", label: "Default" }),
      Object.freeze({ id: "plan", labelKey: "permModePlan", label: "Plan" }),
      Object.freeze({ id: "auto", labelKey: "permModeBypass", label: "Full Auto" }),
    ]),
  }),
  pi: Object.freeze({
    engine: "pi",
    defaultMode: "default",
    allowed: Object.freeze(["read-only", "default", "auto"]),
    options: Object.freeze([
      Object.freeze({ id: "read-only", labelKey: "permModeReadOnly", label: "Read Only" }),
      Object.freeze({ id: "default", labelKey: "permModeDefault", label: "Default" }),
      Object.freeze({ id: "auto", labelKey: "permModeBypass", label: "Full Auto" }),
    ]),
  }),
  cursor: Object.freeze({
    engine: "cursor",
    defaultMode: "default",
    allowed: Object.freeze(["ask", "plan", "default", "yolo"]),
    options: Object.freeze([
      Object.freeze({ id: "ask", labelKey: "permModeReadOnly", label: "Read Only" }),
      Object.freeze({ id: "plan", labelKey: "permModePlan", label: "Plan" }),
      Object.freeze({ id: "default", labelKey: "permModeDefault", label: "Default" }),
      Object.freeze({ id: "yolo", labelKey: "permModeBypass", label: "Full Auto" }),
    ]),
  }),
  doubao: Object.freeze({
    engine: "doubao",
    defaultMode: "ask_risky",
    allowed: Object.freeze(["ask_always", "ask_risky", "always_allow", "bypass"]),
    options: Object.freeze([
      Object.freeze({ id: "ask_always", labelKey: "agPermRequestReview", label: "Request Review" }),
      Object.freeze({ id: "ask_risky", labelKey: "permModeDefault", label: "Default" }),
      Object.freeze({ id: "always_allow", labelKey: "agPermAuto", label: "Auto" }),
      Object.freeze({ id: "bypass", labelKey: "permModeBypass", label: "Full Auto" }),
    ]),
  }),
});

export function isAcpPolicyMode(mode = "") {
  return ACP_POLICY_MODE_IDS.includes(String(mode || "").trim());
}

export function normalizeAcpPolicyMode(mode = "") {
  const clean = String(mode || "").trim();
  if (isAcpPolicyMode(clean)) return clean;
  if (clean === "default") return "balanced";
  return "";
}

export function resolveClaudePermissionMode(mode = "") {
  const clean = String(mode || "").trim();
  return ENGINE_PERMISSION_SPECS.claude.allowed.includes(clean) ? clean : "";
}

export function resolveCodexApprovalPolicy(mode = "") {
  const clean = String(mode || "").trim();
  return ENGINE_PERMISSION_SPECS.codex.allowed.includes(clean) ? clean : "";
}

export function resolveDshPermissionArgs(mode = "") {
  const clean = String(mode || "").trim();
  if (clean === "read-only") return ["--permission-mode", "read-only", "--approval-policy", "ask"];
  if (clean === "workspace-write") return ["--permission-mode", "workspace-write", "--approval-policy", "ask"];
  if (clean === "workspace-write-auto") return ["--permission-mode", "workspace-write", "--approval-policy", "never"];
  if (clean === "danger-full-access") return ["--permission-mode", "danger-full-access", "--approval-policy", "never"];
  return [];
}

export function resolveWorkBuddyPermissionMode(mode = "") {
  const clean = String(mode || "").trim();
  return ENGINE_PERMISSION_SPECS.workbuddy.allowed.includes(clean) ? clean : "";
}

export function resolveZCodePermissionMode(mode = "") {
  const clean = String(mode || "").trim();
  return ENGINE_PERMISSION_SPECS.zcode.allowed.includes(clean) ? clean : "";
}

export function resolveOpenCodePermissionMode(mode = "") {
  const clean = String(mode || "").trim();
  return ENGINE_PERMISSION_SPECS.opencode.allowed.includes(clean) ? clean : "";
}

export function resolveMiMoPermissionMode(mode = "") {
  const clean = String(mode || "").trim();
  return ENGINE_PERMISSION_SPECS.mimo.allowed.includes(clean) ? clean : "";
}

export function resolvePiPermissionMode(mode = "") {
  const clean = String(mode || "").trim();
  return ENGINE_PERMISSION_SPECS.pi.allowed.includes(clean) ? clean : "";
}

export function resolveCursorPermissionArgs(mode = "") {
  const clean = String(mode || "").trim();
  if (clean === "ask") return ["--mode", "ask"];
  if (clean === "plan") return ["--mode", "plan"];
  if (clean === "yolo") return ["--force"];
  return [];
}

export function resolveDoubaoPermissionArgs(mode = "") {
  const clean = String(mode || "").trim().toLowerCase();
  if (clean === "ask_always" || clean === "default") return ["--permission-mode", "ask_always"];
  if (clean === "ask_risky" || clean === "auto") return ["--permission-mode", "ask_risky"];
  if (clean === "always_allow") return ["--permission-mode", "always_allow"];
  if (clean === "bypass" || clean === "yolo" || clean === "bypass_permissions" || clean === "dangerously-bypass") {
    return ["--dangerously-bypass-approvals-and-sandbox"];
  }
  return [];
}

export function resolveAcpDispatchModeAndPolicy({ engine = "", mode = "", profile = "" } = {}) {
  const cleanEngine = String(engine || "").trim().toLowerCase();
  const cleanMode = String(mode || "").trim();
  const cleanProfile = String(profile || "").trim();
  const profilePolicy = cleanProfile && cleanProfile !== "acp" ? normalizeAcpPolicyMode(cleanProfile) || cleanProfile : "";

  if (isAcpPolicyMode(cleanMode)) {
    return { modeId: "", policyMode: cleanMode };
  }
  if (cleanEngine === "antigravity") {
    const low = cleanMode.toLowerCase();
    if (low === "turbo") {
      return { modeId: "default", policyMode: "auto_approve" };
    }
    if (low === "request_review") {
      return { modeId: "default", policyMode: "prompt_all" };
    }
    if (low === "auto") {
      return { modeId: "auto", policyMode: profilePolicy || "balanced" };
    }
    if (low === "default") {
      return { modeId: "default", policyMode: profilePolicy || "balanced" };
    }
  }
  if (cleanEngine === "cursor") {
    if (cleanMode === "yolo") return { modeId: "", policyMode: "auto_approve" };
    if (cleanMode === "default") return { modeId: "", policyMode: profilePolicy || "balanced" };
  }
  if (cleanEngine === "doubao") {
    const low = cleanMode.toLowerCase();
    if (low === "ask_always" || low === "default") {
      return { modeId: "default", policyMode: profilePolicy || "prompt_all" };
    }
    if (low === "ask_risky" || low === "auto") {
      return { modeId: "auto", policyMode: profilePolicy || "balanced" };
    }
    if (low === "plan") {
      return { modeId: "plan", policyMode: profilePolicy || "balanced" };
    }
    if (low === "always_allow" || low === "bypass" || low === "yolo" || low === "bypass_permissions") {
      return { modeId: "bypass_permissions", policyMode: "auto_approve" };
    }
  }
  return {
    modeId: cleanMode,
    policyMode: profilePolicy || "balanced",
  };
}

export function getEnginePermissionSpec(engine = "", { acpCapable = false } = {}) {
  const clean = String(engine || "").trim().toLowerCase();
  if (!clean) return null;
  if (ENGINE_PERMISSION_SPECS[clean]) {
    return { ...ENGINE_PERMISSION_SPECS[clean], kind: "native" };
  }
  if (acpCapable) {
    return {
      engine: clean,
      defaultMode: "balanced",
      allowed: ACP_POLICY_MODE_IDS,
      options: ACP_POLICY_PERM_OPTIONS,
      kind: "acp_policy",
    };
  }
  return null;
}

export function buildInitialEnginePermissionModes() {
  const map = new Map();
  for (const [eng, spec] of Object.entries(ENGINE_PERMISSION_SPECS)) {
    if (eng === "antigravity") continue;
    map.set(eng, spec.defaultMode);
  }
  return map;
}
