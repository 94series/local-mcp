import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, readdirSync, renameSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openPrivateBotAuthorityTestSandbox } from "../../src/bots/private-store.js";
import { createExternalBotAuthority } from "../../src/bots/external-authority.js";
import { createPrivateExternalBotAdapter } from "../../src/bots/private-external-adapter.js";
import { createBotStore } from "../../src/bots/store.js";
import { createRoomService } from "../../src/rooms/service.js";
import { openUiDb } from "../../src/ui/ui-db.js";

function sandboxDir(sandboxRoot, namespace) {
  const root = realpathSync(sandboxRoot);
  const name = process.platform === "win32" || process.platform === "darwin"
    ? `LocalMCP-BotAuthority-Test-${namespace}`
    : `.localmcp-bot-authority-test-${namespace}`;
  return path.join(root, name);
}

function removeSandboxDir(directory) {
  if (!existsSync(directory)) return;
  assert.ok(lstatSync(directory).isDirectory() && !lstatSync(directory).isSymbolicLink());
  const allowed = new Set(["authority.sqlite", "authority.sqlite-wal", "authority.sqlite-shm", "authority.sqlite-journal", ".authority.key"]);
  for (const name of readdirSync(directory)) {
    assert.ok(allowed.has(name), `unexpected sandbox entry: ${name}`);
    unlinkSync(path.join(directory, name));
  }
  rmdirSync(directory);
}

function runWorker(sandboxRoot, scriptSource, env = {}) {
  const scriptFile = path.join(sandboxRoot, `worker-${randomBytes(6).toString("hex")}.mjs`);
  writeFileSync(scriptFile, scriptSource, "utf8");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptFile], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString(); });
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    child.on("error", (err) => {
      try { unlinkSync(scriptFile); } catch {}
      reject(err);
    });
    child.on("close", (code) => {
      try { unlinkSync(scriptFile); } catch {}
      resolve({ code, stdout, stderr });
    });
  });
}

test("cross-DB lock serializes concurrent dual-process member removal against claim", { timeout: 180000 }, async (t) => {
  const sandboxRoot = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-race-"));
  const namespace = randomBytes(16).toString("hex");
  const privateDir = sandboxDir(sandboxRoot, namespace);
  const uiDbPath = path.join(sandboxRoot, "ui-cache.sqlite");
  const botDataDir = path.join(sandboxRoot, "bots-data");
  let store;
  let uiDb;
  let roomService;
  let botStore;
  let adapter;
  t.after(() => {
    adapter?.close();
    roomService?.close();
    uiDb?.close();
    botStore?.close();
    try { store?.close(); } finally { removeSandboxDir(privateDir); rmSync(sandboxRoot, { recursive: true, force: true }); }
  });
  try { store = openPrivateBotAuthorityTestSandbox(namespace, { sandboxRoot }); } catch (error) {
    if (process.platform === "linux" && process.env.LOCALMCP_REQUIRE_PRIVATE_AUTHORITY !== "1" && error.code === "BOT_PRIVATE_AUTHORITY_UNAVAILABLE") {
      t.skip("Linux private authority refused an unverifiable filesystem or ACL");
      return;
    }
    throw error;
  }
  const authority = createExternalBotAuthority(store);
  uiDb = openUiDb(uiDbPath);
  authority.bindRoomDb(uiDb);
  botStore = createBotStore({ dataDir: botDataDir, deviceId: "device-race" });
  adapter = createPrivateExternalBotAdapter({
    authority,
    config: { state: { deviceId: "device-race", publicMcpUrl: "https://localmcp.example/mcp" } },
    getOwnerId: () => "owner-1",
    getDeviceId: () => "device-race",
    getBotStore: async () => botStore,
    projectMessage: async () => {},
  });
  roomService = createRoomService({
    uiDb,
    config: { state: { deviceId: "device-race", allowAgents: true } },
    getBotStore: async () => botStore,
    getExternalBotAdapter: async () => adapter,
    getExternalAuthority: async () => authority,
    enableScheduleTimer: false,
  });

  const created = await adapter.createReferenceEnrollment({ requestId: "race-1", name: "Race Bot", transports: [{ type: "signal_poll" }] });
  const reg = JSON.parse(created.guide.split("\n").find((line) => line.startsWith("{")));
  const paired = await adapter.enroll(reg);
  const credHash = createHash("sha256").update(paired.callbackToken, "utf8").digest("hex");

  const room = roomService.createRoom({ title: "Race Room" }).room;
  const member = await roomService.bindBotMember(room.id, { botId: created.bot.botId, alias: "racebot" });
  authority.queueInbox({ botId: created.bot.botId, roomId: room.id, memberId: member.id, deliveryId: "deliv-race-1", content: "secret-race-payload" });

  // Child process B holds BEGIN IMMEDIATE on ui-cache.sqlite, deletes member, waits 400ms, commits.
  // Parent process A runs claimInboxHash after Child B has locked ui-cache.sqlite:
  // SQLite's cross-DB lock forces Parent A to wait for Child B's commit and then fail closed!
  const lockFlag = path.join(sandboxRoot, "locked.flag");
  const childB = spawn(process.execPath, ["--input-type=module", "-e", `
    import { writeFileSync } from "node:fs";
    import { DatabaseSync } from "node:sqlite";
    const db = new DatabaseSync(${JSON.stringify(uiDbPath)});
    db.exec("PRAGMA busy_timeout = 3000;");
    db.exec("BEGIN IMMEDIATE");
    db.prepare("DELETE FROM collab_room_members WHERE id=?").run(${JSON.stringify(member.id)});
    writeFileSync(${JSON.stringify(lockFlag)}, "locked");
    await new Promise((r) => setTimeout(r, 2000));
    db.exec("COMMIT");
    db.close();
  `], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });

  const childExitPromise = new Promise((r) => childB.once("close", r));
  let childOut = "";
  childB.stdout.on("data", (d) => { childOut += d.toString(); });
  childB.stderr.on("data", (d) => { childOut += d.toString(); });

  for (let i = 0; i < 200 && !existsSync(lockFlag); i += 1) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(existsSync(lockFlag), true, `Child B did not acquire lock: ${childOut}`);

  assert.throws(
    () => authority.claimInboxHash(created.bot.botId, credHash, "deliv-race-1", roomService.isExternalBotMember, "claim-race-1"),
    /not authorized/
  );
  const childExit = await childExitPromise;
  assert.equal(childExit, 0, `Child B failed: ${childOut}`);
  assert.equal(store.db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id=? AND delivery_id=?").get(created.bot.botId, "deliv-race-1").state, "queued");
});

test("dual-process revocation, scope removal, member removal, and clear tombstones block unapproved projection", { timeout: 300000 }, async (t) => {
  const sandboxRoot = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-race-"));
  const namespace = randomBytes(16).toString("hex");
  const privateDir = sandboxDir(sandboxRoot, namespace);
  const uiDbPath = path.join(sandboxRoot, "ui-cache.sqlite");
  const botDataDir = path.join(sandboxRoot, "bots-data");
  let store;
  let uiDb;
  let roomService;
  let botStore;
  let adapter;
  t.after(() => {
    adapter?.close();
    roomService?.close();
    uiDb?.close();
    botStore?.close();
    try { store?.close(); } finally { removeSandboxDir(privateDir); rmSync(sandboxRoot, { recursive: true, force: true }); }
  });
  try { store = openPrivateBotAuthorityTestSandbox(namespace, { sandboxRoot }); } catch (error) {
    if (process.platform === "linux" && process.env.LOCALMCP_REQUIRE_PRIVATE_AUTHORITY !== "1" && error.code === "BOT_PRIVATE_AUTHORITY_UNAVAILABLE") {
      t.skip("Linux private authority refused an unverifiable filesystem or ACL");
      return;
    }
    throw error;
  }
  const authority = createExternalBotAuthority(store);
  uiDb = openUiDb(uiDbPath);
  authority.bindRoomDb(uiDb);
  botStore = createBotStore({ dataDir: botDataDir, deviceId: "device-proj" });
  adapter = createPrivateExternalBotAdapter({
    authority,
    config: { state: { deviceId: "device-proj", publicMcpUrl: "https://localmcp.example/mcp" } },
    getOwnerId: () => "owner-1",
    getDeviceId: () => "device-proj",
    getBotStore: async () => botStore,
    projectMessage: async () => {},
  });
  roomService = createRoomService({
    uiDb,
    config: { state: { deviceId: "device-proj", allowAgents: true } },
    getBotStore: async () => botStore,
    getExternalBotAdapter: async () => adapter,
    getExternalAuthority: async () => authority,
    enableScheduleTimer: false,
  });

  const setupBot = async (reqId, name, alias, room) => {
    const created = await adapter.createReferenceEnrollment({ requestId: reqId, name, transports: [{ type: "signal_poll" }] });
    const reg = JSON.parse(created.guide.split("\n").find((line) => line.startsWith("{")));
    const paired = await adapter.enroll(reg);
    const credHash = createHash("sha256").update(paired.callbackToken, "utf8").digest("hex");
    const member = await roomService.bindBotMember(room.id, { botId: created.bot.botId, alias });
    return { botId: created.bot.botId, credHash, member };
  };

  const room = roomService.createRoom({ title: "Projection Race Room" }).room;
  const botA = await setupBot("proj-a", "Bot A", "bota", room);
  const botB = await setupBot("proj-b", "Bot B", "botb", room);
  const botC = await setupBot("proj-c", "Bot C", "botc", room);

  const clientMsgId = (botId, deliveryId) => `external_${createHash("sha256").update(JSON.stringify([botId, deliveryId])).digest("hex").slice(0, 48)}`;

  // Case 1: prepareInboxReply succeeds -> another OS process revokes token -> projectExternalBotReply MUST fail closed
  authority.queueInbox({ botId: botA.botId, roomId: room.id, memberId: botA.member.id, deliveryId: "deliv-a", content: "task a" });
  assert.ok(authority.claimInboxHash(botA.botId, botA.credHash, "deliv-a", roomService.isExternalBotMember));
  authority.prepareInboxReply(botA.botId, botA.credHash, "deliv-a", "revoked reply should never appear", "done", roomService.isExternalBotMember);
  const revokeWorker = await runWorker(sandboxRoot, `
    import { openPrivateBotAuthorityTestSandbox } from ${JSON.stringify(new URL("../../src/bots/private-store.js", import.meta.url).href)};
    import { createExternalBotAuthority } from ${JSON.stringify(new URL("../../src/bots/external-authority.js", import.meta.url).href)};
    const s = openPrivateBotAuthorityTestSandbox(${JSON.stringify(namespace)}, { sandboxRoot: ${JSON.stringify(sandboxRoot)} });
    const a = createExternalBotAuthority(s);
    a.revoke(${JSON.stringify(botA.botId)});
    s.close();
  `);
  assert.equal(revokeWorker.code, 0, revokeWorker.stderr);
  await assert.rejects(
    roomService.projectExternalBotReply({ botId: botA.botId, credentialHash: botA.credHash, deliveryId: "deliv-a", roomId: room.id, memberId: botA.member.id, content: "revoked reply should never appear", status: "done", clientMsgId: clientMsgId(botA.botId, "deliv-a") }),
    /not authorized/
  );
  assert.equal(uiDb.rooms.listMessages(room.id).length, 0);

  // Case 2: prepareInboxReply succeeds -> another OS process removes bot_reply scope -> projectExternalBotReply MUST fail closed
  authority.queueInbox({ botId: botB.botId, roomId: room.id, memberId: botB.member.id, deliveryId: "deliv-b", content: "task b" });
  assert.ok(authority.claimInboxHash(botB.botId, botB.credHash, "deliv-b", roomService.isExternalBotMember));
  authority.prepareInboxReply(botB.botId, botB.credHash, "deliv-b", "unscoped reply should never appear", "done", roomService.isExternalBotMember);
  const scopeWorker = await runWorker(sandboxRoot, `
    import { openPrivateBotAuthorityTestSandbox } from ${JSON.stringify(new URL("../../src/bots/private-store.js", import.meta.url).href)};
    import { createExternalBotAuthority } from ${JSON.stringify(new URL("../../src/bots/external-authority.js", import.meta.url).href)};
    const s = openPrivateBotAuthorityTestSandbox(${JSON.stringify(namespace)}, { sandboxRoot: ${JSON.stringify(sandboxRoot)} });
    const a = createExternalBotAuthority(s);
    a.setBotScopes(${JSON.stringify(botB.botId)}, ["bot_inbox_claim", "bot_heartbeat"]);
    s.close();
  `);
  assert.equal(scopeWorker.code, 0, scopeWorker.stderr);
  await assert.rejects(
    roomService.projectExternalBotReply({ botId: botB.botId, credentialHash: botB.credHash, deliveryId: "deliv-b", roomId: room.id, memberId: botB.member.id, content: "unscoped reply should never appear", status: "done", clientMsgId: clientMsgId(botB.botId, "deliv-b") }),
    /not authorized/
  );
  assert.equal(uiDb.rooms.listMessages(room.id).length, 0);

  // Case 3: prepareInboxReply succeeds -> another OS process removes room member from ui-cache.sqlite -> projectExternalBotReply MUST fail closed
  authority.queueInbox({ botId: botC.botId, roomId: room.id, memberId: botC.member.id, deliveryId: "deliv-c", content: "task c" });
  assert.ok(authority.claimInboxHash(botC.botId, botC.credHash, "deliv-c", roomService.isExternalBotMember));
  authority.prepareInboxReply(botC.botId, botC.credHash, "deliv-c", "removed reply should never appear", "done", roomService.isExternalBotMember);
  const memberWorker = await runWorker(sandboxRoot, `
    import { openUiDb } from ${JSON.stringify(new URL("../../src/ui/ui-db.js", import.meta.url).href)};
    const u = openUiDb(${JSON.stringify(uiDbPath)});
    u.rooms.removeMember(${JSON.stringify(botC.member.id)});
    u.close();
  `);
  assert.equal(memberWorker.code, 0, memberWorker.stderr);
  await assert.rejects(
    roomService.projectExternalBotReply({ botId: botC.botId, credentialHash: botC.credHash, deliveryId: "deliv-c", roomId: room.id, memberId: botC.member.id, content: "removed reply should never appear", status: "done", clientMsgId: clientMsgId(botC.botId, "deliv-c") }),
    /not authorized/
  );
  assert.equal(uiDb.rooms.listMessages(room.id).length, 0);

  // Case 4: Valid projection -> clearRoomMessages -> tombstone prevents duplicate re-projection
  const botD = await setupBot("proj-d", "Bot D", "botd", room);
  authority.queueInbox({ botId: botD.botId, roomId: room.id, memberId: botD.member.id, deliveryId: "deliv-d", content: "task d" });
  assert.ok(authority.claimInboxHash(botD.botId, botD.credHash, "deliv-d", roomService.isExternalBotMember));
  authority.prepareInboxReply(botD.botId, botD.credHash, "deliv-d", "valid reply", "done", roomService.isExternalBotMember);
  const cId = clientMsgId(botD.botId, "deliv-d");
  const projected = await roomService.projectExternalBotReply({ botId: botD.botId, credentialHash: botD.credHash, deliveryId: "deliv-d", roomId: room.id, memberId: botD.member.id, content: "valid reply", status: "done", clientMsgId: cId });
  assert.equal(projected.content, "valid reply");
  await roomService.clearRoomMessages(room.id);
  assert.equal(uiDb.rooms.listMessages(room.id).length, 0);
  const afterClear = await roomService.projectExternalBotReply({ botId: botD.botId, credentialHash: botD.credHash, deliveryId: "deliv-d", roomId: room.id, memberId: botD.member.id, content: "valid reply", status: "done", clientMsgId: cId });
  assert.equal(afterClear, null);
  assert.equal(uiDb.rooms.listMessages(room.id).length, 0);
  assert.equal(authority.finishInboxReply(botD.botId, botD.credHash, "deliv-d", roomService.isExternalBotMember), true);
});

test("attached room DB rejects file replacement and symlink tampering", { timeout: 180000 }, (t) => {
  const sandboxRoot = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-race-"));
  const namespace = randomBytes(16).toString("hex");
  const privateDir = sandboxDir(sandboxRoot, namespace);
  const uiDbPath = path.join(sandboxRoot, "ui-cache.sqlite");
  let store;
  let uiDb;
  t.after(() => {
    uiDb?.close();
    try { store?.close(); } finally { removeSandboxDir(privateDir); rmSync(sandboxRoot, { recursive: true, force: true }); }
  });
  try { store = openPrivateBotAuthorityTestSandbox(namespace, { sandboxRoot }); } catch (error) {
    if (process.platform === "linux" && process.env.LOCALMCP_REQUIRE_PRIVATE_AUTHORITY !== "1" && error.code === "BOT_PRIVATE_AUTHORITY_UNAVAILABLE") {
      t.skip("Linux private authority refused an unverifiable filesystem or ACL");
      return;
    }
    throw error;
  }
  const authority = createExternalBotAuthority(store);
  assert.equal(authority.bindRoomDb(openUiDb(":memory:")), false);
  uiDb = openUiDb(uiDbPath);
  assert.equal(authority.bindRoomDb(uiDb), true);
  assert.equal(authority.bindRoomDb(uiDb), true);
  uiDb.close();
  uiDb = null;

  const otherDbPath = path.join(sandboxRoot, "other-ui.sqlite");
  const otherUiDb = openUiDb(otherDbPath);
  otherUiDb.close();
  assert.throws(() => store.attachRoomDb(otherDbPath), { code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE" });
  assert.throws(() => store.attachRoomDb("relative.sqlite"), { code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE" });

  // Sidecar tampering (e.g. non-file -journal entry) must fail closed in verify()
  const journalPath = `${uiDbPath}-journal`;
  if (existsSync(journalPath)) unlinkSync(journalPath);
  mkdirSync(journalPath);
  assert.throws(() => authority.verify(), { code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE" });
  rmSync(journalPath, { recursive: true, force: true });
  authority.verify();

  if (process.platform !== "win32") {
    const moved = `${uiDbPath}.moved`;
    renameSync(uiDbPath, moved);
    const replacement = openUiDb(uiDbPath);
    replacement.close();
    assert.throws(() => authority.verify(), { code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE" });
    unlinkSync(uiDbPath);
    renameSync(moved, uiDbPath);

    const linkTarget = path.join(sandboxRoot, "link-ui.sqlite");
    symlinkSync(uiDbPath, linkTarget);
    assert.throws(() => store.attachRoomDb(linkTarget), { code: "BOT_PRIVATE_AUTHORITY_UNAVAILABLE" });
  }
});
