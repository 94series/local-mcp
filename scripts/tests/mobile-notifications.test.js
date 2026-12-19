import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { UI_LOCALES } from "../../src/ui/copy.js";
import {
  createMobileNotificationGate,
  DEFAULT_MOBILE_NOTIF_MODE,
  MOBILE_NOTIF_MODE_KEY,
  normalizeMobileNotifMode,
  readStoredMobileNotifMode,
  TERMINAL_NOTIFY_COOLDOWN_MS,
} from "../../src/ui/public/mobile-notifications.js";

const ROOT = path.resolve(import.meta.dirname, "../..");

test("mobile notification mode defaults to action_only and normalizes safely", () => {
  assert.equal(DEFAULT_MOBILE_NOTIF_MODE, "action_only");
  assert.equal(TERMINAL_NOTIFY_COOLDOWN_MS, 30_000);
  assert.equal(normalizeMobileNotifMode(""), "action_only");
  assert.equal(normalizeMobileNotifMode("unknown"), "action_only");
  assert.equal(normalizeMobileNotifMode("all"), "all");
  assert.equal(normalizeMobileNotifMode("ALL"), "all");
  assert.equal(normalizeMobileNotifMode("off"), "off");
  assert.equal(normalizeMobileNotifMode("action_only"), "action_only");

  const fakeStorage = new Map();
  const storageApi = { getItem: (k) => fakeStorage.get(k) ?? null };
  assert.equal(readStoredMobileNotifMode(storageApi), "action_only");
  fakeStorage.set(MOBILE_NOTIF_MODE_KEY, "all");
  assert.equal(readStoredMobileNotifMode(storageApi), "all");
  fakeStorage.set(MOBILE_NOTIF_MODE_KEY, "off");
  assert.equal(readStoredMobileNotifMode(storageApi), "off");
});

test("foreground suppression blocks OS banners while background allows them according to mode", () => {
  let now = 1_000_000;
  const gate = createMobileNotificationGate({ nowFn: () => now });
  const copy = UI_LOCALES.zh.workbench.rooms;

  // Server confirms running
  assert.equal(
    gate.evaluateSessionDelta(
      { sessionId: "codex:s1", status: "running", activeTaskId: "t1", newestSeq: 2 },
      { mode: "all", inBackground: false, viewingSession: true, fallbackTitle: "Demo", copy }
    ),
    null
  );

  // Task completes while user is actively viewing in foreground -> MUST NOT notify
  assert.equal(
    gate.evaluateSessionDelta(
      { sessionId: "codex:s1", status: "ready", activeTaskId: "t1", newestSeq: 3 },
      { mode: "all", inBackground: false, viewingSession: true, fallbackTitle: "Demo", copy }
    ),
    null
  );

  // Even if user later backgrounds and a catchup delta repeats turn 3 -> MUST NOT notify retroactively
  assert.equal(
    gate.evaluateSessionDelta(
      { sessionId: "codex:s1", status: "ready", activeTaskId: "t1", newestSeq: 3, reason: "catchup" },
      { mode: "all", inBackground: true, viewingSession: false, fallbackTitle: "Demo", copy }
    ),
    null
  );

  // Next real server-confirmed run finishes while in background
  now += 40_000;
  gate.evaluateSessionDelta(
    { sessionId: "codex:s1", status: "running", activeTaskId: "t2", newestSeq: 4 },
    { mode: "all", inBackground: true, viewingSession: false, fallbackTitle: "Demo", copy }
  );

  // Under default action_only mode, ordinary "done" is suppressed
  const suppressedDone = gate.evaluateSessionDelta(
    { sessionId: "codex:s1", status: "ready", activeTaskId: "t2", newestSeq: 5 },
    { mode: "action_only", inBackground: true, viewingSession: false, fallbackTitle: "Demo", copy }
  );
  assert.equal(suppressedDone, null);

  // Under "all" mode, ordinary "done" notifies in background with localized zh copy
  now += 40_000;
  gate.evaluateSessionDelta(
    { sessionId: "codex:s1", status: "running", activeTaskId: "t3", newestSeq: 6 },
    { mode: "all", inBackground: true, viewingSession: false, fallbackTitle: "Demo", copy }
  );
  const doneNotif = gate.evaluateSessionDelta(
    { sessionId: "codex:s1", status: "ready", activeTaskId: "t3", newestSeq: 7 },
    { mode: "all", inBackground: true, viewingSession: false, fallbackTitle: "Demo", copy }
  );
  assert.ok(doneNotif);
  assert.equal(doneNotif.kind, "done");
  assert.equal(doneNotif.body, copy.notifTaskDone);
  assert.equal(doneNotif.title, "Demo");
  assert.equal(doneNotif.sessionId, "codex:s1");

  // Under "off" mode, even error and approval are suppressed
  now += 40_000;
  gate.evaluateSessionDelta(
    { sessionId: "codex:s1", status: "running", activeTaskId: "t4", newestSeq: 8 },
    { mode: "off", inBackground: true, viewingSession: false, fallbackTitle: "Demo", copy }
  );
  assert.equal(
    gate.evaluateSessionDelta(
      { sessionId: "codex:s1", status: "error", lastErrorTaskId: "t4", lastError: "boom", newestSeq: 9 },
      { mode: "off", inBackground: true, viewingSession: false, fallbackTitle: "Demo", copy }
    ),
    null
  );
});

test("optimistic running rollback never triggers false completion, and 30s cooldown stops flicker spam", () => {
  let now = 2_000_000;
  const gate = createMobileNotificationGate({ nowFn: () => now });
  const copy = UI_LOCALES.en.workbench.rooms;

  // Session was ready on server; frontend optimistically shows running, then stale server delta says ready
  gate.syncServerSessionSnapshot({ id: "ag:s2", status: "ready", newestSeq: 10 });
  assert.equal(
    gate.evaluateSessionDelta(
      { sessionId: "ag:s2", status: "ready", newestSeq: 10 },
      { mode: "all", inBackground: true, viewingSession: false, fallbackTitle: "AG", copy }
    ),
    null
  );

  // Server confirms running -> finishes -> emits ONCE
  gate.syncServerSessionSnapshot({ id: "ag:s2", status: "running", activeTaskId: "run-1", newestSeq: 11 });
  const first = gate.evaluateSessionDelta(
    { sessionId: "ag:s2", status: "ready", activeTaskId: "run-1", newestSeq: 12 },
    { mode: "all", inBackground: true, viewingSession: false, fallbackTitle: "AG", copy }
  );
  assert.ok(first);
  assert.equal(first.kind, "done");

  // Repeated ready delta for same terminal turn -> deduped
  assert.equal(
    gate.evaluateSessionDelta(
      { sessionId: "ag:s2", status: "ready", activeTaskId: "run-1", newestSeq: 12 },
      { mode: "all", inBackground: true, viewingSession: false, fallbackTitle: "AG", copy }
    ),
    null
  );

  // Rapid running <-> ready flicker 10s later (< 30s cooldown) -> suppressed
  now += 10_000;
  gate.evaluateSessionDelta(
    { sessionId: "ag:s2", status: "running", activeTaskId: "run-2", newestSeq: 13 },
    { mode: "all", inBackground: true, viewingSession: false, fallbackTitle: "AG", copy }
  );
  assert.equal(
    gate.evaluateSessionDelta(
      { sessionId: "ag:s2", status: "ready", activeTaskId: "run-2", newestSeq: 14 },
      { mode: "all", inBackground: true, viewingSession: false, fallbackTitle: "AG", copy }
    ),
    null
  );

  // After >= 30s cooldown, a new server-confirmed error notifies under action_only mode
  now += 31_000;
  gate.evaluateSessionDelta(
    { sessionId: "ag:s2", status: "running", activeTaskId: "run-3", newestSeq: 15 },
    { mode: "action_only", inBackground: true, viewingSession: false, fallbackTitle: "AG", copy }
  );
  const errNotif = gate.evaluateSessionDelta(
    { sessionId: "ag:s2", status: "error", lastErrorTaskId: "run-3", lastError: "timeout", newestSeq: 16 },
    { mode: "action_only", inBackground: true, viewingSession: false, fallbackTitle: "AG", copy }
  );
  assert.ok(errNotif);
  assert.equal(errNotif.kind, "error");
  assert.equal(errNotif.body, copy.notifTaskError);
});

test("approval and question_created strictly deduplicate by requestId/stepId/question.id", () => {
  const gate = createMobileNotificationGate();
  const copy = UI_LOCALES.zh.workbench.rooms;

  // Approval observed in foreground -> suppressed and marked seen
  assert.equal(
    gate.evaluateSessionDelta(
      {
        sessionId: "claude:c1",
        status: "waiting",
        pendingPermission: { requestId: "perm-fg-1", title: "Run shell" },
      },
      { mode: "action_only", inBackground: false, viewingSession: true, fallbackTitle: "Claude", copy }
    ),
    null
  );
  // Same approval re-sent while in background -> still suppressed
  assert.equal(
    gate.evaluateSessionDelta(
      {
        sessionId: "claude:c1",
        status: "waiting",
        pendingPermission: { requestId: "perm-fg-1", title: "Run shell" },
      },
      { mode: "action_only", inBackground: true, viewingSession: false, fallbackTitle: "Claude", copy }
    ),
    null
  );

  // Fresh approval while in background -> notifies ONCE
  const approval = gate.evaluateSessionDelta(
    {
      sessionId: "claude:c1",
      status: "waiting",
      pendingPermission: { requestId: "perm-bg-2", title: "Write file" },
    },
    { mode: "action_only", inBackground: true, viewingSession: false, fallbackTitle: "Claude", copy }
  );
  assert.ok(approval);
  assert.equal(approval.kind, "approval");
  assert.equal(approval.body, "Write file");

  // Duplicate delta with same requestId -> suppressed
  assert.equal(
    gate.evaluateSessionDelta(
      {
        sessionId: "claude:c1",
        status: "waiting",
        pendingPermission: { requestId: "perm-bg-2", title: "Write file" },
      },
      { mode: "action_only", inBackground: true, viewingSession: false, fallbackTitle: "Claude", copy }
    ),
    null
  );

  // Pending question dedup by stepId even when status stays "waiting"
  const qApproval = gate.evaluateSessionDelta(
    {
      sessionId: "ag:a1",
      status: "waiting",
      pendingQuestion: { stepId: "step-99", questions: [{ question: "Confirm deploy?" }] },
    },
    { mode: "action_only", inBackground: true, viewingSession: false, fallbackTitle: "AG", copy }
  );
  assert.ok(qApproval);
  assert.equal(qApproval.kind, "approval");
  assert.equal(qApproval.body, "Confirm deploy?");
  assert.equal(
    gate.evaluateSessionDelta(
      {
        sessionId: "ag:a1",
        status: "waiting",
        pendingQuestion: { stepId: "step-99", questions: [{ question: "Confirm deploy?" }] },
      },
      { mode: "action_only", inBackground: true, viewingSession: false, fallbackTitle: "AG", copy }
    ),
    null
  );

  // question_created: foreground suppressed, background fresh notifies once, duplicate id suppressed
  assert.equal(
    gate.evaluateQuestionCreated(
      { id: "q-fg", title: "Need input", roomId: "r1" },
      { mode: "action_only", inBackground: false, viewingRoom: true, copy }
    ),
    null
  );
  assert.equal(
    gate.evaluateQuestionCreated(
      { id: "q-fg", title: "Need input", roomId: "r1" },
      { mode: "action_only", inBackground: true, viewingRoom: false, copy }
    ),
    null
  );

  const askNotif = gate.evaluateQuestionCreated(
    { id: "q-bg-1", roomId: "r1", sessionKey: "codex:s9" },
    { mode: "action_only", inBackground: true, viewingRoom: false, copy }
  );
  assert.ok(askNotif);
  assert.equal(askNotif.kind, "ask_user");
  assert.equal(askNotif.title, copy.notifAskUserTitle);
  assert.equal(askNotif.body, copy.notifAskUserFallback);
  assert.equal(askNotif.sessionId, "codex:s9");

  assert.equal(
    gate.evaluateQuestionCreated(
      { id: "q-bg-1", roomId: "r1", sessionKey: "codex:s9" },
      { mode: "action_only", inBackground: true, viewingRoom: false, copy }
    ),
    null
  );
});

test("app.js, mobile settings UI, Android dual channels, and 9-locale strings satisfy notification contract", () => {
  const appJs = fs.readFileSync(path.join(ROOT, "src/ui/public/app.js"), "utf8");
  const notifKt = fs.readFileSync(
    path.join(ROOT, "android/app/src/main/java/net/localmcp/mobile/NotificationHelper.kt"),
    "utf8"
  );
  const mainKt = fs.readFileSync(
    path.join(ROOT, "android/app/src/main/java/net/localmcp/mobile/MainActivity.kt"),
    "utf8"
  );

  // Unified through notifyMobileSystem, zero raw bridge.notify() in app.js
  assert.doesNotMatch(appJs, /\bbridge\.notify\s*\(/);
  assert.doesNotMatch(appJs, /"Agent task waiting for approval"/);
  assert.doesNotMatch(appJs, /"Task ended with error"/);
  // document.hidden allows lightweight session_delta / question_created notification evaluation
  assert.match(
    appJs,
    /if\s*\(document\.hidden\s*&&\s*msg\.type\s*!==\s*"auth_revoked"\)\s*\{[\s\S]*?maybeEmitSessionDeltaNotification\(msg\)[\s\S]*?maybeEmitQuestionCreatedNotification\(msg\.question\)/
  );

  // Android dual channel + setOnlyAlertOnce + foreground guard
  assert.match(notifKt, /CHANNEL_AGENT_TASKS\s*=\s*"localmcp_agent_tasks"/);
  assert.match(notifKt, /CHANNEL_AGENT_UPDATES\s*=\s*"localmcp_agent_updates"/);
  assert.match(notifKt, /\.setOnlyAlertOnce\(true\)/);
  assert.match(notifKt, /builder\.setSilent\(true\)/);
  assert.match(mainKt, /override fun onNotify[\s\S]*?if\s*\(isActivityForeground\)\s*return/);

  // Settings General subview renders 3-option segmented control
  const tabsSrc = fs.readFileSync(path.join(ROOT, "src/ui/public/mobile-tabs-module.js"), "utf8");
  assert.match(tabsSrc, /mobileNotifMode\s*=\s*"action_only"/);
  assert.match(tabsSrc, /me-seg-control is-cols-3 me-notif-mode-seg/);
  assert.match(tabsSrc, /data-action="me-set-notif-mode"/);
  assert.match(tabsSrc, /id:\s*"all"[\s\S]*?id:\s*"action_only"[\s\S]*?id:\s*"off"/);

  // All 9 Android strings.xml contain the low-disturbance channel strings
  const resDir = path.join(ROOT, "android/app/src/main/res");
  for (const dir of [
    "values",
    "values-zh",
    "values-b+zh+Hant",
    "values-ja",
    "values-es",
    "values-ko",
    "values-fr",
    "values-de",
    "values-pt",
  ]) {
    const xml = fs.readFileSync(path.join(resDir, dir, "strings.xml"), "utf8");
    assert.match(xml, /name="notif_channel_updates_name"/, `${dir} missing notif_channel_updates_name`);
    assert.match(xml, /name="notif_channel_updates_desc"/, `${dir} missing notif_channel_updates_desc`);
  }
});
