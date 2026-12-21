import assert from "node:assert/strict";
import test from "node:test";
import { okResult } from "../../src/core/protocol.js";
import { createToolRegistry } from "../../src/tools/registry.js";
import { COMPUTER_ACTIONS, READONLY_COMPUTER_ACTIONS, createComputerTool } from "../../src/tools/computer.js";
import { classifyToolPermission } from "../../src/peers/mcp-gateway.js";
import { isIdempotentPeerRpc } from "../../src/peers/transport.js";

const LEGACY_HIDDEN_TOOLS = [
  "take_screenshot",
  "open_target",
  "get_cursor_position",
  "move_mouse",
  "mouse_click",
  "press_keys",
  "type_text",
  "desktop_inspect",
  "desktop_act",
];

function makeMockAuth({ allowGui = true, allowScreenshot = true, allowOpen = true } = {}) {
  return {
    requireControlAuth() {},
    requireReadAuth() {},
    requireCapability(cap) {
      if (cap === "ALLOW_GUI" && !allowGui) throw new Error("ALLOW_GUI disabled");
      if (cap === "ALLOW_SCREENSHOT" && !allowScreenshot) throw new Error("ALLOW_SCREENSHOT disabled");
      if (cap === "ALLOW_OPEN" && !allowOpen) throw new Error("ALLOW_OPEN disabled");
    },
  };
}

function makeRegistryConfig(platform, overrides = {}) {
  return {
    state: {
      platform,
      allowAgents: true,
      allowGui: true,
      allowScreenshot: true,
      allowOpen: true,
      permissions: {
        ALLOW_READ: true,
        ALLOW_WRITES: true,
        ALLOW_WRITE: true,
        ALLOW_SHELL: true,
        ALLOW_EXEC: true,
        ALLOW_GUI: true,
        ALLOW_SCREEN: true,
        ALLOW_SCREENSHOT: true,
        ALLOW_OPEN: true,
        ALLOW_AGENT: true,
        ALLOW_AGENTS: true,
        ALLOW_APPLESCRIPT: true,
        ALLOW_BRIDGE: true,
      },
      allowedRoots: [],
      ...overrides,
    },
    isReadOnlyMode() {
      return !this.state.allowWrites && !this.state.allowShell && !this.state.allowUnsafeShell;
    },
    getCapabilities() {
      return { oauth: true };
    },
  };
}

function makeUnitDeps(platform = "win32", extra = {}) {
  const calls = [];
  const rec = (tag) => ({
    handler: async (args) => {
      calls.push({ tag, args });
      if (tag === "screenshot") {
        return {
          content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/png" }],
          structuredContent: { ok: true, window_id: args.window_id || null },
        };
      }
      return okResult(JSON.stringify({ ok: true, tag, args }), { ok: true, tag, args });
    },
  });
  const config = {
    state: { platform, allowGui: true, allowScreenshot: true, allowOpen: true },
    isReadOnlyMode() {
      return true;
    },
  };
  const auth = makeMockAuth(extra.authOpts);
  const execCalls = [];
  const sleeps = [];
  const tool = createComputerTool({
    config,
    auth,
    inspect: rec("inspect"),
    act: rec("act"),
    screenshot: rec("screenshot"),
    openTarget: rec("open"),
    windowsGui: {
      cursor: rec("win_cursor"),
      move: rec("win_move"),
      click: rec("win_click"),
      key: rec("win_key"),
      type: rec("win_type"),
    },
    execFn: async (cmd, argv) => {
      execCalls.push({ cmd, argv });
      if (cmd === "xdotool" && argv[0] === "getmouselocation") {
        return { stdout: "X=120\nY=340\nSCREEN=0\n" };
      }
      if (cmd === "/usr/bin/osascript") {
        return { stdout: '{"x":55,"y":77}\n' };
      }
      return { stdout: "" };
    },
    getLinuxEnv: async () => ({ DISPLAY: ":0" }),
    sleepFn: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { tool, calls, execCalls, sleeps };
}

test("computer schema is compact, omits $ref/duplicate step props, and keeps tools/list under 15800B on all platforms", () => {
  for (const platform of ["win32", "darwin", "linux"]) {
    const registry = createToolRegistry({
      config: makeRegistryConfig(platform),
      auth: makeMockAuth(),
      audit: { async record() {} },
      agentHub: {},
      getExternalBotAdapter: async () => null,
    });
    const list = registry.descriptorsFor({ kind: "secret-key" });
    const names = list.map((d) => d.name);
    assert.ok(names.includes("computer"), `${platform} missing computer`);
    for (const legacy of LEGACY_HIDDEN_TOOLS) {
      assert.equal(names.includes(legacy), false, `${platform} leaked legacy tool ${legacy} into tools/list`);
    }
    const totalBytes = Buffer.byteLength(JSON.stringify(list), "utf8");
    assert.ok(totalBytes < 15800, `${platform} total=${totalBytes}B >= 15800B`);

    const comp = list.find((d) => d.name === "computer");
    const compBytes = Buffer.byteLength(JSON.stringify(comp), "utf8");
    assert.ok(compBytes < 1600, `${platform} computer descriptor bloated: ${compBytes}B`);
    assert.ok(comp.description.length <= 140 && comp.description.endsWith("."));
    assert.equal(comp.description.slice(0, -1).includes("."), false);
    assert.equal(comp.inputSchema.additionalProperties, false);
    assert.equal("$ref" in comp.inputSchema, false);
    assert.equal(JSON.stringify(comp.inputSchema).includes("$ref"), false);
    assert.deepEqual(comp.inputSchema.properties.arguments, { type: "object" });
    assert.deepEqual(comp.inputSchema.properties.steps, {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: { type: "object" },
    });
    assert.deepEqual(comp.inputSchema.properties.action.enum, [...COMPUTER_ACTIONS]);
  }
});

test("computer strips control_pin when pin is not required and retains it for OAuth pin flows", () => {
  const registry = createToolRegistry({
    config: makeRegistryConfig("win32", { controlPin: "1234", requireOAuthApprovalPin: true }),
    auth: makeMockAuth(),
    audit: { async record() {} },
    agentHub: {},
  });
  const secretComp = registry.descriptorsFor({ kind: "secret-key" }).find((d) => d.name === "computer");
  assert.equal(secretComp.inputSchema.properties.control_pin, undefined);
  const oauthComp = registry.descriptorsFor({ kind: "oauth" }).find((d) => d.name === "computer");
  assert.deepEqual(oauthComp.inputSchema.properties.control_pin, { type: "string" });
});

test("computer merges top-level core fields with arguments and works even when allowWrites/allowShell are off", async () => {
  const { tool, calls } = makeUnitDeps("win32");
  await tool.handler(
    {
      action: "window_state",
      pid: 42,
      arguments: { query: "Send", max_depth: 6, since: "latest", pid: 99 },
    },
    { authContext: { kind: "secret-key" } }
  );
  assert.equal(calls[0].tag, "inspect");
  assert.equal(calls[0].args.action, "window_state");
  assert.equal(calls[0].args.arguments.pid, 42);
  assert.equal(calls[0].args.arguments.query, "Send");
  assert.equal(calls[0].args.arguments.max_depth, 6);
  assert.equal(calls[0].args.arguments.since, "latest");

  await tool.handler(
    { action: "cua_tools", tool: "set_value" },
    { authContext: { kind: "secret-key" } }
  );
  assert.equal(calls[1].args.action, "describe");
  assert.deepEqual(calls[1].args.arguments, { tool: "set_value" });

  await tool.handler(
    { action: "cua_act", tool: "click", arguments: { element_token: "tok_1", delivery_mode: "background" } },
    { authContext: { kind: "secret-key" } }
  );
  assert.equal(calls[2].tag, "act");
  assert.equal(calls[2].args.tool, "click");
  assert.deepEqual(calls[2].args.arguments, { element_token: "tok_1", delivery_mode: "background" });

  await tool.handler({ action: "open", target: "https://example.com", background: true }, { authContext: { kind: "secret-key" } });
  assert.deepEqual(calls[3], { tag: "open", args: { target: "https://example.com", background: true } });

  await tool.handler({ action: "double_click", x: 10, y: 20 }, { authContext: { kind: "secret-key" } });
  assert.deepEqual(calls[4], { tag: "win_click", args: { x: 10, y: 20, button: "left", clicks: 2 } });

  await tool.handler({ action: "key", key: "ENTER", holdMs: 50 }, { authContext: { kind: "secret-key" } });
  assert.deepEqual(calls[5], { tag: "win_key", args: { keys: ["ENTER"], holdMs: 50 } });
});

test("computer dispatches linux xdotool and darwin osascript/cua actions", async () => {
  const linux = makeUnitDeps("linux");
  const cur = await linux.tool.handler({ action: "cursor" }, { authContext: { kind: "secret-key" } });
  assert.deepEqual(cur.structuredContent, { x: 120, y: 340 });
  await linux.tool.handler({ action: "right_click", x: 5, y: 6 }, { authContext: { kind: "secret-key" } });
  assert.deepEqual(linux.execCalls.slice(1).map((c) => c.argv), [
    ["mousemove", "--", "5", "6"],
    ["click", "3"],
  ]);

  const mac = makeUnitDeps("darwin");
  const macCur = await mac.tool.handler({ action: "cursor" }, { authContext: { kind: "secret-key" } });
  assert.deepEqual(macCur.structuredContent, { x: 55, y: 77 });
  await mac.tool.handler({ action: "middle_click", x: 1, y: 2 }, { authContext: { kind: "secret-key" } });
  assert.equal(mac.calls[0].tag, "act");
  assert.equal(mac.calls[0].args.tool, "click");
  assert.equal(mac.calls[0].args.arguments.button, "middle");
  assert.equal(mac.calls[0].args.arguments.scope, "desktop");
  assert.equal(mac.calls[0].args.arguments.delivery_mode, "foreground");
});

test("computer batch enforces step guards, returns trailing screenshot image, and stops on failure", async () => {
  const { tool, sleeps } = makeUnitDeps("win32");
  await assert.rejects(
    () => tool.handler({ action: "batch", steps: [{ action: "batch", steps: [] }] }, { authContext: { kind: "secret-key" } }),
    /nested steps/
  );
  await assert.rejects(
    () => tool.handler({ action: "batch", steps: [{ action: "batch" }] }, { authContext: { kind: "secret-key" } }),
    /Invalid batch step action/
  );
  await assert.rejects(
    () => tool.handler({ action: "batch", steps: [{ action: "screenshot" }, { action: "wait", wait_ms: 1 }] }, { authContext: { kind: "secret-key" } }),
    /final step/
  );
  await assert.rejects(
    () => tool.handler({ action: "batch", steps: Array.from({ length: 21 }, () => ({ action: "wait", wait_ms: 0 })) }, { authContext: { kind: "secret-key" } }),
    /at most 20/
  );
  await assert.rejects(
    () => tool.handler({ action: "batch", steps: [{ action: "wait", control_pin: "0000" }] }, { authContext: { kind: "secret-key" } }),
    /control_pin/
  );

  const okBatch = await tool.handler(
    {
      action: "batch",
      steps: [
        { action: "click", x: 10, y: 20 },
        { action: "wait", wait_ms: 25 },
        { action: "screenshot", window_id: 7 },
      ],
    },
    { authContext: { kind: "secret-key" } }
  );
  assert.equal(okBatch.isError, undefined);
  assert.deepEqual(sleeps, [25]);
  assert.equal(okBatch.content.some((c) => c.type === "image"), true);
  assert.equal(okBatch.structuredContent.results.length, 3);

  const failBatch = await tool.handler(
    {
      action: "batch",
      steps: [
        { action: "wait", wait_ms: 1 },
        { action: "click" },
        { action: "wait", wait_ms: 99 },
      ],
    },
    { authContext: { kind: "secret-key" } }
  );
  assert.equal(failBatch.isError, true);
  assert.equal(failBatch.structuredContent.failed_step, 1);
  assert.equal(failBatch.structuredContent.executed, 1);
  assert.equal(sleeps.includes(99), false);
});

test("computer enforces ALLOW_GUI and Ajv rejects invalid arguments and unknown top-level fields", async () => {
  const denied = makeUnitDeps("win32", { authOpts: { allowGui: false } });
  await assert.rejects(
    () => denied.tool.handler({ action: "click", x: 1, y: 2 }, { authContext: { kind: "secret-key" } }),
    /ALLOW_GUI disabled/
  );

  const registry = createToolRegistry({
    config: makeRegistryConfig("win32"),
    auth: makeMockAuth(),
    audit: { async record() {} },
    agentHub: {},
  });
  const badField = await registry.callTool(
    { params: { name: "computer", arguments: { action: "windows", bogus_prop: 1 } } },
    { kind: "secret-key" }
  );
  assert.equal(badField.isError, true);
});

test("mcp-gateway and transport classify computer readonly vs mutating actions identically", () => {
  for (const action of READONLY_COMPUTER_ACTIONS) {
    assert.equal(classifyToolPermission("computer", { action }).allowedInReadonly, true, action);
    assert.equal(
      isIdempotentPeerRpc({ method: "tools/call", params: { name: "computer", arguments: { action } } }),
      true,
      action
    );
  }
  for (const action of COMPUTER_ACTIONS.filter((a) => !READONLY_COMPUTER_ACTIONS.has(a))) {
    assert.equal(classifyToolPermission("computer", { action }).allowedInReadonly, false, action);
    assert.equal(
      isIdempotentPeerRpc({ method: "tools/call", params: { name: "computer", arguments: { action } } }),
      false,
      action
    );
  }
  assert.equal(classifyToolPermission("computer", {}).allowedInReadonly, false);
  assert.equal(isIdempotentPeerRpc({ method: "tools/call", params: { name: "computer", arguments: {} } }), false);
});
