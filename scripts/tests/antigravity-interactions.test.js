import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildAntigravityInteractionPayload,
  extractAntigravityLiveInteraction,
  normalizeAntigravityPresetFromEnum,
  resolveAntigravityPresetToEnum,
} from "../../src/agents/providers/antigravity-interactions.js";
import { createAntigravityAdapter } from "../../src/agents/providers/antigravity.js";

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
