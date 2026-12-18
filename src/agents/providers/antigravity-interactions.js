import { sanitizeSensitiveText } from "../store.js";
import { isDaemonToolArg } from "./antigravity-transcript.js";

export const ANTIGRAVITY_PERMISSION_PRESETS = Object.freeze([
  { id: "request_review", enumValue: "AGENT_PERMISSION_PRESET_REQUEST_REVIEW" },
  { id: "default", enumValue: "AGENT_PERMISSION_PRESET_DEFAULT" },
  { id: "auto", enumValue: "AGENT_PERMISSION_PRESET_AUTO" },
  { id: "turbo", enumValue: "AGENT_PERMISSION_PRESET_TURBO" },
]);

const PRESET_BY_ID = new Map(ANTIGRAVITY_PERMISSION_PRESETS.map((p) => [p.id, p.enumValue]));
const PRESET_BY_ENUM = new Map(ANTIGRAVITY_PERMISSION_PRESETS.map((p) => [p.enumValue, p.id]));

export function normalizeAntigravityPresetFromEnum(raw) {
  const clean = String(raw || "").trim();
  if (!clean) return "";
  if (PRESET_BY_ENUM.has(clean)) return PRESET_BY_ENUM.get(clean);
  const low = clean.toLowerCase();
  if (PRESET_BY_ID.has(low)) return low;
  if (low.includes("request_review")) return "request_review";
  if (low.includes("turbo")) return "turbo";
  if (low.includes("auto")) return "auto";
  if (low.includes("default") || low.includes("legacy")) return "default";
  return "";
}

export function resolveAntigravityPresetToEnum(raw) {
  const clean = String(raw || "").trim();
  if (!clean) return "";
  if (PRESET_BY_ENUM.has(clean)) return clean;
  const low = clean.toLowerCase();
  return PRESET_BY_ID.get(low) || "";
}

function parseJsonSafe(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function buildPermissionOptions(persistScope = "PERMISSION_SCOPE_GLOBAL") {
  return [
    {
      optionId: "allow_once",
      kind: "allow_once",
      scope: "PERMISSION_SCOPE_ONCE",
      allow: true,
      labelKey: "agAllowOnce",
      name: "Yes, allow this time",
    },
    {
      optionId: "allow_conversation",
      kind: "allow_always",
      scope: "PERMISSION_SCOPE_CONVERSATION",
      allow: true,
      labelKey: "agAllowConversation",
      name: "Yes, and always allow in this conversation",
    },
    {
      optionId: "allow_always",
      kind: "allow_always",
      scope: persistScope,
      allow: true,
      labelKey: "agAllowAlways",
      name: "Yes, and always allow",
    },
    {
      optionId: "deny",
      kind: "reject_once",
      scope: "PERMISSION_SCOPE_ONCE",
      allow: false,
      labelKey: "agDeny",
      name: "No",
    },
  ];
}

function buildConfirmOptions() {
  return [
    {
      optionId: "allow_once",
      kind: "allow_once",
      allow: true,
      labelKey: "permissionAllowOnce",
      name: "Allow Once",
    },
    {
      optionId: "deny",
      kind: "reject_once",
      allow: false,
      labelKey: "permissionRejectOnce",
      name: "Reject",
    },
  ];
}

function formatPermissionTitle(action, actionDescription, target) {
  const cleanAction = String(action || "").trim().toLowerCase();
  if (cleanAction === "read_file" || cleanAction === "view_file") {
    return "Allow read access to this path?";
  }
  if (cleanAction === "write_file" || cleanAction === "edit_file" || cleanAction === "write_to_file") {
    return "Allow write access to this path?";
  }
  if (cleanAction === "run_command" || cleanAction === "execute_command") {
    return "Allow running this command?";
  }
  if (actionDescription) return actionDescription;
  if (cleanAction) return `Allow ${cleanAction}?`;
  return target ? "Allow this operation?" : "Permission Request";
}

function collectLiveAsyncWorkFromSteps(steps, stepOffset) {
  if (!Array.isArray(steps) || steps.length === 0) {
    return { activeBackgroundTasks: [], pendingSubagentIds: [] };
  }
  let turnStartIdx = 0;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const stType = String(steps[i]?.type || "").trim().toUpperCase();
    if (stType === "CORTEX_STEP_TYPE_USER_INPUT") {
      turnStartIdx = i;
      break;
    }
  }
  const activeBackgroundTasks = [];
  const pendingSubagents = new Set();
  for (let i = turnStartIdx; i < steps.length; i += 1) {
    const st = steps[i];
    if (!st || typeof st !== "object") continue;
    const stStatus = String(st.status || "").trim().toUpperCase();
    const stType = String(st.type || "").trim().toUpperCase();
    const toolCall = st.metadata?.toolCall && typeof st.metadata.toolCall === "object" ? st.metadata.toolCall : null;
    const toolName = String(toolCall?.name || "").trim().toLowerCase();
    const toolArgs = parseJsonSafe(toolCall?.argumentsJson);

    if (stStatus === "CORTEX_STEP_STATUS_RUNNING") {
      const hasTaskDetails = Boolean(st.taskDetails && typeof st.taskDetails === "object");
      const isAsyncToolStep =
        hasTaskDetails ||
        stType === "CORTEX_STEP_TYPE_RUN_COMMAND" ||
        toolName === "run_command" ||
        toolName === "schedule" ||
        toolName === "run_workflow";
      const isDaemon =
        st.taskDetails?.isDaemon === true ||
        isDaemonToolArg(toolArgs.IsDaemon ?? toolArgs.isDaemon);
      if (isAsyncToolStep && !isDaemon) {
        activeBackgroundTasks.push({
          stepIndex: stepOffset + i,
          taskId: String(st.taskDetails?.id || "").trim(),
          title: sanitizeSensitiveText(String(st.taskDetails?.title || toolName || "background_task")).trim(),
          type: stType,
        });
      }
    }

    if (stType === "CORTEX_STEP_TYPE_INVOKE_SUBAGENT" || toolName === "invoke_subagent") {
      const results = Array.isArray(st.invokeSubagent?.results) ? st.invokeSubagent.results : [];
      for (const r of results) {
        const subId = String(r?.conversationId || "").trim();
        if (subId) pendingSubagents.add(subId);
      }
    } else if (toolName === "manage_subagents") {
      const action = String(toolArgs.Action || toolArgs.action || "").trim().toLowerCase();
      if (action === "kill_all") {
        pendingSubagents.clear();
      } else if (action === "kill") {
        const ids = Array.isArray(toolArgs.ConversationIds || toolArgs.conversationIds)
          ? toolArgs.ConversationIds || toolArgs.conversationIds
          : [];
        for (const id of ids) {
          pendingSubagents.delete(String(id || "").trim());
        }
      }
    } else if (stType === "CORTEX_STEP_TYPE_SYSTEM_MESSAGE") {
      const rawSys = st.systemMessage && typeof st.systemMessage === "object" ? JSON.stringify(st.systemMessage) : "";
      if (/All your subagents|Interrupted subagents/i.test(rawSys)) {
        pendingSubagents.clear();
      } else if (rawSys && pendingSubagents.size > 0) {
        for (const subId of Array.from(pendingSubagents)) {
          if (rawSys.includes(subId)) {
            pendingSubagents.delete(subId);
          }
        }
      }
    }
  }
  return {
    activeBackgroundTasks,
    pendingSubagentIds: Array.from(pendingSubagents),
  };
}

export function extractAntigravityLiveInteraction(trajectoryRes, sessionId = "", stepOffset = 0) {
  const runStatus = String(trajectoryRes?.status || "").trim();
  const trajectory = trajectoryRes?.trajectory && typeof trajectoryRes.trajectory === "object"
    ? trajectoryRes.trajectory
    : {};
  const trajectoryId = String(trajectory.trajectoryId || "").trim();
  const steps = Array.isArray(trajectory.steps) ? trajectory.steps : [];

  const isTerminalRunStatus =
    !/WAITING|RUNNING|IN_PROGRESS/i.test(runStatus) &&
    /IDLE|COMPLETED|DONE|CANCEL/i.test(runStatus);

  let waitingStep = null;
  let waitingIndex = -1;
  if (!isTerminalRunStatus) {
    for (let i = 0; i < steps.length; i += 1) {
      const st = steps[i];
      if (!st || typeof st !== "object") continue;
      const stStatus = String(st.status || "").trim().toUpperCase();
      if (stStatus === "CORTEX_STEP_STATUS_WAITING" && st.requestedInteraction && typeof st.requestedInteraction === "object") {
        waitingStep = st;
        waitingIndex = stepOffset + i;
        break;
      }
    }
  }

  if (!waitingStep || waitingIndex < 0) {
    const { activeBackgroundTasks, pendingSubagentIds } = collectLiveAsyncWorkFromSteps(steps, stepOffset);
    const isCancelled = /CANCEL/i.test(runStatus);
    const hasActiveBackgroundTasks = !isCancelled && activeBackgroundTasks.length > 0;
    const isWaiting = /WAITING/i.test(runStatus);
    const isRunning = !isWaiting && (/RUNNING|IN_PROGRESS/i.test(runStatus) || hasActiveBackgroundTasks);
    const isIdle = !isWaiting && !isRunning && /IDLE|COMPLETED|DONE/i.test(runStatus);
    return {
      sessionId: String(sessionId || "").trim(),
      trajectoryId,
      runStatus,
      running: isRunning,
      waiting: isWaiting,
      idle: isIdle,
      stepIndex: -1,
      pendingPermission: null,
      pendingQuestion: null,
      activeBackgroundTasks,
      pendingSubagentIds,
    };
  }

  const req = waitingStep.requestedInteraction;
  const meta = waitingStep.metadata && typeof waitingStep.metadata === "object" ? waitingStep.metadata : {};
  const toolCall = meta.toolCall && typeof meta.toolCall === "object" ? meta.toolCall : {};
  const toolArgs = parseJsonSafe(toolCall.argumentsJson);
  const requestId = `${trajectoryId || sessionId || "ag"}:${waitingIndex}`;
  const createdAt = String(meta.createdAt || "").trim();

  if (req.askQuestion && typeof req.askQuestion === "object") {
    const rawQs = Array.isArray(req.askQuestion.questions) ? req.askQuestion.questions : [];
    const questions = rawQs
      .map((q) => {
        if (!q || typeof q !== "object") return null;
        const qText = sanitizeSensitiveText(String(q.question || "").trim());
        const opts = (Array.isArray(q.options) ? q.options : [])
          .map((opt, idx) => {
            if (typeof opt === "string") {
              return { id: String(idx), label: sanitizeSensitiveText(opt.trim()) };
            }
            const label = sanitizeSensitiveText(String(opt?.text || opt?.label || "").trim());
            if (!label) return null;
            return {
              id: String(opt?.id || idx),
              label,
            };
          })
          .filter(Boolean);
        if (!qText && opts.length === 0) return null;
        return {
          question: qText,
          multiSelect: Boolean(q.isMultiSelect),
          options: opts,
        };
      })
      .filter(Boolean);

    return {
      sessionId: String(sessionId || "").trim(),
      trajectoryId,
      runStatus,
      running: false,
      waiting: true,
      stepIndex: waitingIndex,
      pendingPermission: null,
      pendingQuestion: {
        engine: "antigravity",
        requestId,
        trajectoryId,
        stepIndex: waitingIndex,
        stepId: String(waitingIndex),
        toolName: "ask_question",
        time: createdAt,
        questions,
      },
    };
  }

  if (req.permission && typeof req.permission === "object") {
    const spec = req.permission;
    const res = spec.resource && typeof spec.resource === "object" ? spec.resource : {};
    const action = sanitizeSensitiveText(String(res.action || toolCall.name || "permission").trim());
    const target = sanitizeSensitiveText(
      String(res.target || toolArgs.Path || toolArgs.TargetFile || toolArgs.CommandLine || toolArgs.command || "").trim()
    );
    const actionDescription = sanitizeSensitiveText(String(spec.actionDescription || "").trim());
    const reason = sanitizeSensitiveText(String(spec.reason || "").trim());
    const persistHint = String(spec.persistSuggestionType || "").toUpperCase();
    const persistScope = persistHint.includes("WORKSPACE")
      ? "PERMISSION_SCOPE_WORKSPACE"
      : persistHint.includes("PROJECT")
      ? "PERMISSION_SCOPE_PROJECT"
      : "PERMISSION_SCOPE_GLOBAL";
    const isCommand = /(?:command|shell|bash|exec|terminal)/i.test(action);
    return {
      sessionId: String(sessionId || "").trim(),
      trajectoryId,
      runStatus,
      running: false,
      waiting: true,
      stepIndex: waitingIndex,
      pendingQuestion: null,
      pendingPermission: {
        engine: "antigravity",
        requestId,
        trajectoryId,
        stepIndex: waitingIndex,
        interactionType: "permission",
        kind: action || "permission",
        title: formatPermissionTitle(action, actionDescription, target),
        actionDescription,
        reason,
        command: isCommand ? target : "",
        locations: !isCommand && target ? [target] : [],
        allowDenyInstruction: true,
        options: buildPermissionOptions(persistScope),
      },
    };
  }

  if (req.filePermission && typeof req.filePermission === "object") {
    const spec = req.filePermission;
    const uri = sanitizeSensitiveText(String(spec.absolutePathUri || toolArgs.Path || toolArgs.TargetFile || "").trim());
    const blockReason = sanitizeSensitiveText(String(spec.blockReason || "").trim());
    return {
      sessionId: String(sessionId || "").trim(),
      trajectoryId,
      runStatus,
      running: false,
      waiting: true,
      stepIndex: waitingIndex,
      pendingQuestion: null,
      pendingPermission: {
        engine: "antigravity",
        requestId,
        trajectoryId,
        stepIndex: waitingIndex,
        interactionType: "file_permission",
        kind: "file_permission",
        title: "Allow file access to this path?",
        reason: blockReason,
        absolutePathUri: uri,
        locations: uri ? [uri] : [],
        allowDenyInstruction: false,
        options: buildPermissionOptions("PERMISSION_SCOPE_GLOBAL"),
      },
    };
  }

  if (req.runCommand && typeof req.runCommand === "object") {
    const cmd = sanitizeSensitiveText(
      String(req.runCommand.proposedCommandLine || toolArgs.CommandLine || toolArgs.command || "").trim()
    );
    return {
      sessionId: String(sessionId || "").trim(),
      trajectoryId,
      runStatus,
      running: false,
      waiting: true,
      stepIndex: waitingIndex,
      pendingQuestion: null,
      pendingPermission: {
        engine: "antigravity",
        requestId,
        trajectoryId,
        stepIndex: waitingIndex,
        interactionType: "run_command",
        kind: "run_command",
        title: "Allow running this command?",
        proposedCommandLine: cmd,
        command: cmd,
        locations: [],
        allowDenyInstruction: false,
        options: buildConfirmOptions(),
      },
    };
  }

  const confirmTypeMap = [
    ["approvalInteraction", "approval_interaction", "Approval Request"],
    ["mcp", "mcp", "Allow MCP tool call?"],
    ["openBrowserUrl", "open_browser_url", "Allow opening browser URL?"],
    ["readUrlContent", "read_url_content", "Allow reading URL content?"],
    ["browserAction", "browser_action", "Allow browser action?"],
    ["executeBrowserJavascript", "execute_browser_javascript", "Allow browser script execution?"],
    ["captureBrowserScreenshot", "capture_browser_screenshot", "Allow browser screenshot?"],
    ["clickBrowserPixel", "click_browser_pixel", "Allow browser click?"],
    ["runExtensionCode", "run_extension_code", "Allow running extension code?"],
    ["openBrowserSetup", "open_browser_setup", "Allow opening browser setup?"],
    ["confirmBrowserSetup", "confirm_browser_setup", "Confirm browser setup?"],
    ["sendCommandInput", "send_command_input", "Allow sending terminal input?"],
    ["deploy", "deploy", "Allow deployment?"],
    ["elicitation", "elicitation", "Input Confirmation"],
  ];

  for (const [reqKey, interactionType, fallbackTitle] of confirmTypeMap) {
    if (req[reqKey] && typeof req[reqKey] === "object") {
      const target = sanitizeSensitiveText(
        String(toolArgs.Url || toolArgs.url || toolArgs.Path || toolCall.name || "").trim()
      );
      return {
        sessionId: String(sessionId || "").trim(),
        trajectoryId,
        runStatus,
        running: false,
        waiting: true,
        stepIndex: waitingIndex,
        pendingQuestion: null,
        pendingPermission: {
          engine: "antigravity",
          requestId,
          trajectoryId,
          stepIndex: waitingIndex,
          interactionType,
          kind: toolCall.name || interactionType,
          title: fallbackTitle,
          command: "",
          locations: target ? [target] : [],
          allowDenyInstruction: false,
          options: buildConfirmOptions(),
        },
      };
    }
  }

  return {
    sessionId: String(sessionId || "").trim(),
    trajectoryId,
    runStatus,
    running: false,
    waiting: true,
    stepIndex: waitingIndex,
    pendingQuestion: null,
    pendingPermission: {
      engine: "antigravity",
      requestId,
      trajectoryId,
      stepIndex: waitingIndex,
      interactionType: "approval_interaction",
      kind: toolCall.name || "approval",
      title: "Waiting for confirmation",
      command: "",
      locations: [],
      allowDenyInstruction: false,
      options: buildConfirmOptions(),
    },
  };
}

export function buildAntigravityInteractionPayload({
  trajectoryId,
  stepIndex,
  interactionType = "permission",
  optionId = "",
  allow,
  scope = "",
  cancelled = false,
  userDenyInstruction = "",
  absolutePathUri = "",
  proposedCommandLine = "",
  responses = null,
} = {}) {
  const cleanTraj = String(trajectoryId || "").trim();
  const idx = Number(stepIndex);
  if (!cleanTraj || !Number.isInteger(idx) || idx < 0) {
    throw new Error("Missing valid Antigravity trajectoryId or stepIndex.");
  }

  const base = {
    trajectoryId: cleanTraj,
    stepIndex: idx,
  };

  const type = String(interactionType || "permission").trim().toLowerCase();

  if (type === "ask_question") {
    if (cancelled) {
      return {
        ...base,
        askQuestion: { cancelled: true },
      };
    }
    const entries = (Array.isArray(responses) ? responses : []).map((entry) => ({
      question: String(entry?.question || ""),
      options: (Array.isArray(entry?.options) ? entry.options : []).map((opt, oIdx) => ({
        id: String(opt?.id ?? oIdx),
        text: String(opt?.text ?? opt?.label ?? ""),
      })),
      isMultiSelect: Boolean(entry?.isMultiSelect || entry?.multiSelect),
      selectedOptionIds: (Array.isArray(entry?.selectedOptionIds) ? entry.selectedOptionIds : [])
        .map((id) => String(id))
        .filter(Boolean),
      writeInResponse: String(entry?.writeInResponse || ""),
      skipped: Boolean(entry?.skipped),
    }));
    return {
      ...base,
      askQuestion: {
        responses: entries,
        cancelled: false,
      },
    };
  }

  const cleanOpt = String(optionId || "").trim().toLowerCase();
  const isAllow = cancelled
    ? false
    : typeof allow === "boolean"
    ? allow
    : cleanOpt !== "deny" && !cleanOpt.startsWith("reject");

  const resolvedScope =
    String(scope || "").trim() ||
    (cleanOpt === "allow_conversation"
      ? "PERMISSION_SCOPE_CONVERSATION"
      : cleanOpt === "allow_always"
      ? "PERMISSION_SCOPE_GLOBAL"
      : "PERMISSION_SCOPE_ONCE");

  if (type === "permission") {
    const denyText = String(userDenyInstruction || "").trim();
    return {
      ...base,
      permission: {
        allow: isAllow,
        scope: isAllow ? resolvedScope : "PERMISSION_SCOPE_ONCE",
        ...(!isAllow && denyText ? { userDenyInstruction: denyText } : {}),
      },
    };
  }

  if (type === "file_permission") {
    return {
      ...base,
      filePermission: {
        allow: isAllow,
        scope: isAllow ? resolvedScope : "PERMISSION_SCOPE_ONCE",
        ...(absolutePathUri ? { absolutePathUri: String(absolutePathUri) } : {}),
      },
    };
  }

  if (type === "run_command") {
    const cmd = String(proposedCommandLine || "");
    return {
      ...base,
      runCommand: {
        confirm: isAllow,
        ...(cmd ? { proposedCommandLine: cmd, submittedCommandLine: cmd } : {}),
      },
    };
  }

  const camelFieldMap = {
    approval_interaction: "approvalInteraction",
    mcp: "mcp",
    open_browser_url: "openBrowserUrl",
    read_url_content: "readUrlContent",
    browser_action: "browserAction",
    execute_browser_javascript: "executeBrowserJavascript",
    capture_browser_screenshot: "captureBrowserScreenshot",
    click_browser_pixel: "clickBrowserPixel",
    run_extension_code: "runExtensionCode",
    open_browser_setup: "openBrowserSetup",
    confirm_browser_setup: "confirmBrowserSetup",
    send_command_input: "sendCommandInput",
    deploy: "deploy",
    elicitation: "elicitation",
  };
  const fieldName = camelFieldMap[type] || "approvalInteraction";
  return {
    ...base,
    [fieldName]: { confirm: isAllow },
  };
}

export function isAntigravityInputNotRegisteredError(err) {
  const raw = err instanceof Error ? err.message : String(err || "");
  return /input\s+not\s+registered/i.test(raw);
}

export function formatAntigravityRpcErrorMessage(err, fallback = "Antigravity interaction failed") {
  const raw = String(err instanceof Error ? err.message : err || "").trim();
  if (!raw) return fallback;
  const jsonStart = raw.indexOf("{");
  if (jsonStart >= 0) {
    const candidate = raw.slice(jsonStart);
    try {
      const parsed = JSON.parse(candidate);
      const msg = String(parsed?.message || parsed?.error || "").trim();
      if (msg) {
        const cleaned = msg.replace(/\s*\(error\s+ID:\s*[^)]+\)\s*$/i, "").trim();
        if (cleaned) return sanitizeSensitiveText(cleaned);
      }
    } catch {
      // Fall through to plain message sanitization below.
    }
  }
  const cleanedRaw = raw
    .replace(/^ConnectRPC\s+\w+\s+HTTP\s+\d+:\s*/i, "")
    .replace(/\s*\(error\s+ID:\s*[^)]+\)\s*$/i, "")
    .trim();
  return sanitizeSensitiveText(cleanedRaw || fallback);
}
