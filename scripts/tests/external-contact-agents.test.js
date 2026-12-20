import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createPeerStore } from "../../src/peers/store.js";
import { createRoomService } from "../../src/rooms/service.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createAuthService } from "../../src/core/auth.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createPeerMcpGateway } from "../../src/peers/mcp-gateway.js";
import { createToolRegistry } from "../../src/tools/registry.js";

test("peerStore locks external contacts to readonly and preserves Phase 2/3 metadata", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lmcp-ext-peer-"));
  try {
    const store = createPeerStore({
      stateDir: tmpDir,
      hostname: "test-host",
      platform: "win32",
    });

    const device = store.upsertPeer({
      deviceId: "dev_own_1",
      alias: "My Laptop",
      permission: "full",
    });
    assert.equal(device.contactType, "device");
    assert.equal(device.permission, "full");

    const contact = store.upsertPeer({
      deviceId: "dev_ext_1",
      alias: "Alice Agent",
      contactType: "contact",
      permission: "full",
      contactProfile: {
        ownerLabel: "Alice",
        defaultEngine: "codex",
        defaultSessionId: "sess_abc",
        allowedEngines: ["codex", "claude"],
        note: "Frontend helper",
      },
      authScheme: "ed25519",
      publicKey: "ed25519_pub_test",
      rateLimitPerMin: 20,
    });

    assert.equal(contact.contactType, "contact");
    assert.equal(contact.permission, "readonly");
    assert.equal(contact.contactProfile.ownerLabel, "Alice");
    assert.equal(contact.contactProfile.defaultEngine, "codex");
    assert.equal(contact.contactProfile.defaultSessionId, "sess_abc");
    assert.deepEqual(contact.allowedEngines, ["codex", "claude"]);
    assert.equal(contact.authScheme, "ed25519");
    assert.equal(contact.publicKey, "ed25519_pub_test");
    assert.equal(contact.rateLimitPerMin, 20);

    assert.throws(
      () => store.updatePeer("dev_ext_1", { permission: "full" }),
      /locked to 'readonly'/i
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("roomService isolates external_contact members, blocks master assignment, and scopes task envelopes", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lmcp-ext-room-"));
  try {
    const peerStore = createPeerStore({
      stateDir: tmpDir,
      hostname: "host-a",
      platform: "win32",
    });
    peerStore.upsertPeer({
      deviceId: "peer_ext_bob",
      alias: "Bob Node",
      contactType: "contact",
      permission: "full",
    });

    const dispatched = [];
    const mockGateway = {
      async callTool(toolName, args) {
        dispatched.push({ toolName, args });
        return {
          structuredContent: { ok: true, status: "running", task: { taskId: "t_ext_1" } },
          content: [{ type: "text", text: JSON.stringify({ ok: true, status: "running", task: { taskId: "t_ext_1" } }) }],
        };
      },
      listPeers() {
        return peerStore.listPeers();
      },
    };

    const rs = createRoomService({
      peerStore,
      peerGateway: mockGateway,
      enableScheduleTimer: false,
      config: { state: { allowedRoots: [tmpDir], serverName: "HostA" } },
    });

    const created = rs.createRoom({
      title: "Cross-User Room",
      announcement: "Public sprint goal",
    });
    const roomId = created.room.id;

    assert.throws(
      () =>
        rs.bindExistingSessionMember(roomId, {
          deviceId: "peer_ext_bob",
          engine: "codex",
          alias: "bob-codex",
          setAsMaster: true,
        }),
      /cannot be assigned as room master/i
    );

    const extMember = rs.bindExistingSessionMember(roomId, {
      deviceId: "peer_ext_bob",
      engine: "codex",
      alias: "bob-codex",
    });
    assert.equal(extMember.memberOrigin, "external_contact");
    assert.equal(extMember.role, "worker");
    assert.equal(extMember.restrictedSandbox, true);
    assert.equal(extMember.cwd, "");

    assert.throws(
      () => rs.updateRoom(roomId, { masterMemberId: extMember.id }),
      /cannot be assigned as room master/i
    );

    await rs.dispatchRoomFromMcp({
      roomId,
      target: "bob-codex",
      prompt: "Review the API contract",
      fromAgent: "human",
    });

    assert.equal(dispatched.length, 1);
    const sentPrompt = String(dispatched[0]?.args?.prompt || "");
    assert.ok(sentPrompt.includes("[ROOM ANNOUNCEMENT]"));
    assert.ok(sentPrompt.includes("Public sprint goal"));
    assert.ok(sentPrompt.includes("[EXTERNAL CONTACT SCOPE]"));
    assert.ok(!sentPrompt.includes("[POLICY_ACK"));
    assert.ok(!sentPrompt.includes("[ORCHESTRATOR_ONLY"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Contacts tab and room picker separate own devices from external contacts", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lmcp-ext-ui-"));
  try {
    const mdUrl = pathToFileURL(path.resolve("src/ui/public/markdown.js")).href;
    const rawTabs = fs.readFileSync(path.resolve("src/ui/public/mobile-tabs-module.js"), "utf8");
    const patchedTabs = rawTabs.replace('"/assets/markdown.js"', JSON.stringify(mdUrl));
    const tmpTabsMod = path.join(tmpDir, "mobile-tabs.mjs");
    fs.writeFileSync(tmpTabsMod, patchedTabs, "utf8");
    const { renderMobileContactsTabMarkup } = await import(pathToFileURL(tmpTabsMod).href);

    const rawSide = fs.readFileSync(path.resolve("src/ui/public/room-side-module.js"), "utf8");
    const patchedSide = rawSide.replace('"/assets/markdown.js"', JSON.stringify(mdUrl));
    const tmpSideMod = path.join(tmpDir, "room-side.mjs");
    fs.writeFileSync(tmpSideMod, patchedSide, "utf8");
    const { renderRoomModalsMarkup } = await import(pathToFileURL(tmpSideMod).href);

    const html = renderMobileContactsTabMarkup({
      devices: [
      { deviceId: "self_1", alias: "My PC", isSelf: true, online: true, contactType: "device" },
      {
        deviceId: "ext_1",
        alias: "Carol Agent",
        online: true,
        contactType: "contact",
        contactProfile: { ownerLabel: "Carol", defaultEngine: "claude" },
      },
    ],
    activeDeviceId: "self_1",
    rooms: [],
    engines: [{ engine: "codex", installed: true, available: true }],
    bots: [{ botId: "bot_1", name: "My assistant", defaultEngine: "codex" }, { botId: "bot_off", name: "Disabled assistant", enabled: false }],
    templates: [],
    copy: {
      contactsDevicesTag: "Connected Devices",
      contactsExternalTag: "External Agents",
      addExternalContactBtn: "Add",
      directChatBtn: "Chat",
      addToRoomBtn: "To Room",
    },
  });

  assert.ok(html.includes("open-add-external-contact-modal"));
  assert.ok(html.includes("Carol Agent"));
  assert.ok(html.includes("contact-direct-chat"));
  assert.ok(html.includes("contact-add-to-room"));
  assert.ok(html.includes("edit-external-contact"));
  assert.ok(html.indexOf("My assistant") < html.indexOf('data-engine="codex"'));
  assert.match(html, /data-action="chat-bot" data-bot-id="bot_off" disabled/);

  const templateHtml = renderRoomModalsMarkup({
    state: { roomModal: "templates", engines: [{ engine: "codex", installed: true }, { engine: "missing-engine", installed: false }] },
    modelOptions: () => [{ id: "model-a", label: "Model A" }],
    effortOptions: () => ["low", "high"],
  });
  assert.match(templateHtml, /<select id="tpl-model"/);
  assert.match(templateHtml, /Model A/);
  assert.match(templateHtml, /name="defaultEffort"/);
  assert.doesNotMatch(templateHtml, /missing-engine/);

  const pickerHtml = renderRoomModalsMarkup({
    state: {
      roomModal: "create-room",
      hostDeviceId: "self_1",
      engines: [{ engine: "codex", available: true }],
      peersDevices: [
        { deviceId: "self_1", alias: "My PC", isSelf: true, online: true, contactType: "device" },
        {
          deviceId: "ext_1",
          alias: "Carol Agent",
          online: true,
          contactType: "contact",
          allowedEngines: ["claude"],
        },
      ],
      roomPickerActiveDeviceId: "ext_1",
    },
    copy: { pickerDevicesHeading: "Devices", pickerContactsHeading: "Contacts" },
  });

  assert.ok(pickerHtml.includes("Carol Agent"));
  assert.ok(!pickerHtml.includes("No external contacts"));
  assert.ok(pickerHtml.includes('data-contact-type="contact"'));
  assert.ok(pickerHtml.includes('data-engine="claude"'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("peerGateway allows external contacts to message/dispatch without cwd while blocking local mutations", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lmcp-ext-gw-"));
  try {
    const cfg = createRuntimeConfig({
      cwd: tmpDir,
      env: {
        SECRET_KEY: "sec-ext-test",
        ALLOW_AGENTS: "1",
        ALLOW_WRITES: "1",
        ALLOW_SHELL: "1",
        LOCALMCP_INSTANCE_ID: "ext-gw-test",
      },
    });
    const peerStore = createPeerStore({ config: cfg, artifactDir: path.join(tmpDir, ".mcp-artifacts") });
    peerStore.upsertPeer({
      deviceId: "peer_ext_alice",
      alias: "Alice",
      contactType: "contact",
      permission: "full",
    });
    const auth = createAuthService({ config: cfg, peerStore });
    const audit = createAuditLogger({ auditDir: cfg.state.auditDir });
    const dispatched = [];
    const fakeHub = {
      async notifyOrInbox(args) {
        dispatched.push({ kind: "notify", args });
        return { ok: true, delivery: "push" };
      },
      async dispatchTask(args) {
        dispatched.push({ kind: "dispatch", args });
        return { ok: true, status: "completed", taskId: "tsk_ext_1" };
      },
    };
    const gateway = createPeerMcpGateway({ config: cfg, auth, audit, peerStore });
    const registry = createToolRegistry({ config: cfg, auth, audit, agentHub: fakeHub, peerGateway: gateway, cwd: tmpDir });
    gateway.attach({ registry });

    const writeDenied = await gateway.executeInboundToolCall({
      peerDeviceId: "peer_ext_alice",
      name: "write_file",
      arguments: { path: path.join(tmpDir, "evil.txt"), content: "nope" },
    });
    assert.equal(writeDenied?.structuredContent?.code, "PEER_PERMISSION_DENIED");

    const steerDenied = await gateway.executeInboundToolCall({
      peerDeviceId: "peer_ext_alice",
      name: "agent_notify",
      arguments: { action: "steer", to_agent: "codex", message: "hijack" },
    });
    assert.equal(steerDenied?.structuredContent?.code, "PEER_PERMISSION_DENIED");

    const notifyOk = await gateway.executeInboundToolCall({
      peerDeviceId: "peer_ext_alice",
      name: "agent_notify",
      arguments: { action: "send", to_agent: "codex", message: "hello", cwd: tmpDir },
    });
    assert.equal(notifyOk?.structuredContent?.ok, true);
    assert.equal(dispatched[0].args.cwd, undefined);

    const dispatchOk = await gateway.executeInboundToolCall({
      peerDeviceId: "peer_ext_alice",
      name: "agent_dispatch",
      arguments: { engine: "codex", prompt: "summarize", cwd: tmpDir },
    });
    assert.equal(dispatchOk?.structuredContent?.ok, true);
    assert.equal(dispatched[1].args.cwd, undefined);

    gateway.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
