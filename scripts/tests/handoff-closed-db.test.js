import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createSessionChainsRepository } from "../../src/ui/handoff.js";
import { openUiDb } from "../../src/ui/ui-db.js";

test("session chains read helpers return null after db.close() without ERR_INVALID_STATE", () => {
  const db = new DatabaseSync(":memory:");
  const repo = createSessionChainsRepository(db);
  repo.appendLink({
    prevEngine: "codex",
    prevSessionId: "prev-1",
    prevSessionKey: "codex:prev-1",
    nextEngine: "claude",
    nextSessionId: "next-1",
    nextSessionKey: "claude:next-1",
    handoffId: "ho_test_1",
    shortId: "ab12cd",
  });

  assert.equal(repo.getChainForSession("codex:prev-1")?.links?.length, 1);
  assert.equal(repo.findByHandoffRef("ab12cd")?.handoffId, "ho_test_1");

  db.close();

  assert.equal(repo.getChainForSession("codex:prev-1"), null);
  assert.equal(repo.findByHandoffRef("ab12cd"), null);
  assert.equal(repo.getHandoffRequest("codex:prev-1"), null);
  assert.throws(() => {
    repo.appendLink({
      prevSessionKey: "codex:prev-2",
      nextSessionKey: "claude:next-2",
    });
  }, { code: "ERR_INVALID_STATE" });
});

test("uiDb.chains read helpers short-circuit cleanly after uiDb.close()", () => {
  const uiDb = openUiDb(":memory:");
  uiDb.chains.appendLink({
    prevEngine: "antigravity",
    prevSessionId: "a-1",
    prevSessionKey: "antigravity:a-1",
    nextEngine: "codex",
    nextSessionId: "c-1",
    nextSessionKey: "codex:c-1",
    handoffId: "ho_ui_1",
    shortId: "ef34gh",
  });

  assert.equal(uiDb.chains.getChainForSession("antigravity:a-1")?.links?.length, 1);
  uiDb.close();
  assert.equal(uiDb.chains.getChainForSession("antigravity:a-1"), null);
  assert.equal(uiDb.chains.findByHandoffRef("ef34gh"), null);
  assert.equal(uiDb.chains.getHandoffRequest("antigravity:a-1"), null);
});
