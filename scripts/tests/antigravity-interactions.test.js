import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildAntigravityInteractionPayload,
  extractAntigravityLiveInteraction,
  formatAntigravityRpcErrorMessage,
  isAntigravityInputNotRegisteredError,
  normalizeAntigravityPresetFromEnum,
  resolveAntigravityPresetToEnum,
} from "../../src/agents/providers/antigravity-interactions.js";
import {
  createAntigravityAdapter,
  extractAntigravityPlanModelFromMetadata,
} from "../../src/agents/providers/antigravity.js";
import { getEngineModelCatalog } from "../../src/agents/model-catalog.js";
import { collectAntigravityQuota } from "../../src/ui/engine-quota.js";

test("antigravity permission preset enum mapping round-trips", () => {
  assert.equal(normalizeAntigravityPresetFromEnum("AGENT_PERMISSION_PRESET_REQUEST_REVIEW"), "request_review");
  assert.equal(normalizeAntigravityPresetFromEnum("AGENT_PERMISSION_PRESET_DEFAULT"), "default");
  assert.equal(normalizeAntigravityPresetFromEnum("AGENT_PERMISSION_PRESET_AUTO"), "auto");
  assert.equal(normalizeAntigravityPresetFromEnum("AGENT_PERMISSION_PRESET_TURBO"), "turbo");
  assert.equal(resolveAntigravityPresetToEnum("request_review"), "AGENT_PERMISSION_PRESET_REQUEST_REVIEW");
  assert.equal(resolveAntigravityPresetToEnum("default"), "AGENT_PERMISSION_PRESET_DEFAULT");
  assert.equal(resolveAntigravityPresetToEnum("auto"), "AGENT_PERMISSION_PRESET_AUTO");
  assert.equal(resolveAntigravityPresetToEnum("turbo"), "AGENT_PERMISSION_PRESET_TURBO");
  assert.equal(resolveAntigravityPresetToEnum("unknown"), "");
});

test("extractAntigravityLiveInteraction parses live read_file permission waiting step", () => {
  const trajRes = {
    status: "CASCADE_RUN_STATUS_RUNNING",
    trajectory: {
      trajectoryId: "c0694bc7-ebe0-4b42-8904-f6250bfdd10a",
      steps: [
        { type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE", status: "CORTEX_STEP_STATUS_DONE" },
        {
          type: "CORTEX_STEP_TYPE_GENERIC",
          status: "CORTEX_STEP_STATUS_WAITING",
          metadata: {
            createdAt: "2026-12-14T03:37:20.293910Z",
            toolCall: {
              id: "call_1",
              name: "read_file",
              argumentsJson: JSON.stringify({ Path: "/Users/tongli/Downloads/git/local-mcp/AGENTS.md" }),
            },
          },
          requestedInteraction: {
            permission: {
              resource: {
                action: "read_file",
                target: "/Users/tongli/Downloads/git/local-mcp/AGENTS.md",
              },
              actionDescription: "Analyzing AGENTS.md",
            },
          },
        },
      ],
    },
  };

  const live = extractAntigravityLiveInteraction(trajRes, "f0711dc1-6a0d-47f5-8ae5-2f2601e1db7e");
  assert.equal(live.waiting, true);
  assert.equal(live.stepIndex, 1);
  assert.equal(live.trajectoryId, "c0694bc7-ebe0-4b42-8904-f6250bfdd10a");
  assert.equal(live.pendingQuestion, null);
  assert.ok(live.pendingPermission);
  assert.equal(live.pendingPermission.engine, "antigravity");
  assert.equal(live.pendingPermission.interactionType, "permission");
  assert.equal(live.pendingPermission.title, "Allow read access to this path?");
  assert.deepEqual(live.pendingPermission.locations, ["/Users/tongli/Downloads/git/local-mcp/AGENTS.md"]);
  assert.equal(live.pendingPermission.allowDenyInstruction, true);
  assert.equal(live.pendingPermission.options.length, 4);
  assert.equal(live.pendingPermission.options[0].scope, "PERMISSION_SCOPE_ONCE");
  assert.equal(live.pendingPermission.options[1].scope, "PERMISSION_SCOPE_CONVERSATION");
  assert.equal(live.pendingPermission.options[2].scope, "PERMISSION_SCOPE_GLOBAL");
  assert.equal(live.pendingPermission.options[3].allow, false);
});

test("extractAntigravityLiveInteraction parses live askQuestion waiting step", () => {
  const trajRes = {
    status: "CASCADE_RUN_STATUS_RUNNING",
    trajectory: {
      trajectoryId: "traj-ask-1",
      steps: [
        {
          type: "CORTEX_STEP_TYPE_ASK_QUESTION",
          status: "CORTEX_STEP_STATUS_WAITING",
          metadata: { createdAt: "2026-12-14T04:00:00Z" },
          requestedInteraction: {
            askQuestion: {
              questions: [
                {
                  question: "Deploy to production now?",
                  isMultiSelect: false,
                  options: [
                    { id: "opt_yes", text: "Yes (Recommended)" },
                    { id: "opt_no", text: "No, stage only" },
                  ],
                },
              ],
            },
          },
        },
      ],
    },
  };

  const live = extractAntigravityLiveInteraction(trajRes, "f0711dc1-6a0d-47f5-8ae5-2f2601e1db7e");
  assert.equal(live.waiting, true);
  assert.equal(live.pendingPermission, null);
  assert.ok(live.pendingQuestion);
  assert.equal(live.pendingQuestion.engine, "antigravity");
  assert.equal(live.pendingQuestion.trajectoryId, "traj-ask-1");
  assert.equal(live.pendingQuestion.stepIndex, 0);
  assert.equal(live.pendingQuestion.questions.length, 1);
  assert.equal(live.pendingQuestion.questions[0].options[0].id, "opt_yes");
  assert.equal(live.pendingQuestion.questions[0].options[0].label, "Yes (Recommended)");
});

test("buildAntigravityInteractionPayload builds permission, deny instruction, and askQuestion payloads", () => {
  const allowConv = buildAntigravityInteractionPayload({
    trajectoryId: "traj-1",
    stepIndex: 11,
    interactionType: "permission",
    optionId: "allow_conversation",
  });
  assert.deepEqual(allowConv, {
    trajectoryId: "traj-1",
    stepIndex: 11,
    permission: {
      allow: true,
      scope: "PERMISSION_SCOPE_CONVERSATION",
    },
  });

  const denyWithReason = buildAntigravityInteractionPayload({
    trajectoryId: "traj-1",
    stepIndex: 11,
    interactionType: "permission",
    optionId: "deny",
    allow: false,
    userDenyInstruction: "Read README.md instead",
  });
  assert.deepEqual(denyWithReason, {
    trajectoryId: "traj-1",
    stepIndex: 11,
    permission: {
      allow: false,
      scope: "PERMISSION_SCOPE_ONCE",
      userDenyInstruction: "Read README.md instead",
    },
  });

  const askReply = buildAntigravityInteractionPayload({
    trajectoryId: "traj-ask-1",
    stepIndex: 3,
    interactionType: "ask_question",
    responses: [
      {
        question: "Deploy?",
        options: [{ id: "opt_yes", text: "Yes" }],
        isMultiSelect: false,
        selectedOptionIds: ["opt_yes"],
        writeInResponse: "",
        skipped: false,
      },
    ],
  });
  assert.deepEqual(askReply, {
    trajectoryId: "traj-ask-1",
    stepIndex: 3,
    askQuestion: {
      responses: [
        {
          question: "Deploy?",
          options: [{ id: "opt_yes", text: "Yes" }],
          isMultiSelect: false,
          selectedOptionIds: ["opt_yes"],
          writeInResponse: "",
          skipped: false,
        },
      ],
      cancelled: false,
    },
  });
});

test("createAntigravityAdapter responds to interactions and updates permission presets via ConnectRPC", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ag-perm-test-"));
  const daemonDir = path.join(tmpHome, ".gemini", "antigravity", "daemon");
  fs.mkdirSync(daemonDir, { recursive: true });
  fs.writeFileSync(
    path.join(daemonDir, "hub_test.json"),
    JSON.stringify({ httpPort: 54321, csrfToken: "test-csrf", pid: process.pid })
  );

  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(String(init?.body || "{}"));
    calls.push({ url, body, headers: init?.headers || {} });
    if (url.endsWith("/GetPermissionSettings")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            globalPreset: "AGENT_PERMISSION_PRESET_AUTO",
            globalArtifactReviewMode: "ARTIFACT_REVIEW_MODE_ALWAYS",
          }),
      };
    }
    if (url.endsWith("/UpdatePermissionSettings") || url.endsWith("/HandleCascadeUserInteraction")) {
      return { ok: true, status: 200, text: async () => "{}" };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    const adapter = createAntigravityAdapter({ homeDir: tmpHome, fetchImpl });
    const permRes = await adapter.getPermissionSettings();
    assert.equal(permRes.available, true);
    assert.equal(permRes.preset, "auto");

    const updRes = await adapter.updatePermissionSettings({ preset: "turbo" });
    assert.equal(updRes.ok, true);
    assert.equal(updRes.preset, "turbo");
    assert.equal(calls[1].body.preset, "AGENT_PERMISSION_PRESET_TURBO");

    const interRes = await adapter.respondToInteraction({
      sessionId: "f0711dc1-6a0d-47f5-8ae5-2f2601e1db7e",
      trajectoryId: "c0694bc7-ebe0-4b42-8904-f6250bfdd10a",
      stepIndex: 11,
      interactionType: "permission",
      optionId: "allow_once",
      allow: true,
      scope: "PERMISSION_SCOPE_ONCE",
    });
    assert.equal(interRes.ok, true);
    assert.equal(calls[2].body.cascadeId, "f0711dc1-6a0d-47f5-8ae5-2f2601e1db7e");
    assert.deepEqual(calls[2].body.interaction, {
      trajectoryId: "c0694bc7-ebe0-4b42-8904-f6250bfdd10a",
      stepIndex: 11,
      permission: { allow: true, scope: "PERMISSION_SCOPE_ONCE" },
    });
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

import { parseSingleClaudeJsonl } from "../../src/ui/sessions/claude.js";

test("extractAntigravityLiveInteraction supports elicitation, deploy, and sendCommandInput", () => {
  for (const [reqKey, expectedType] of [
    ["elicitation", "elicitation"],
    ["deploy", "deploy"],
    ["sendCommandInput", "send_command_input"],
  ]) {
    const live = extractAntigravityLiveInteraction(
      {
        status: "CASCADE_RUN_STATUS_RUNNING",
        trajectory: {
          trajectoryId: "traj-ext-1",
          steps: [
            {
              type: "CORTEX_STEP_TYPE_GENERIC",
              status: "CORTEX_STEP_STATUS_WAITING",
              requestedInteraction: { [reqKey]: {} },
            },
          ],
        },
      },
      "f0711dc1-6a0d-47f5-8ae5-2f2601e1db7e"
    );
    assert.equal(live.waiting, true);
    assert.equal(live.pendingPermission?.interactionType, expectedType);
    const payload = buildAntigravityInteractionPayload({
      trajectoryId: "traj-ext-1",
      stepIndex: 0,
      interactionType: expectedType,
      allow: true,
    });
    assert.equal(payload[reqKey]?.confirm, true);
  }
});

test("parseSingleClaudeJsonl detects AskUserQuestion and ExitPlanMode and clears on tool_result", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-ask-test-"));
  const askFile = path.join(tmpDir, "sess-ask.jsonl");
  const planFile = path.join(tmpDir, "sess-plan.jsonl");
  try {
    fs.writeFileSync(
      askFile,
      [
        JSON.stringify({
          type: "user",
          timestamp: "2026-12-14T06:00:00Z",
          message: { role: "user", content: "Help me pick a database" },
        }),
        JSON.stringify({
          type: "assistant",
          timestamp: "2026-12-14T06:00:01Z",
          message: {
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: "toolu_ask_1",
                name: "AskUserQuestion",
                input: {
                  questions: [
                    {
                      header: "DB",
                      question: "Which databases should we support?",
                      multiSelect: true,
                      options: [
                        { label: "PostgreSQL", description: "Relational" },
                        { label: "SQLite", description: "Embedded" },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        }),
      ].join("\n") + "\n"
    );
    const statAsk = fs.statSync(askFile);
    const parsedAsk = parseSingleClaudeJsonl(
      { full: askFile, mtimeMs: statAsk.mtimeMs, size: statAsk.size },
      { sessionId: "sess-ask", needFull: true }
    );
    assert.equal(parsedAsk.status, "waiting");
    assert.equal(parsedAsk.pendingQuestion?.engine, "claude");
    assert.equal(parsedAsk.pendingQuestion?.questions?.length, 1);
    assert.equal(parsedAsk.pendingQuestion?.questions?.[0]?.multiSelect, true);

    const turnTimelineSrc = fs.readFileSync(
      path.join(process.cwd(), "src/ui/public/turn-timeline.js"),
      "utf8"
    );
    assert.match(turnTimelineSrc, /id="ask-custom-input"/);

    fs.appendFileSync(
      askFile,
      JSON.stringify({
        type: "user",
        timestamp: "2026-12-14T06:00:05Z",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "toolu_ask_1", content: "PostgreSQL" }],
        },
      }) + "\n"
    );
    const statAsk2 = fs.statSync(askFile);
    const parsedAfter = parseSingleClaudeJsonl(
      { full: askFile, mtimeMs: statAsk2.mtimeMs + 1000, size: statAsk2.size },
      { sessionId: "sess-ask", needFull: true }
    );
    assert.equal(parsedAfter.pendingQuestion, undefined);

    fs.writeFileSync(
      planFile,
      [
        JSON.stringify({
          type: "assistant",
          timestamp: "2026-12-14T06:01:00Z",
          message: {
            role: "assistant",
            content: [{ type: "tool_use", id: "toolu_plan_1", name: "ExitPlanMode", input: {} }],
          },
        }),
      ].join("\n") + "\n"
    );
    const statPlan = fs.statSync(planFile);
    const parsedPlan = parseSingleClaudeJsonl(
      { full: planFile, mtimeMs: statPlan.mtimeMs, size: statPlan.size },
      { sessionId: "sess-plan", needFull: true }
    );
    assert.equal(parsedPlan.status, "waiting");
    assert.equal(parsedPlan.pendingPermission?.engine, "claude");
    assert.equal(parsedPlan.pendingPermission?.interactionType, "plan_approval");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("antigravity.steer uses ConnectRPC SendUserCascadeMessage mid-turn when RUNNING, guards WAITING, and falls back to agentapi", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ag-steer-rpc-test-"));
  const daemonDir = path.join(tmpHome, ".gemini", "antigravity", "daemon");
  const brainDir = path.join(tmpHome, ".gemini", "antigravity", "brain");
  const agSid = "f0711dc1-6a0d-47f5-8ae5-2f2601e1db7e";
  fs.mkdirSync(daemonDir, { recursive: true });
  fs.mkdirSync(path.join(brainDir, agSid), { recursive: true });
  fs.writeFileSync(
    path.join(daemonDir, "hub_test.json"),
    JSON.stringify({ httpPort: 54322, csrfToken: "test-csrf", pid: process.pid })
  );
  fs.writeFileSync(
    path.join(tmpHome, ".gemini", "antigravity", "antigravity_state.pbtxt"),
    "last_selected_agent_model: MODEL_PLACEHOLDER_M530\n",
    "utf8"
  );

  let trajStatus = "CASCADE_RUN_STATUS_RUNNING";
  let waitingStep = null;
  let rejectConnectSend = false;
  const rpcCalls = [];
  const apiCalls = [];

  const fetchImpl = async (url, init) => {
    const body = JSON.parse(String(init?.body || "{}"));
    const method = url.split("/").pop();
    rpcCalls.push({ method, body });
    if (method === "GetCascadeTrajectory") {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            status: trajStatus,
            trajectory: {
              trajectoryId: "traj-steer-1",
              steps: waitingStep ? [waitingStep] : [],
            },
          }),
      };
    }
    if (method === "SendUserCascadeMessage") {
      if (rejectConnectSend) {
        return { ok: false, status: 500, text: async () => "rpc error" };
      }
      return { ok: true, status: 200, text: async () => "{}" };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    const adapter = createAntigravityAdapter({
      homeDir: tmpHome,
      brainDir,
      findLsExe: () => "language_server.exe",
      findAgyCli: () => "",
      fetchImpl,
      execAgentApi: async (_bin, args) => {
        apiCalls.push(args);
        return { stdout: JSON.stringify({ response: { sendMessage: { recipientId: agSid } } }), stderr: "" };
      },
    });

    // 1. RUNNING -> injects via SendUserCascadeMessage with planModel
    const okSteer = await adapter.steer({ targetId: agSid, message: "Focus on error handling" });
    assert.equal(okSteer.steered, true);
    assert.equal(okSteer.transport, "agentapi_connectrpc");
    assert.equal(okSteer.steerStrategy, "agentapi_inject");
    const sendRpc = rpcCalls.find((c) => c.method === "SendUserCascadeMessage");
    assert.ok(sendRpc);
    assert.equal(sendRpc.body.cascadeId, agSid);
    assert.equal(sendRpc.body.items[0].text, "Focus on error handling");
    assert.equal(sendRpc.body.cascadeConfig.plannerConfig.planModel, "MODEL_PLACEHOLDER_M530");
    assert.equal(apiCalls.length, 0);

    // 2. WAITING -> refuses steer safely with waiting_interaction
    waitingStep = {
      type: "CORTEX_STEP_TYPE_GENERIC",
      status: "CORTEX_STEP_STATUS_WAITING",
      requestedInteraction: { runCommand: { proposedCommandLine: "rm -rf build" } },
    };
    const blockedSteer = await adapter.steer({ targetId: agSid, message: "Ignore approval" });
    assert.equal(blockedSteer.supported, false);
    assert.equal(blockedSteer.reason, "waiting_interaction");

    // 3. Connect-RPC SendUserCascadeMessage fails -> falls back to agentapi send-message
    waitingStep = null;
    rejectConnectSend = true;
    const fallbackSteer = await adapter.steer({ targetId: agSid, message: "Fallback steer" });
    assert.equal(fallbackSteer.steered, true);
    assert.equal(fallbackSteer.transport, "agentapi");
    assert.equal(apiCalls.length, 1);
    assert.equal(apiCalls[0][1], "send-message");
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("Issue #46(d): Antigravity 2.0 registers project config JSON and filters system restart [Notice] messages", async () => {
  const { resolveAntigravityProjectId } = await import("../../src/agents/projects.js");
  const { extractAntigravitySystemUserMessage, parseAntigravityEntries } = await import("../../src/ui/sessions/antigravity.js");

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ag-issue46-"));
  const projDir = path.join(tmpHome, "demo-project");
  const configProjectsDir = path.join(tmpHome, ".gemini", "config", "projects");
  try {
    fs.mkdirSync(projDir, { recursive: true });
    fs.mkdirSync(configProjectsDir, { recursive: true });

    const adapter = createAntigravityAdapter({
      homeDir: tmpHome,
      findActiveHub: () => null,
    });
    const reg = await adapter.registerWorkspace(projDir);
    assert.equal(reg?.ok, true);
    assert.ok(reg?.projectId);
    assert.equal(resolveAntigravityProjectId(projDir, tmpHome), reg.projectId);

    // System restart [Notice] should be filtered out from both system-message extraction and parsed timeline
    const noticeEntry = {
      source: "SYSTEM",
      type: "SYSTEM_MESSAGE",
      content: "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-16T10:00:00Z sender=system priority=MESSAGE_PRIORITY_HIGH content=[Notice] All your subagents were terminated because the server restarted.\n</SYSTEM_MESSAGE>",
    };
    assert.equal(extractAntigravitySystemUserMessage(noticeEntry), "");

    const jsonlLines = [
      { source: "USER", type: "USER_INPUT", content: "Real user prompt", timestamp: "2026-12-16T10:00:00Z" },
      noticeEntry,
      { source: "USER", type: "USER_INPUT", content: "[Notice] All your subagents were terminated.", timestamp: "2026-12-16T10:00:05Z" },
      { source: "MODEL", type: "PLANNER_RESPONSE", content: "Done.", timestamp: "2026-12-16T10:00:10Z" },
    ].map((x) => JSON.stringify(x));
    const parsed = parseAntigravityEntries(
      (onLine) => {
        for (const l of jsonlLines) onLine(l);
      },
      { id: "ag-notice-test", wsInfo: { cwd: projDir }, mtimeMs: Date.now(), needFull: true }
    );
    const userTurns = (parsed.timeline || []).filter((it) => it.kind === "user");
    assert.equal(userTurns.length, 1);
    assert.equal(userTurns[0].text, "Real user prompt");
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("createAntigravityAdapter.getAllLiveStatuses classifies RUNNING, WAITING askQuestion, and IDLE accurately", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ag-all-live-"));
  const daemonDir = path.join(tmpHome, ".gemini", "antigravity", "daemon");
  fs.mkdirSync(daemonDir, { recursive: true });
  fs.writeFileSync(
    path.join(daemonDir, "hub_test.json"),
    JSON.stringify({ pid: process.pid, httpPort: 51999, csrfToken: "tok" })
  );

  const runningSid = "11111111-2222-4333-8444-555555555551";
  const waitingSid = "11111111-2222-4333-8444-555555555552";
  const idleSid = "11111111-2222-4333-8444-555555555553";
  const rpcCalls = [];

  try {
    const adapter = createAntigravityAdapter({
      homeDir: tmpHome,
      fetchImpl: async (url, init) => {
        const body = JSON.parse(String(init?.body || "{}"));
        const method = String(url || "").split("/").pop() || "";
        rpcCalls.push({ method, body });
        if (method === "GetAllCascadeTrajectories") {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                trajectorySummaries: {
                  [runningSid]: {
                    trajectoryId: "traj-run",
                    status: "CASCADE_RUN_STATUS_RUNNING",
                    lastModifiedTime: "2026-12-16T15:30:00Z",
                  },
                  [waitingSid]: {
                    trajectoryId: "traj-wait",
                    status: "CASCADE_RUN_STATUS_RUNNING",
                    lastModifiedTime: "2026-12-16T15:31:00Z",
                  },
                  [idleSid]: {
                    trajectoryId: "traj-idle",
                    status: "CASCADE_RUN_STATUS_IDLE",
                    lastModifiedTime: "2026-12-16T15:20:00Z",
                  },
                },
              }),
          };
        }
        if (method === "GetCascadeTrajectory" && body?.cascadeId === waitingSid) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                status: "CASCADE_RUN_STATUS_RUNNING",
                trajectory: {
                  trajectoryId: "traj-wait",
                  steps: [
                    {
                      type: "CORTEX_STEP_TYPE_ASK_QUESTION",
                      status: "CORTEX_STEP_STATUS_WAITING",
                      metadata: { createdAt: "2026-12-16T15:31:00Z" },
                      requestedInteraction: {
                        askQuestion: {
                          questions: [{ question: "Confirm deployment?", options: [{ id: "yes", text: "Yes" }] }],
                        },
                      },
                    },
                  ],
                },
              }),
          };
        }
        if (method === "GetCascadeTrajectory" && body?.cascadeId === runningSid) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                status: "CASCADE_RUN_STATUS_RUNNING",
                trajectory: {
                  trajectoryId: "traj-run",
                  steps: [{ type: "CORTEX_STEP_TYPE_GENERIC", status: "CORTEX_STEP_STATUS_RUNNING" }],
                },
              }),
          };
        }
        return { ok: true, status: 200, text: async () => "{}" };
      },
    });

    const live = await adapter.getAllLiveStatuses({ maxDetailProbes: 8 });
    assert.ok(live && live.bySessionId instanceof Map);
    const runRec = live.bySessionId.get(runningSid);
    const waitRec = live.bySessionId.get(waitingSid);
    const idleRec = live.bySessionId.get(idleSid);
    assert.equal(runRec?.running, true);
    assert.equal(runRec?.waiting, false);
    assert.equal(waitRec?.waiting, true);
    assert.equal(waitRec?.running, false);
    assert.equal(waitRec?.pendingQuestion?.questions?.[0]?.question, "Confirm deployment?");
    assert.equal(idleRec?.idle, true);
    assert.equal(idleRec?.running, false);
    assert.equal(idleRec?.waiting, false);
    assert.equal(
      rpcCalls.some((c) => c.method === "GetCascadeTrajectory" && c.body?.cascadeId === idleSid),
      false
    );
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("Antigravity 2.0 pushMessage & steer extract staticConfig.builtinAgent.model when cascadeConfig is null and send user bubble via ConnectRPC", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ag-v2-user-bubble-"));
  const daemonDir = path.join(tmpHome, ".gemini", "antigravity", "daemon");
  const brainDir = path.join(tmpHome, ".gemini", "antigravity", "brain");
  const agSid = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
  fs.mkdirSync(daemonDir, { recursive: true });
  fs.mkdirSync(path.join(brainDir, agSid), { recursive: true });
  fs.writeFileSync(
    path.join(daemonDir, "hub_v2.json"),
    JSON.stringify({ httpPort: 54399, csrfToken: "csrf-v2", pid: process.pid })
  );

  // Unit-check metadata extractor directly for AG 2.0 (cascadeConfig=null) and legacy formats.
  const ag2Meta = {
    response: {
      conversationMetadata: {
        metadata: {
          staticConfig: {
            cascadeConfig: null,
            builtinAgent: { model: "MODEL_PLACEHOLDER_M535" },
          },
        },
      },
    },
  };
  assert.equal(extractAntigravityPlanModelFromMetadata(ag2Meta), "MODEL_PLACEHOLDER_M535");
  assert.equal(
    extractAntigravityPlanModelFromMetadata({
      response: {
        conversationMetadata: {
          metadata: {
            staticConfig: {
              cascadeConfig: { plannerConfig: { planModel: "MODEL_PLACEHOLDER_M530" } },
            },
          },
        },
      },
    }),
    "MODEL_PLACEHOLDER_M530"
  );

  let rejectConnectSend = false;
  const rpcCalls = [];
  const apiCalls = [];

  const fetchImpl = async (url, init) => {
    const body = JSON.parse(String(init?.body || "{}"));
    const method = url.split("/").pop();
    rpcCalls.push({ method, body });
    if (method === "GetCascadeTrajectory") {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            status: "CASCADE_RUN_STATUS_RUNNING",
            trajectory: { trajectoryId: "traj-v2", steps: [] },
          }),
      };
    }
    if (method === "SendUserCascadeMessage") {
      if (rejectConnectSend) {
        return { ok: false, status: 503, text: async () => "unavailable" };
      }
      return { ok: true, status: 200, text: async () => "{}" };
    }
    return { ok: false, status: 404, text: async () => "" };
  };

  try {
    const adapter = createAntigravityAdapter({
      homeDir: tmpHome,
      brainDir,
      findLsExe: () => "language_server.exe",
      findAgyCli: () => "",
      fetchImpl,
      resolveLiveHubCatalog: false,
      execAgentApi: async (_bin, args) => {
        apiCalls.push(args);
        assert.ok(!args.includes("--as-user"), "must never pass --as-user");
        if (args[1] === "get-conversation-metadata") {
          return { stdout: JSON.stringify(ag2Meta), stderr: "" };
        }
        return { stdout: "ok", stderr: "" };
      },
    });

    // 1. Default pushMessage (asUser !== false) extracts AG 2.0 builtinAgent.model and calls SendUserCascadeMessage
    const pushed = await adapter.pushMessage({
      targetId: agSid,
      message: "Hello visible user bubble",
      title: "User Prompt",
    });
    assert.equal(pushed.delivered, true);
    assert.equal(pushed.transport, "agentapi_connectrpc");
    assert.equal(pushed.asUser, true);
    assert.equal(pushed.foregroundVisible, true);
    const sendCall = rpcCalls.find((c) => c.method === "SendUserCascadeMessage");
    assert.ok(sendCall);
    assert.equal(sendCall.body.cascadeId, agSid);
    assert.equal(sendCall.body.items[0].text, "Hello visible user bubble");
    assert.equal(sendCall.body.cascadeConfig.plannerConfig.planModel, "MODEL_PLACEHOLDER_M535");

    // 2. steer also extracts AG 2.0 builtinAgent.model
    rpcCalls.length = 0;
    const steered = await adapter.steer({ targetId: agSid, message: "Adjust plan" });
    assert.equal(steered.steered, true);
    assert.equal(steered.transport, "agentapi_connectrpc");
    const steerSend = rpcCalls.find((c) => c.method === "SendUserCascadeMessage");
    assert.equal(steerSend?.body?.cascadeConfig?.plannerConfig?.planModel, "MODEL_PLACEHOLDER_M535");

    // 3. asUser: false skips SendUserCascadeMessage and calls plain agentapi send-message directly
    rpcCalls.length = 0;
    apiCalls.length = 0;
    const asAgent = await adapter.pushMessage({
      targetId: agSid,
      message: "Internal agent notice",
      asUser: false,
    });
    assert.equal(asAgent.delivered, true);
    assert.equal(asAgent.transport, "agentapi");
    assert.equal(asAgent.asUser, false);
    assert.equal(rpcCalls.length, 0);
    assert.equal(apiCalls.length, 1);
    assert.equal(apiCalls[0][1], "send-message");
    assert.ok(!apiCalls[0].includes("--as-user"));

    // 4. ConnectRPC failure degrades smoothly to plain agentapi send-message (no --as-user)
    rejectConnectSend = true;
    apiCalls.length = 0;
    const degraded = await adapter.pushMessage({
      targetId: agSid,
      message: "Fallback after RPC failure",
    });
    assert.equal(degraded.delivered, true);
    assert.equal(degraded.transport, "agentapi");
    assert.ok(apiCalls.some((a) => a[1] === "send-message" && !a.includes("--as-user")));
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("Official agy CLI is preferred for model catalog & quota probing, with hub_*.json fallback and Pure Official ACP Mode isolation", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ag-official-first-"));
  const daemonDir = path.join(tmpHome, ".gemini", "antigravity", "daemon");
  fs.mkdirSync(daemonDir, { recursive: true });
  fs.writeFileSync(
    path.join(daemonDir, "hub_live.json"),
    JSON.stringify({ httpPort: 54401, csrfToken: "csrf-live", pid: process.pid })
  );

  try {
    // --- A. Model catalog: agy models preferred over hub_*.json ---
    let hubFetchCalls = 0;
    let agyModelsCalls = 0;
    const mockFetchHubModels = async () => {
      hubFetchCalls += 1;
      return {
        ok: true,
        json: async () => ({
          clientModelConfigs: [
            { label: "Gemini Hub Fallback (High)", modelOrAlias: { model: "MODEL_PLACEHOLDER_M599" } },
          ],
        }),
      };
    };

    const cliFirstCatalog = await getEngineModelCatalog({
      homeDir: tmpHome,
      force: true,
      findAgyBin: () => "mock-agy-cli-1",
      fetchImpl: mockFetchHubModels,
      execFileFn: async (_bin, args, opts) => {
        agyModelsCalls += 1;
        assert.deepEqual(args, ["models"]);
        assert.equal(opts.env.AGY_CLI_DISABLE_AUTO_UPDATE, "true");
        return { stdout: "gemini-4-neon-high\tGemini 4 Neon (High)\nclaude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)\n" };
      },
    });
    assert.equal(agyModelsCalls, 1);
    assert.equal(hubFetchCalls, 0, "hub_*.json / ConnectRPC must not be called when agy models succeeds");
    assert.ok(cliFirstCatalog.antigravity.models.some((m) => m.id === "gemini-4-neon-high"));

    // --- B. Model catalog fallback to hub_*.json when agy CLI fails ---
    const fallbackCatalog = await getEngineModelCatalog({
      homeDir: tmpHome,
      force: true,
      findAgyBin: () => "mock-agy-cli-fail",
      fetchImpl: mockFetchHubModels,
      execFileFn: async () => {
        throw new Error("agy models failed");
      },
    });
    assert.ok(hubFetchCalls >= 1, "should fall back to hub_*.json ConnectRPC when agy CLI fails");
    assert.ok(fallbackCatalog.antigravity.models.length >= 1);

    // --- C. Model catalog in Pure Official ACP Mode: zero hub_*.json / ConnectRPC even if agy CLI fails ---
    hubFetchCalls = 0;
    const acpOnlyCatalog = await getEngineModelCatalog({
      homeDir: tmpHome,
      env: { ...process.env, LOCALMCP_AGY_OFFICIAL_ACP_ONLY: "1" },
      force: true,
      findAgyBin: () => "mock-agy-cli-fail-acp",
      fetchImpl: mockFetchHubModels,
      execFileFn: async () => {
        throw new Error("agy models unavailable");
      },
    });
    assert.equal(hubFetchCalls, 0, "Pure Official ACP Mode must never call hub ConnectRPC");
    assert.equal(acpOnlyCatalog.antigravity.models.length, 0);

    // --- D. Quota probing uses the running Hub without launching the CLI ---
    let quotaHubCalls = 0;
    let quotaCliCalls = 0;
    const mockFetchHubQuota = async (url) => {
      quotaHubCalls += 1;
      if (String(url).endsWith("/RetrieveUserQuotaSummary")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ response: { groups: [{
          displayName: "Gemini Models", buckets: [
            { bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.5 },
            { bucketId: "gemini-5h", window: "5h", remainingFraction: 0.85 },
          ],
        }] } }) };
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            userStatus: {
              planStatus: { planInfo: { planName: "Pro" } },
              cascadeModelConfigData: {
                clientModelConfigs: [
                  { label: "Gemini 4 Neon", quotaInfo: { remainingFraction: 0.5, resetTime: "2026-12-20T00:00:00Z" } },
                ],
              },
            },
          }),
      };
    };

    // --- D. Hub returns both windows even when the CLI is installed ---
    const hubFirstQuota = await collectAntigravityQuota({
      homeDir: tmpHome,
      agProbe: { hasAgyCli: true, executable: "mock-agy-quota" },
      fetchFn: mockFetchHubQuota,
      execFileFn: async () => {
        quotaCliCalls += 1;
        throw new Error("the live Hub must not spawn the CLI");
      },
    });
    assert.equal(quotaHubCalls, 2);
    assert.equal(quotaCliCalls, 0);
    assert.equal(hubFirstQuota.quotaStatus, "ok");
    assert.equal(hubFirstQuota.groups[0].buckets[0].remainingPercent, 50);
    assert.equal(hubFirstQuota.groups[0].buckets[0].window, "weekly");
    assert.equal(hubFirstQuota.groups[0].buckets[1].remainingPercent, 85);
    assert.equal(hubFirstQuota.groups[0].buckets[1].window, "5h");

    // --- E. Fallback to agy usage --json when local Hub fails (using isolated temp cwd) ---
    let cliCwdSeen = "";
    const cliFallbackQuota = await collectAntigravityQuota({
      homeDir: tmpHome,
      agProbe: { hasAgyCli: true, executable: "mock-agy-quota-fallback" },
      fetchFn: async () => ({ ok: false, status: 503, text: async () => "" }),
      execFileFn: async (_bin, args, opts) => {
        quotaCliCalls += 1;
        assert.deepEqual(args, ["usage", "--json"]);
        assert.equal(opts.env.AGY_CLI_DISABLE_AUTO_UPDATE, "true");
        cliCwdSeen = opts.cwd || "";
        return {
          stdout: JSON.stringify({
            command: {
              data: {
                groups: [
                  {
                    name: "Gemini Models",
                    buckets: [{ id: "gemini-5h", name: "Five Hour", window: "5h", remaining_fraction: 0.85 }],
                  },
                ],
              },
            },
          }),
        };
      },
    });
    assert.equal(quotaCliCalls, 1);
    assert.ok(cliCwdSeen.includes("localmcp-agy-probe"), `expected isolated temp cwd, got ${cliCwdSeen}`);
    assert.equal(cliFallbackQuota.quotaStatus, "ok");
    assert.equal(cliFallbackQuota.groups[0].buckets[0].remainingPercent, 85);

    // --- F. Quota in Pure Official ACP Mode: zero hub_*.json / ConnectRPC ---
    quotaHubCalls = 0;
    const acpOnlyQuota = await collectAntigravityQuota({
      homeDir: tmpHome,
      env: { ...process.env, LOCALMCP_AGY_OFFICIAL_ACP_ONLY: "1" },
      agProbe: { hasAgyCli: true, executable: "mock-agy-quota-fail-acp" },
      fetchFn: mockFetchHubQuota,
      execFileFn: async () => {
        throw new Error("agy usage failed");
      },
    });
    assert.equal(quotaHubCalls, 0, "Pure Official ACP Mode must never call hub quota ConnectRPC");
    assert.equal(acpOnlyQuota.quotaStatus, "unavailable");

    // --- G. Antigravity adapter in Pure Official ACP Mode: zero hub reads, zero ConnectRPC, zero agentapi ---
    let hubReadCount = 0;
    let rpcCallCount = 0;
    let agentApiCallCount = 0;
    const spawned = [];
    const acpAdapter = createAntigravityAdapter({
      homeDir: tmpHome,
      env: { ...process.env, LOCALMCP_AGY_OFFICIAL_ACP_ONLY: "1" },
      findLsExe: () => "language_server.exe",
      findAgyCli: () => "agy.exe",
      findActiveHub: () => {
        hubReadCount += 1;
        return { pid: process.pid, httpPort: 54401, csrfToken: "csrf-live" };
      },
      fetchImpl: async () => {
        rpcCallCount += 1;
        throw new Error("must not call ConnectRPC");
      },
      execAgentApi: async () => {
        agentApiCallCount += 1;
        throw new Error("must not call agentapi");
      },
      spawnCli: (opts) => {
        spawned.push(opts);
        return { pid: 99999 };
      },
    });

    const probed = acpAdapter.probe();
    assert.equal(probed.transport, "acp");
    assert.equal(probed.available, true);
    assert.equal(probed.foregroundPush, false);
    assert.equal(hubReadCount, 0);

    const steerRes = await acpAdapter.steer({
      targetId: "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
      message: "steer test",
    });
    assert.equal(steerRes.supported, false);
    assert.equal(steerRes.reason, "antigravity_official_acp_only");

    const pushRes = await acpAdapter.pushMessage({
      targetId: "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
      message: "acp follow-up",
    });
    assert.equal(pushRes.delivered, true);
    assert.equal(pushRes.transport, "agy_cli");
    assert.equal(spawned.length, 1);
    assert.equal(hubReadCount, 0);
    assert.equal(rpcCallCount, 0);
    assert.equal(agentApiCallCount, 0);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("extractAntigravityLiveInteraction ignores stale WAITING step when cascade runStatus is terminal IDLE", () => {
  const staleTraj = {
    status: "CASCADE_RUN_STATUS_IDLE",
    trajectory: {
      trajectoryId: "traj-idle-1",
      steps: [
        {
          type: "CORTEX_STEP_TYPE_VIEW_FILE",
          status: "CORTEX_STEP_STATUS_WAITING",
          requestedInteraction: {
            permission: {
              resource: { action: "read_file", target: "/tmp/package.json" },
            },
          },
        },
      ],
    },
  };
  const live = extractAntigravityLiveInteraction(staleTraj, "b18cfe98-22ae-4122-a823-e59b4cff16d8");
  assert.equal(live.waiting, false);
  assert.equal(live.running, false);
  assert.equal(live.idle, true);
  assert.equal(live.stepIndex, -1);
  assert.equal(live.pendingPermission, null);
  assert.equal(live.pendingQuestion, null);
});

test("formatAntigravityRpcErrorMessage strips raw ConnectRPC JSON envelope and error ID", () => {
  const rawErr = new Error(
    'ConnectRPC HandleCascadeUserInteraction HTTP 500: {"code":"unknown","message":"input not registered for step 6 (error ID: f2ccec40eb994939a9e3d7358e9c2e94)"}'
  );
  assert.equal(isAntigravityInputNotRegisteredError(rawErr), true);
  assert.equal(formatAntigravityRpcErrorMessage(rawErr), "input not registered for step 6");
});

test("respondToInteraction gracefully recovers on HTTP 500 input not registered for step N", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ag-stale-int-test-"));
  const daemonDir = path.join(tmpHome, ".gemini", "antigravity", "daemon");
  fs.mkdirSync(daemonDir, { recursive: true });
  fs.writeFileSync(
    path.join(daemonDir, "hub_test.json"),
    JSON.stringify({ httpPort: 54322, csrfToken: "test-csrf", pid: process.pid })
  );

  const sid = "b18cfe98-22ae-4122-a823-e59b4cff16d8";
  const trajId = "1a12fec2-7c34-423d-a7ab-a8e939e63817";
  let scenario = "canceled";
  let cancelCalls = 0;

  const fetchImpl = async (url) => {
    if (url.endsWith("/HandleCascadeUserInteraction")) {
      return {
        ok: false,
        status: 500,
        text: async () =>
          '{"code":"unknown","message":"input not registered for step 6 (error ID: f2ccec40eb994939a9e3d7358e9c2e94)"}',
      };
    }
    if (url.endsWith("/CancelCascadeInvocation")) {
      cancelCalls += 1;
      return { ok: true, status: 200, text: async () => "{}" };
    }
    if (url.endsWith("/GetCascadeTrajectory")) {
      const steps = Array.from({ length: 7 }, () => ({
        type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
        status: "CORTEX_STEP_STATUS_DONE",
      }));
      if (scenario === "canceled") {
        steps[6] = { type: "CORTEX_STEP_TYPE_VIEW_FILE", status: "CORTEX_STEP_STATUS_CANCELED" };
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ status: "CASCADE_RUN_STATUS_IDLE", trajectory: { trajectoryId: trajId, steps } }),
        };
      }
      if (scenario === "done") {
        steps[6] = { type: "CORTEX_STEP_TYPE_VIEW_FILE", status: "CORTEX_STEP_STATUS_DONE" };
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ status: "CASCADE_RUN_STATUS_RUNNING", trajectory: { trajectoryId: trajId, steps } }),
        };
      }
      steps[6] = {
        type: "CORTEX_STEP_TYPE_VIEW_FILE",
        status: "CORTEX_STEP_STATUS_WAITING",
        requestedInteraction: { permission: { resource: { action: "read_file", target: "/tmp/package.json" } } },
      };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ status: "CASCADE_RUN_STATUS_RUNNING", trajectory: { trajectoryId: trajId, steps } }),
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    const adapter = createAntigravityAdapter({ homeDir: tmpHome, fetchImpl });

    // 1. Step 6 already canceled / cascade idle -> clean stale result without raw HTTP 500 JSON
    scenario = "canceled";
    const resCanceled = await adapter.respondToInteraction({
      sessionId: sid,
      trajectoryId: trajId,
      stepIndex: 6,
      interactionType: "permission",
      optionId: "allow_once",
      allow: true,
    });
    assert.equal(resCanceled.ok, false);
    assert.equal(resCanceled.stale, true);
    assert.equal(resCanceled.code, "interaction_expired");
    assert.equal(resCanceled.error.includes("HTTP 500"), false);
    assert.equal(resCanceled.error.includes("error ID"), false);

    // 2. Step 6 already accepted/done -> treat as alreadyResolved success
    scenario = "done";
    const resDone = await adapter.respondToInteraction({
      sessionId: sid,
      trajectoryId: trajId,
      stepIndex: 6,
      interactionType: "permission",
      optionId: "allow_once",
      allow: true,
    });
    assert.equal(resDone.ok, true);
    assert.equal(resDone.alreadyResolved, true);

    // 3. Step 6 orphaned WAITING + Allow -> clean stale error (must not fake approval or cancel)
    scenario = "orphaned_waiting";
    cancelCalls = 0;
    const resOrphanAllow = await adapter.respondToInteraction({
      sessionId: sid,
      trajectoryId: trajId,
      stepIndex: 6,
      interactionType: "permission",
      optionId: "allow_once",
      allow: true,
    });
    assert.equal(resOrphanAllow.ok, false);
    assert.equal(resOrphanAllow.stale, true);
    assert.equal(resOrphanAllow.code, "input_not_registered");
    assert.equal(cancelCalls, 0);

    // 4. Step 6 orphaned WAITING + Deny/Cancel -> falls back cleanly to CancelCascadeInvocation
    const resOrphanDeny = await adapter.respondToInteraction({
      sessionId: sid,
      trajectoryId: trajId,
      stepIndex: 6,
      interactionType: "permission",
      optionId: "deny",
      allow: false,
    });
    assert.equal(resOrphanDeny.ok, true);
    assert.equal(resOrphanDeny.cancelledViaFallback, true);
    assert.equal(cancelCalls, 1);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("extractAntigravityLiveInteraction keeps running on active non-daemon background task when cascade is IDLE", () => {
  const sid = "81327c65-2690-4403-9251-a2b9288f7c93";

  // 1. Non-daemon background command running in current turn while top-level status is IDLE -> running: true
  const bgRunningTraj = {
    status: "CASCADE_RUN_STATUS_IDLE",
    trajectory: {
      trajectoryId: "traj-bg-1",
      steps: [
        { type: "CORTEX_STEP_TYPE_USER_INPUT", status: "CORTEX_STEP_STATUS_DONE" },
        {
          type: "CORTEX_STEP_TYPE_RUN_COMMAND",
          status: "CORTEX_STEP_STATUS_RUNNING",
          taskDetails: {
            id: `${sid}/task-67`,
            title: "Inspect remote subscription config",
          },
          metadata: {
            toolCall: {
              name: "run_command",
              argumentsJson: JSON.stringify({ CommandLine: "ssh host check", WaitMsBeforeAsync: 10000 }),
            },
          },
        },
        { type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE", status: "CORTEX_STEP_STATUS_DONE" },
      ],
    },
  };
  const liveBg = extractAntigravityLiveInteraction(bgRunningTraj, sid);
  assert.equal(liveBg.running, true);
  assert.equal(liveBg.idle, false);
  assert.equal(liveBg.waiting, false);
  assert.equal(liveBg.activeBackgroundTasks.length, 1);
  assert.equal(liveBg.activeBackgroundTasks[0].taskId, `${sid}/task-67`);

  // 2. Daemon background task (isDaemon: true) must NOT keep cascade running
  const daemonTraj = {
    status: "CASCADE_RUN_STATUS_IDLE",
    trajectory: {
      trajectoryId: "traj-daemon-1",
      steps: [
        { type: "CORTEX_STEP_TYPE_USER_INPUT", status: "CORTEX_STEP_STATUS_DONE" },
        {
          type: "CORTEX_STEP_TYPE_RUN_COMMAND",
          status: "CORTEX_STEP_STATUS_RUNNING",
          taskDetails: {
            id: `${sid}/task-90`,
            title: "Start local preview daemon",
            isDaemon: true,
          },
          metadata: {
            toolCall: {
              name: "run_command",
              argumentsJson: JSON.stringify({ CommandLine: "node server.mjs", IsDaemon: true }),
            },
          },
        },
        { type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE", status: "CORTEX_STEP_STATUS_DONE" },
      ],
    },
  };
  const liveDaemon = extractAntigravityLiveInteraction(daemonTraj, sid);
  assert.equal(liveDaemon.running, false);
  assert.equal(liveDaemon.idle, true);
  assert.equal(liveDaemon.activeBackgroundTasks.length, 0);

  // 3. Stale running step from an earlier turn (before latest USER_INPUT) must NOT block current turn
  const oldTurnTraj = {
    status: "CASCADE_RUN_STATUS_IDLE",
    trajectory: {
      trajectoryId: "traj-old-1",
      steps: [
        { type: "CORTEX_STEP_TYPE_USER_INPUT", status: "CORTEX_STEP_STATUS_DONE" },
        {
          type: "CORTEX_STEP_TYPE_RUN_COMMAND",
          status: "CORTEX_STEP_STATUS_RUNNING",
          taskDetails: { id: `${sid}/task-10`, title: "Old background job" },
        },
        { type: "CORTEX_STEP_TYPE_USER_INPUT", status: "CORTEX_STEP_STATUS_DONE" },
        { type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE", status: "CORTEX_STEP_STATUS_DONE" },
      ],
    },
  };
  const liveOld = extractAntigravityLiveInteraction(oldTurnTraj, sid);
  assert.equal(liveOld.running, false);
  assert.equal(liveOld.idle, true);
});

test("antigravity adapter inspect waits for background command and active subagent before completing", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ag-inspect-bg-"));
  const daemonDir = path.join(tmpHome, ".gemini", "antigravity", "daemon");
  const brainDir = path.join(tmpHome, ".gemini", "antigravity", "brain");
  const parentSid = "81327c65-2690-4403-9251-a2b9288f7c93";
  const subSid = "4ce96fbd-3f54-449e-ae8f-0fea9df9e082";
  const parentLogsDir = path.join(brainDir, parentSid, ".system_generated", "logs");
  fs.mkdirSync(daemonDir, { recursive: true });
  fs.mkdirSync(parentLogsDir, { recursive: true });
  fs.writeFileSync(
    path.join(daemonDir, "hub_test.json"),
    JSON.stringify({ httpPort: 54325, csrfToken: "test-csrf", pid: process.pid })
  );

  const parentTranscript = path.join(parentLogsDir, "transcript.jsonl");
  const writeParent = (entries) => {
    fs.writeFileSync(parentTranscript, entries.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
  };

  let phase = "bg_running";

  const fetchImpl = async (url, init) => {
    const body = JSON.parse(String(init?.body || "{}"));
    if (url.endsWith("/GetCascadeTrajectory") && body.cascadeId === parentSid) {
      if (phase === "bg_running") {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              status: "CASCADE_RUN_STATUS_IDLE",
              trajectory: {
                trajectoryId: "traj-parent",
                steps: [
                  { type: "CORTEX_STEP_TYPE_USER_INPUT", status: "CORTEX_STEP_STATUS_DONE" },
                  {
                    type: "CORTEX_STEP_TYPE_RUN_COMMAND",
                    status: "CORTEX_STEP_STATUS_RUNNING",
                    taskDetails: { id: `${parentSid}/task-67`, title: "SSH check" },
                  },
                  { type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE", status: "CORTEX_STEP_STATUS_DONE" },
                ],
              },
            }),
        };
      }
      if (phase === "subagent_running") {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              status: "CASCADE_RUN_STATUS_IDLE",
              trajectory: {
                trajectoryId: "traj-parent",
                steps: [
                  { type: "CORTEX_STEP_TYPE_USER_INPUT", status: "CORTEX_STEP_STATUS_DONE" },
                  {
                    type: "CORTEX_STEP_TYPE_INVOKE_SUBAGENT",
                    status: "CORTEX_STEP_STATUS_DONE",
                    invokeSubagent: { results: [{ conversationId: subSid }] },
                  },
                  { type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE", status: "CORTEX_STEP_STATUS_DONE" },
                ],
              },
            }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            status: "CASCADE_RUN_STATUS_IDLE",
            trajectory: {
              trajectoryId: "traj-parent",
              steps: [
                { type: "CORTEX_STEP_TYPE_USER_INPUT", status: "CORTEX_STEP_STATUS_DONE" },
                {
                  type: "CORTEX_STEP_TYPE_RUN_COMMAND",
                  status: "CORTEX_STEP_STATUS_DONE",
                  taskDetails: { id: `${parentSid}/task-67`, title: "SSH check" },
                },
                {
                  type: "CORTEX_STEP_TYPE_SYSTEM_MESSAGE",
                  status: "CORTEX_STEP_STATUS_DONE",
                  systemMessage: { sender: subSid, content: "Subagent done" },
                },
                { type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE", status: "CORTEX_STEP_STATUS_DONE" },
              ],
            },
          }),
      };
    }
    if (url.endsWith("/GetCascadeTrajectory") && body.cascadeId === subSid) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            status: phase === "subagent_running" ? "CASCADE_RUN_STATUS_RUNNING" : "CASCADE_RUN_STATUS_IDLE",
            trajectory: {
              trajectoryId: "traj-sub",
              steps: [
                {
                  type: "CORTEX_STEP_TYPE_GENERIC",
                  status: phase === "subagent_running" ? "CORTEX_STEP_STATUS_RUNNING" : "CORTEX_STEP_STATUS_DONE",
                },
              ],
            },
          }),
      };
    }
    return { ok: true, status: 200, text: async () => "{}" };
  };

  try {
    const adapter = createAntigravityAdapter({
      homeDir: tmpHome,
      fetchImpl,
      execAgentApi: async () => ({ stdout: '{"running":false}', stderr: "" }),
    });

    const baseTask = {
      taskId: "tsk_test_bg_1",
      engine: "antigravity",
      sessionId: parentSid,
      status: "working",
      dispatchedAtMs: Date.now() - 5_000,
      baselineLineCount: 0,
    };

    // Phase 1: background command running -> inspect stays working with interim summary
    writeParent([
      { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "Fix subscription" },
      {
        step_index: 1,
        source: "MODEL",
        type: "GENERIC",
        status: "RUNNING",
        content: `Tool is running as a background task with task id: ${parentSid}/task-67`,
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        content: "Checking sub.quietphoenix.top, will summarize soon.",
      },
    ]);
    const res1 = await adapter.inspect(baseTask);
    assert.equal(res1.status, "working");
    assert.match(res1.statusMessage, /Checking sub\.quietphoenix\.top/);

    // Phase 2: parent spawned subagent and went IDLE while subagent is still RUNNING -> inspect stays working
    phase = "subagent_running";
    writeParent([
      { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "Investigate" },
      {
        step_index: 1,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        content: `Created the following subagent:\n{"conversationId":"${subSid}"}`,
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        content: "Dispatched researcher subagent, awaiting report.",
      },
    ]);
    const res2 = await adapter.inspect(baseTask);
    assert.equal(res2.status, "working");
    assert.match(res2.statusMessage, /Dispatched researcher subagent/);

    // A completed planner response alone does not establish which task produced it.
    phase = "done";
    writeParent([
      { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "Fix subscription" },
      {
        step_index: 1,
        source: "MODEL",
        type: "GENERIC",
        status: "RUNNING",
        content: `Tool is running as a background task with task id: ${parentSid}/task-67`,
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        content: "Checking sub.quietphoenix.top, will summarize soon.",
      },
      {
        step_index: 3,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-18T01:14:00Z sender=${parentSid}/task-67 priority=MESSAGE_PRIORITY_HIGH content=Task id "${parentSid}/task-67" finished with result:\nOK\n</SYSTEM_MESSAGE>`,
      },
      {
        step_index: 4,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        content: "Fixed! Updated Google Play CDN rules to US-AI group.",
      },
    ]);
    const res3 = await adapter.inspect(baseTask);
    assert.equal(res3.status, "input_required");
    assert.match(res3.statusMessage, /无法确认/);

    for (const entries of [
      [
        { source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "Unrelated manual turn" },
        { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Other turn finished" },
      ],
      [
        { source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "Quoted [Task tsk_test_bg_1]" },
        { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Quoted task finished" },
      ],
    ]) {
      writeParent(entries);
      const ambiguous = await adapter.inspect(baseTask);
      assert.equal(ambiguous.status, "input_required");
      assert.match(ambiguous.statusMessage, /无法确认/);
    }
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("Antigravity queue and live views share summaries and never read a long running history", async (t) => {
  const sid = "11111111-2222-4333-8444-555555555551";
  const brainDir = fs.mkdtempSync(path.join(os.tmpdir(), "ag-probe-"));
  t.after(() => fs.rmSync(brainDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(brainDir, sid));
  const calls = [];
  const meta = {
    trajectoryId: "long", status: "CASCADE_RUN_STATUS_RUNNING", stepCount: 6885, lastUserInputStepIndex: 6716,
  };
  const adapter = createAntigravityAdapter({
    brainDir,
    findActiveHub: () => ({ httpPort: 51999, csrfToken: "test" }),
    fetchImpl: async (url, init) => {
      const method = url.split("/").pop();
      calls.push(method);
      if (method === "GetAllCascadeTrajectories") return Response.json({ trajectorySummaries: { [sid]: meta } });
      if (method === "GetCascadeTrajectorySteps") {
        const { stepOffset } = JSON.parse(init.body);
        if (meta.status.endsWith("IDLE")) {
          assert.equal(stepOffset, 6716);
          return Response.json({ steps: [{ status: "CORTEX_STEP_STATUS_RUNNING", taskDetails: { id: "job" } }] });
        }
        assert.equal(stepOffset, 6869);
        return Response.json({ steps: [{}, {
          status: "CORTEX_STEP_STATUS_WAITING",
          requestedInteraction: { runCommand: { proposedCommandLine: "echo hi" } },
        }] });
      }
      throw new Error("Unexpected full trajectory");
    },
  });
  const status = await adapter.getSessionStatus(sid, { busyOnly: true });
  assert.equal(status.busy, true);
  assert.deepEqual(calls.splice(0), ["GetAllCascadeTrajectories"]);
  const [live, all] = await Promise.all([adapter.getLiveInteraction(sid), adapter.getAllLiveStatuses()]);
  assert.equal(live.pendingPermission.stepIndex, 6870);
  assert.equal(all.bySessionId.get(sid).pendingPermission.requestId, "long:6870");
  assert.deepEqual(calls.splice(0), ["GetAllCascadeTrajectories", "GetCascadeTrajectorySteps"]);
  meta.status = "CASCADE_RUN_STATUS_IDLE";
  const idle = await adapter.getLiveInteraction(sid);
  assert.equal(idle.activeBackgroundTasks[0].stepIndex, 6716);
  assert.equal(idle.running, true);
  assert.deepEqual(calls, ["GetAllCascadeTrajectories", "GetCascadeTrajectorySteps"]);
});

test("Antigravity legacy probe stops decoding oversize bodies and releases the pending request", async () => {
  let cancelled = false;
  let tooBig = true;
  const adapter = createAntigravityAdapter({
    findActiveHub: () => ({ httpPort: 51999, csrfToken: "test" }),
    fetchImpl: async (url) => {
      if (url.endsWith("/GetAllCascadeTrajectories")) return Response.json({});
      if (!tooBig) return Response.json({ status: "CASCADE_RUN_STATUS_IDLE", trajectory: { steps: [] } });
      return new Response(new ReadableStream({
        pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
        cancel() { cancelled = true; },
      }));
    },
  });
  const sid = "11111111-2222-4333-8444-555555555551";
  await assert.rejects(adapter.getLiveInteraction(sid), /response too large/);
  assert.equal(cancelled, true);
  tooBig = false;
  assert.equal((await adapter.getLiveInteraction(sid)).idle, true);
});

test("Long-session queue polling leaves CPU and HTTP tools/list responsive", async (t) => {
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const { handleClassicStatelessRpc } = await import("../../src/core/protocol.js");
  const { createToolRegistry } = await import("../../src/tools/registry.js");
  const sid = "11111111-2222-4333-8444-555555555551";
  const brainDir = fs.mkdtempSync(path.join(os.tmpdir(), "ag-mcp-"));
  t.after(() => fs.rmSync(brainDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(brainDir, sid));
  let summaries = 0;
  let historyReads = 0;
  const adapter = createAntigravityAdapter({
    brainDir,
    findActiveHub: () => ({ httpPort: 51999, csrfToken: "test" }),
    fetchImpl: async (url) => {
      if (!url.endsWith("/GetAllCascadeTrajectories")) {
        historyReads++;
        throw new Error("Queue polling must not decode the full history");
      }
      summaries++;
      return Response.json({ trajectorySummaries: {
        [sid]: { status: "CASCADE_RUN_STATUS_RUNNING", trajectoryId: "long", stepCount: 7000 },
      } });
    },
  });
  const state = { platform: "win32" };
  const registry = createToolRegistry({ config: { state } });
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    await handleClassicStatelessRpc(req, res, JSON.parse(body), registry, { kind: "secret-key" }, state);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.address().port + "/mcp";
  const times = [];
  const cpu = process.cpuUsage();
  for (let id = 1; id <= 30; id++) {
    const start = performance.now();
    const [status, reply] = await Promise.all([
      adapter.getSessionStatus(sid, { busyOnly: true }),
      fetch(url, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list" }),
        signal: AbortSignal.timeout(5000),
      }).then((r) => r.json()),
    ]);
    times.push(performance.now() - start);
    assert.equal(status.busy, true);
    assert.equal(reply.id, id);
    assert.ok(reply.result.tools.some((tool) => tool.name === "computer_status"));
  }
  const { user, system } = process.cpuUsage(cpu);
  const cpuMs = (user + system) / 1000;
  const p95 = times.sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1];
  t.diagnostic("30 polls and tools/list CPU ms=" + cpuMs + " p95 ms=" + p95.toFixed(1));
  assert.equal(summaries, 30);
  assert.equal(historyReads, 0);
  // Leave headroom for slow shared CI runners. Full-history GC took seconds per poll.
  assert.ok(cpuMs < 2000, "Unexpected polling CPU cost: " + cpuMs);
  assert.ok(p95 < 500, "Unexpected tools/list p95: " + p95);
});
