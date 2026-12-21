import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { sanitizeSensitiveText } from "../../agents/store.js";
import { listArmedEngineSessions, readArmedEngineSession } from "../../agents/zcode-inbox.js";
import { isPlaceholderModelName } from "../copy.js";
import { collectClaudeUsage } from "./claude-usage.js";
import {
  enrichToolStepWithOutput,
  extractAskQuestionsPayload,
  extractCollabHintsFromCall,
  parseInboundCollabHeader,
} from "../tool-normalizer.js";
import {
  ACTIVE_MTIME_WINDOW_MS,
  DEFAULT_DETAIL_PAGE_LIMIT,
  MAX_SESSIONS_PER_ENGINE,
  buildSessionSummary,
  extractAttachmentsFromContentBlocks,
  extractAttachmentsFromTextMetadata,
  extractContentText,
  foldTimelineItems,
  loadJsonlSessionOptimized,
  mergeNormalizedAttachments,
  normalizeToolStep,
  readJsonLinesWindow,
  streamJsonLines,
  stripInjectedXml,
  summarizeTitle,
  withSummaryCache,
} from "./io-cache.js";

function readClaudeSidecarCustomTitle(filePath) {
  if (!filePath) return "";
  const baseDir = filePath.slice(0, -".jsonl".length);
  const titleFile = path.join(baseDir, "custom-title.json");
  if (!existsSync(titleFile)) return "";
  try {
    const parsed = JSON.parse(readFileSync(titleFile, "utf8"));
    return typeof parsed?.customTitle === "string" ? parsed.customTitle.trim() : "";
  } catch {
    return "";
  }
}

function readClaudeSessionsIndex(projDir) {
  const map = new Map();
  const idxFile = path.join(projDir, "sessions-index.json");
  if (!existsSync(idxFile)) return map;
  try {
    const doc = JSON.parse(readFileSync(idxFile, "utf8"));
    const defaultCwd = typeof doc?.originalPath === "string" ? doc.originalPath.trim() : "";
    const entries = Array.isArray(doc?.entries) ? doc.entries : [];
    for (const ent of entries) {
      const sid = String(ent?.sessionId || "").trim();
      if (!sid) continue;
      map.set(sid, {
        customTitle: typeof ent.customTitle === "string" ? ent.customTitle.trim() : "",
        summary: typeof ent.summary === "string" ? ent.summary.trim() : "",
        firstPrompt: typeof ent.firstPrompt === "string" ? ent.firstPrompt.trim() : "",
        cwd: String(ent.projectPath || defaultCwd || "").trim(),
        isSidechain: Boolean(ent.isSidechain),
      });
    }
  } catch {}
  return map;
}

function createClaudeState({ filePath, sessionId, needFull = false, collabCtx = null, headMeta = null, existingMeta = null } = {}) {
  const sidecarTitle = !headMeta?.customTitle ? readClaudeSidecarCustomTitle(filePath) : "";
  return {
    filePath,
    sessionId,
    needFull,
    collabCtx,
    existingMeta,
    cwd: headMeta?.cwd || existingMeta?.cwd || "",
    customTitle: headMeta?.customTitle || sidecarTitle || "",
    summaryTitle: headMeta?.summaryTitle || "",
    firstPrompt: headMeta?.firstPrompt || "",
    sawFirstRealUser: Boolean(headMeta?.sawFirstRealUser),
    inboundCollabHint: headMeta?.inboundCollabHint || null,
    isSidechain: Boolean(headMeta?.isSidechain || existingMeta?.isSubagent),
    parentSessionId: headMeta?.parentSessionId || existingMeta?.parentSessionId || "",
    agentId: headMeta?.agentId || "",
    preview: "",
    lastTurnRole: "",
    model: "",
    contextTokens: 0,
    outputTokens: 0,
    usageEntries: [],
    rawItems: [],
    toolMap: new Map(),
    outboundCollabHints: [],
    seenOutRefs: new Set(),
    pendingAskCall: null,
    pendingPlanCall: null,
  };
}

function extractClaudeRecordCwd(obj) {
  if (!obj || typeof obj !== "object") return "";
  if (typeof obj.cwd === "string" && obj.cwd.trim()) return obj.cwd.trim();
  const snapCwd = obj.attachment?.snapshot?.workingDirectory;
  if (typeof snapCwd === "string" && snapCwd.trim()) return snapCwd.trim();
  return "";
}

function processClaudeLine(line, state, isTailOrFull = true) {
  if (!line) return;
  let obj;
  try { obj = JSON.parse(line); } catch { return; }
  const recCwd = extractClaudeRecordCwd(obj);
  if (!state.cwd && recCwd) state.cwd = recCwd;
  if (obj.isSidechain === true) state.isSidechain = true;
  if (!state.agentId && typeof obj.agentId === "string" && obj.agentId.trim()) {
    state.agentId = obj.agentId.trim();
  }
  if (state.isSidechain && !state.parentSessionId && typeof obj.sessionId === "string") {
    const refSid = obj.sessionId.trim();
    if (refSid && refSid !== state.sessionId) {
      state.parentSessionId = `claude:${refSid}`;
    }
  }
  if (obj.type === "custom-title" && obj.customTitle) state.customTitle = String(obj.customTitle);
  if (obj.type === "summary" && obj.summary && !state.summaryTitle) state.summaryTitle = String(obj.summary);
  if (obj.type === "user" && obj.message?.content && obj.isMeta !== true) {
    const rawUserTxt = extractContentText(obj.message.content);
    const isToolRes =
      Array.isArray(obj.message.content) &&
      obj.message.content.length > 0 &&
      obj.message.content.every(
        (c) =>
          c?.type === "tool_result" ||
          c?.type === "server_tool_result" ||
          c?.type === "mcp_tool_result" ||
          (typeof c?.type === "string" && /(?:tool_result|call_output)$/i.test(c.type))
      );
    if (!isToolRes && !state.sawFirstRealUser) {
      state.sawFirstRealUser = true;
      if (!state.isSidechain && !state.inboundCollabHint) {
        state.inboundCollabHint = parseInboundCollabHeader(rawUserTxt);
      }
      if (!state.firstPrompt) {
        const clean = summarizeTitle(rawUserTxt);
        if (clean) state.firstPrompt = clean;
      }
    }
  }
  if (!isTailOrFull) return;

  const time = obj.timestamp || "";
  if (obj.type === "user" && obj.message) {
    if (obj.isMeta === true) return;
    const content = obj.message.content;
    if (Array.isArray(content)) {
      for (const c of content) {
        const isResultBlock =
          c?.type === "tool_result" ||
          c?.type === "server_tool_result" ||
          c?.type === "web_search_tool_result" ||
          c?.type === "mcp_tool_result" ||
          c?.type === "tool_call_result" ||
          c?.type === "function_call_output" ||
          (typeof c?.type === "string" && /(?:tool_result|call_output)$/i.test(c.type));
        const refId = String(c?.tool_use_id || c?.call_id || "");
        if (isResultBlock && refId) {
          if (state.pendingAskCall && state.pendingAskCall.id === refId) {
            state.pendingAskCall = null;
          }
          if (state.pendingPlanCall && state.pendingPlanCall.id === refId) {
            state.pendingPlanCall = null;
          }
          if (state.needFull) {
            const target = state.toolMap.get(refId);
            if (target) {
              const rawOut = c.content ?? c.output ?? c.result ?? "";
              const outStr = extractContentText(rawOut) || (typeof rawOut === "string" ? rawOut : JSON.stringify(rawOut));
              enrichToolStepWithOutput(target, outStr, {
                isError: Boolean(c.is_error || c.error),
                sanitize: sanitizeSensitiveText,
              });
            }
          }
        }
      }
    }
    const isToolResultOnly =
      Array.isArray(content) &&
      content.length > 0 &&
      content.every(
        (c) =>
          c?.type === "tool_result" ||
          c?.type === "server_tool_result" ||
          c?.type === "mcp_tool_result" ||
          (typeof c?.type === "string" && /(?:tool_result|call_output)$/i.test(c.type))
      );
    if (!isToolResultOnly) {
      const rawTxt = extractContentText(content);
      const txt = stripInjectedXml(rawTxt);
      const userAttachments = mergeNormalizedAttachments(
        extractAttachmentsFromContentBlocks(content),
        extractAttachmentsFromTextMetadata(rawTxt)
      );
      if (txt || userAttachments.length > 0) {
        state.lastTurnRole = "user";
        state.pendingAskCall = null;
        state.pendingPlanCall = null;
        state.preview = (txt || userAttachments.map((a) => a.name).join(", ")).replace(/\s+/g, " ").slice(0, 140);
        if (!state.sawFirstRealUser) {
          state.sawFirstRealUser = true;
          if (!state.isSidechain && !state.inboundCollabHint) {
            state.inboundCollabHint = parseInboundCollabHeader(txt);
          }
        }
        if (state.needFull) {
          state.rawItems.push({
            kind: "user",
            text: txt,
            ...(userAttachments.length > 0 ? { attachments: userAttachments } : {}),
            time,
          });
        }
      }
    }
  } else if (obj.type === "assistant" && obj.message) {
    if (obj.message.model && !isPlaceholderModelName(obj.message.model)) {
      state.model = String(obj.message.model);
    }
    const u = obj.message.usage;
    if (u && typeof u === "object") {
      const inTok =
        Number(u.input_tokens || 0) +
        Number(u.cache_read_input_tokens || 0) +
        Number(u.cache_creation_input_tokens || 0);
      if (inTok > 0) state.contextTokens = inTok;
      if (Number(u.output_tokens || 0) > 0) state.outputTokens = Number(u.output_tokens);
      if (state.needFull && typeof obj.message.id === "string" && obj.message.id) {
        state.usageEntries.push({ sessionId: state.sessionId, event: obj });
      }
    }
    const content = obj.message.content;
    if (Array.isArray(content)) {
      const isClaudeToolUseBlock = (b) =>
        b?.type === "tool_use" ||
        b?.type === "server_tool_use" ||
        b?.type === "mcp_tool_use" ||
        b?.type === "tool_call" ||
        b?.type === "function_call" ||
        (typeof b?.type === "string" && /(?:tool_use|tool_call|function_call)$/i.test(b.type));
      const hasToolUse = content.some(isClaudeToolUseBlock);
      for (const block of content) {
        if ((block?.type === "thinking" || block?.type === "redacted_thinking") && (block.thinking || block.text) && state.needFull) {
          state.rawItems.push({ kind: "thinking", text: block.thinking || block.text, time });
        } else if (isClaudeToolUseBlock(block)) {
          const toolName = block.name || block.tool_name || block.function?.name || block.type || "tool";
          const toolArgs = block.input ?? block.arguments ?? block.args ?? block.function?.arguments ?? {};
          const lowTool = String(toolName).trim().toLowerCase();
          const callId = String(block.id || block.call_id || "").trim();
          if (lowTool === "askuserquestion" || lowTool === "ask_user_question" || lowTool === "ask_question") {
            state.pendingAskCall = { id: callId, name: toolName, args: toolArgs, time };
          } else if (lowTool === "exitplanmode" || lowTool === "exit_plan_mode") {
            state.pendingPlanCall = { id: callId, name: toolName, args: toolArgs, time };
          }
          state.lastTurnRole = "tool_use";
          if (state.outboundCollabHints.length < 12) {
            for (const cHint of extractCollabHintsFromCall(toolName, toolArgs)) {
              if (state.outboundCollabHints.length >= 12) break;
              if (cHint?.targetRef && !state.seenOutRefs.has(cHint.targetRef)) {
                state.seenOutRefs.add(cHint.targetRef);
                state.outboundCollabHints.push(cHint);
              }
            }
          }
          if (state.needFull) {
            const step = normalizeToolStep(
              {
                id: block.id || block.call_id || "",
                name: toolName,
                arguments: toolArgs,
                time,
              },
              state.cwd
            );
            const toolItem = { kind: "tool", ...step };
            state.rawItems.push(toolItem);
            if (toolItem.id) state.toolMap.set(toolItem.id, toolItem);
          }
        } else if (block?.type === "text" && block.text) {
          const clean = stripInjectedXml(block.text);
          if (clean) {
            state.lastTurnRole = "assistant";
            state.preview = clean.replace(/\s+/g, " ").slice(0, 140);
            if (state.needFull) {
              state.rawItems.push({
                kind: "assistant",
                text: clean,
                isStageReply: hasToolUse,
                time,
              });
            }
          }
        }
      }
    } else if (typeof content === "string") {
      const clean = stripInjectedXml(content);
      if (clean) {
        state.lastTurnRole = "assistant";
        state.preview = clean.replace(/\s+/g, " ").slice(0, 140);
        if (state.needFull) state.rawItems.push({ kind: "assistant", text: clean, time });
      }
    }
  }
}

function resolveClaudeStatus(state, mtimeMs) {
  const ageMs = Date.now() - mtimeMs;
  const claudeTerminalDone = state.lastTurnRole === "assistant" && !state.pendingAskCall && !state.pendingPlanCall;
  let status = "ready";
  let pendingQuestion = null;
  let pendingPermission = null;

  if (state.pendingAskCall && ageMs < 86_400_000) {
    const parsedAsk = extractAskQuestionsPayload(state.pendingAskCall.args, {
      sanitize: sanitizeSensitiveText,
    });
    if (parsedAsk && parsedAsk.questions.length > 0) {
      status = "waiting";
      pendingQuestion = {
        engine: "claude",
        toolName: state.pendingAskCall.name || "AskUserQuestion",
        stepId: state.pendingAskCall.id || "",
        time: state.pendingAskCall.time || "",
        questions: parsedAsk.questions,
      };
    }
  } else if (state.pendingPlanCall && ageMs < 86_400_000) {
    status = "waiting";
    pendingPermission = {
      engine: "claude",
      requestId: `claude_plan:${state.pendingPlanCall.id || state.sessionId}`,
      interactionType: "plan_approval",
      kind: "plan_approval",
      title: "Approve plan and start execution?",
      allowDenyInstruction: true,
      options: [
        { optionId: "allow_once", kind: "allow_once", allow: true, labelKey: "planApprove", name: "Approve Plan" },
        { optionId: "deny", kind: "reject_once", allow: false, labelKey: "planReject", name: "Request Changes" },
      ],
    };
  } else if (ageMs < ACTIVE_MTIME_WINDOW_MS && (state.lastTurnRole === "user" || state.lastTurnRole === "tool_use")) {
    status = "running";
  }
  return { status, claudeTerminalDone, pendingQuestion, pendingPermission };
}

function finalizeClaudeState(state, { mtimeMs, size = 0, foldedTimeline } = {}) {
  const fullId = `claude:${state.sessionId}`;
  const { status, claudeTerminalDone, pendingQuestion, pendingPermission } = resolveClaudeStatus(state, mtimeMs);
  const title =
    summarizeTitle(state.customTitle) ||
    state.firstPrompt ||
    summarizeTitle(state.summaryTitle) ||
    state.existingMeta?.title ||
    (state.cwd ? `${path.basename(state.cwd)} · ${state.sessionId.slice(0, 8)}` : `Claude ${state.sessionId.slice(0, 8)}`);

  const rawModel = state.model || state.existingMeta?.usage?.model || "";
  const effModel = isPlaceholderModelName(rawModel) ? "" : rawModel;
  const effCtx = state.contextTokens || state.existingMeta?.usage?.contextTokens || 0;
  const effOut = state.outputTokens || state.existingMeta?.usage?.outputTokens || 0;
  const transcriptUsage = state.needFull && state.usageEntries.length > 0 ? collectClaudeUsage(state.usageEntries) : null;
  const hasCompleteTranscriptUsage = Boolean(transcriptUsage && transcriptUsage.requestCount > 0);
  const previousUsage = state.existingMeta?.usage;
  const preserveFullScan = previousUsage?.usageVersion === 2 && previousUsage?.usageSource === "claude-full-scan";

  const usage =
    effModel || effCtx > 0 || effOut > 0 || hasCompleteTranscriptUsage || preserveFullScan
      ? {
          ...(effModel ? { model: effModel } : {}),
          ...(effCtx > 0 ? { contextTokens: effCtx } : {}),
          ...(effCtx > 0 ? { contextWindow: 200000 } : {}),
          ...(hasCompleteTranscriptUsage && !preserveFullScan
            ? {
                inputTokens: transcriptUsage.inputTokens,
                outputTokens: transcriptUsage.outputTokens,
                cacheReadTokens: transcriptUsage.cacheReadTokens,
                cacheCreationTokens: transcriptUsage.cacheCreationTokens,
                cacheHitRate: transcriptUsage.cacheHitRate,
                totalTokens: transcriptUsage.totalTokens,
                requestCount: transcriptUsage.requestCount,
                inputTokenSemantics: 2,
                usageVersion: 2,
                usageSource: "claude-transcript",
              }
            : preserveFullScan
            ? {
                inputTokens: previousUsage.inputTokens,
                outputTokens: previousUsage.outputTokens,
                cacheReadTokens: previousUsage.cacheReadTokens,
                cacheCreationTokens: previousUsage.cacheCreationTokens,
                cacheHitRate: previousUsage.cacheHitRate,
                totalTokens: previousUsage.totalTokens,
                requestCount: previousUsage.requestCount,
                inputTokenSemantics: 2,
                usageVersion: 2,
                usageSource: previousUsage.usageSource,
              }
            : effOut > 0
            ? { outputTokens: effOut }
            : {}),
        }
      : undefined;

  return buildSessionSummary({
    engine: "claude",
    sessionId: state.sessionId,
    title,
    cwd: state.cwd,
    status,
    mtimeMs,
    sourcePath: state.filePath,
    sourceMtimeMs: mtimeMs,
    sourceSize: size,
    preview: state.preview,
    usage,
    canReply: true,
    canStop: false,
    timeline: state.needFull
      ? foldedTimeline !== undefined
        ? foldedTimeline
        : foldTimelineItems(state.rawItems, {
            maxItems: 0,
            sessionStatus: status,
            cwd: state.cwd,
            collabCtx: state.collabCtx,
            currentSessionId: fullId,
          })
      : undefined,
    extra: {
      ...(pendingQuestion ? { pendingQuestion } : {}),
      ...(pendingPermission ? { pendingPermission } : {}),
      ...(claudeTerminalDone ? { _logTerminalDone: true } : {}),
      ...(state.isSidechain ? { isSubagent: true } : {}),
      ...(state.parentSessionId ? { parentSessionId: state.parentSessionId, parentEngine: "claude" } : {}),
      ...(state.agentId ? { agentId: state.agentId } : {}),
      ...(!state.isSidechain && state.inboundCollabHint?.fromRef ? { inboundCollabHint: state.inboundCollabHint } : {}),
      ...(state.outboundCollabHints.length > 0 ? { outboundCollabHints: state.outboundCollabHints } : {}),
    },
  });
}

export function parseSingleClaudeJsonl(f, { sessionId, needFull = false, collabCtx = null, headMeta = null } = {}) {
  return withSummaryCache(`claude:${f.full}`, f.mtimeMs, needFull, () => {
    const state = createClaudeState({ filePath: f.full, sessionId, needFull, collabCtx, headMeta });
    let resolvedMtime = Number(f.mtimeMs) || 0;
    let resolvedSize = Number(f.size) || 0;

    if (needFull) {
      const st = streamJsonLines(f.full, (line) => processClaudeLine(line, state, true));
      if (st.mtimeMs) resolvedMtime = st.mtimeMs;
      if (st.size >= 0) resolvedSize = st.size;
    } else {
      const win = readJsonLinesWindow(f.full, {
        headBytes: 32768,
        tailBytes: 49152,
      });
      if (win.mtimeMs) resolvedMtime = win.mtimeMs;
      if (win.size >= 0) resolvedSize = win.size;
      for (const line of win.headLines) processClaudeLine(line, state, false);
      for (const line of win.tailLines) processClaudeLine(line, state, true);
    }

    return finalizeClaudeState(state, { mtimeMs: resolvedMtime, size: resolvedSize });
  });
}

function locateClaudeSessionFile(homeDir, sessionId) {
  const projectsRoot = path.join(homeDir, ".claude", "projects");
  if (!existsSync(projectsRoot)) return { filePath: "", parentSessionId: "" };
  try {
    for (const proj of readdirSync(projectsRoot)) {
      const projDir = path.join(projectsRoot, proj);
      const direct = path.join(projDir, `${sessionId}.jsonl`);
      if (existsSync(direct)) {
        return { filePath: direct, parentSessionId: "", projDir };
      }
      let entries = [];
      try {
        entries = readdirSync(projDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        const subCand = path.join(projDir, ent.name, "subagents", `${sessionId}.jsonl`);
        if (existsSync(subCand)) {
          return { filePath: subCand, parentSessionId: `claude:${ent.name}`, projDir };
        }
      }
    }
  } catch {}
  return { filePath: "", parentSessionId: "" };
}

export function findClaudeSessionCwd(homeDir, sessionId) {
  const sid = String(sessionId || "").trim();
  if (!homeDir || !sid) return "";
  const located = locateClaudeSessionFile(homeDir, sid);
  if (!located.filePath) return "";
  try {
    const win = readJsonLinesWindow(located.filePath, { headBytes: 65536, tailBytes: 0 });
    for (const line of win.headLines) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        const cwd = extractClaudeRecordCwd(obj);
        if (cwd) return cwd;
      } catch {}
    }
  } catch {}
  if (located.projDir) {
    const idxEntry = readClaudeSessionsIndex(located.projDir).get(sid);
    if (idxEntry?.cwd) return idxEntry.cwd;
  }
  return "";
}

export function loadClaudeSessionDetail(
  homeDir,
  sessionId,
  existingMeta = null,
  { collabCtx = null, tailOnly = false, tailLimit = DEFAULT_DETAIL_PAGE_LIMIT, allowIncremental = true } = {}
) {
  let filePath = existingMeta?.sourcePath || "";
  let inferredParentSid = existingMeta?.parentSessionId || "";
  if (filePath && !existsSync(filePath)) filePath = "";
  if (!filePath) {
    const located = locateClaudeSessionFile(homeDir, sessionId);
    filePath = located.filePath;
    if (!inferredParentSid && located.parentSessionId) {
      inferredParentSid = located.parentSessionId;
    }
  }
  if (!filePath) return null;
  try {
    const sidecarTitle = readClaudeSidecarCustomTitle(filePath);
    const base = loadJsonlSessionOptimized({
      cacheKey: `claude:${filePath}`,
      filePath,
      tailOnly,
      tailLimit,
      allowIncremental,
      headBytes: 65536,
      createHeadMeta: () => ({
        cwd: existingMeta?.cwd || "",
        customTitle: sidecarTitle || "",
        summaryTitle: "",
        firstPrompt: "",
        sawFirstRealUser: false,
        inboundCollabHint: null,
        isSidechain: Boolean(inferredParentSid || existingMeta?.isSubagent),
        parentSessionId: inferredParentSid || "",
        agentId: "",
        done: false,
      }),
      extractHeadLine: (line, headMeta) => {
        try {
          const obj = JSON.parse(line);
          const recCwd = extractClaudeRecordCwd(obj);
          if (!headMeta.cwd && recCwd) headMeta.cwd = recCwd;
          if (obj.isSidechain === true) headMeta.isSidechain = true;
          if (!headMeta.agentId && typeof obj.agentId === "string" && obj.agentId.trim()) {
            headMeta.agentId = obj.agentId.trim();
          }
          if (headMeta.isSidechain && !headMeta.parentSessionId && typeof obj.sessionId === "string") {
            const refSid = obj.sessionId.trim();
            if (refSid && refSid !== sessionId) headMeta.parentSessionId = `claude:${refSid}`;
          }
          if (obj.type === "custom-title" && obj.customTitle) headMeta.customTitle = String(obj.customTitle);
          if (obj.type === "summary" && obj.summary && !headMeta.summaryTitle) headMeta.summaryTitle = String(obj.summary);
          if (obj.type === "user" && obj.message?.content && obj.isMeta !== true) {
            const isToolRes =
              Array.isArray(obj.message.content) &&
              obj.message.content.length > 0 &&
              obj.message.content.every((c) => /tool_result|call_output/i.test(String(c?.type || "")));
            if (!isToolRes && !headMeta.sawFirstRealUser) {
              headMeta.sawFirstRealUser = true;
              const txt = extractContentText(obj.message.content);
              if (!headMeta.isSidechain && !headMeta.inboundCollabHint) {
                headMeta.inboundCollabHint = parseInboundCollabHeader(txt);
              }
              const clean = summarizeTitle(txt);
              if (clean) headMeta.firstPrompt = clean;
            }
          }
          if (headMeta.cwd && (headMeta.customTitle || headMeta.firstPrompt)) headMeta.done = true;
        } catch {}
      },
      createParserState: (headMeta) =>
        createClaudeState({ filePath, sessionId, needFull: true, collabCtx, headMeta, existingMeta }),
      processLine: (line, state) => processClaudeLine(line, state, true),
      resolveStatus: (state, st) => resolveClaudeStatus(state, st.mtimeMs).status,
      getFoldOptions: (state, status) => ({
        sessionStatus: status,
        cwd: state.cwd,
        collabCtx,
        currentSessionId: `claude:${sessionId}`,
      }),
      finalizeSession: (state, { st, foldedTimeline }) =>
        finalizeClaudeState(state, { mtimeMs: st.mtimeMs, size: st.size, foldedTimeline }),
    });
    if (!base) return null;
    const claudeInboxRoot = path.join(homeDir, ".local-mcp", "mesh-inbox", "claude");
    const armed = readArmedEngineSession("claude", sessionId, { inboxRoot: claudeInboxRoot });
    return {
      ...base,
      inboxArmed: Boolean(armed),
      ...(armed?.pid ? { watcherPid: armed.pid } : {}),
    };
  } catch {
    return null;
  }
}

export function scanClaudeSessions(homeDir, detailTargetId = "", { collabCtx = null } = {}) {
  const projectsRoot = path.join(homeDir, ".claude", "projects");
  if (!existsSync(projectsRoot)) return [];
  const candidates = [];
  try {
    for (const proj of readdirSync(projectsRoot)) {
      const pDir = path.join(projectsRoot, proj);
      let st;
      try { st = statSync(pDir); } catch { continue; }
      if (!st.isDirectory()) continue;
      const idxMap = readClaudeSessionsIndex(pDir);
      for (const f of readdirSync(pDir)) {
        const full = path.join(pDir, f);
        if (f.endsWith(".jsonl")) {
          const sid = f.replace(/\.jsonl$/i, "");
          const idxEntry = idxMap.get(sid);
          try {
            const fst = statSync(full);
            if (fst.size > 0) {
              candidates.push({
                full,
                name: f,
                sessionId: sid,
                mtimeMs: fst.mtimeMs,
                size: fst.size,
                headMeta: idxEntry
                  ? {
                      cwd: idxEntry.cwd,
                      customTitle: idxEntry.customTitle,
                      summaryTitle: idxEntry.summary,
                      isSidechain: idxEntry.isSidechain,
                    }
                  : null,
              });
            }
          } catch {}
        } else {
          let subDirSt;
          try { subDirSt = statSync(full); } catch { continue; }
          if (!subDirSt.isDirectory() || f === "memory") continue;
          const subagentsDir = path.join(full, "subagents");
          if (!existsSync(subagentsDir)) continue;
          try {
            for (const sf of readdirSync(subagentsDir)) {
              if (!sf.endsWith(".jsonl")) continue;
              const subFull = path.join(subagentsDir, sf);
              const subSid = sf.replace(/\.jsonl$/i, "");
              try {
                const fst = statSync(subFull);
                if (fst.size > 0) {
                  candidates.push({
                    full: subFull,
                    name: sf,
                    sessionId: subSid,
                    mtimeMs: fst.mtimeMs,
                    size: fst.size,
                    headMeta: {
                      isSidechain: true,
                      parentSessionId: `claude:${f}`,
                    },
                  });
                }
              } catch {}
            }
          } catch {}
        }
      }
    }
  } catch {
    return [];
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const claudeInboxRoot = path.join(homeDir, ".local-mcp", "mesh-inbox", "claude");
  const armedBySid = new Map();
  try {
    for (const item of listArmedEngineSessions("claude", { inboxRoot: claudeInboxRoot })) {
      const sid = String(item?.session || item?.sessionId || "").trim();
      if (sid) armedBySid.set(sid, item);
    }
  } catch {}
  return candidates.slice(0, MAX_SESSIONS_PER_ENGINE).map((f) => {
    const sessionId = f.sessionId || f.name.replace(/\.jsonl$/i, "");
    const fullId = `claude:${sessionId}`;
    const needFull = detailTargetId === fullId;
    const armed = armedBySid.get(sessionId) || null;
    const base = parseSingleClaudeJsonl(f, {
      sessionId,
      needFull,
      collabCtx: needFull ? collabCtx : null,
      headMeta: f.headMeta || null,
    });
    return {
      ...base,
      inboxArmed: Boolean(armed),
      ...(armed?.pid ? { watcherPid: armed.pid } : {}),
    };
  });
}

export function scanClaudeSessionIds(homeDir, maxItems) {
  const projectsRoot = path.join(homeDir, ".claude", "projects");
  const items = [];
  if (existsSync(projectsRoot)) {
    try {
      for (const proj of readdirSync(projectsRoot)) {
        const pDir = path.join(projectsRoot, proj);
        let st;
        try { st = statSync(pDir); } catch { continue; }
        if (!st.isDirectory()) continue;
        for (const f of readdirSync(pDir)) {
          if (!f.endsWith(".jsonl")) continue;
          const full = path.join(pDir, f);
          try {
            const fst = statSync(full);
            if (fst.size > 0) {
              items.push({ sessionId: f.replace(/\.jsonl$/i, ""), mtimeMs: fst.mtimeMs });
            }
          } catch {}
        }
      }
    } catch {}
  }
  const armed = listArmedEngineSessions("claude", { homeDir });
  for (const a of armed) {
    if (a?.session) items.push({ sessionId: a.session, mtimeMs: a.heartbeatAt || Date.now() });
  }
  return items
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, maxItems)
    .map((item) => ({ engine: "claude", sessionId: item.sessionId, updatedAt: new Date(item.mtimeMs).toISOString() }));
}
