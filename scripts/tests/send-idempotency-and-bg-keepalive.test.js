import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const appJs = fs.readFileSync(path.join(ROOT, "src/ui/public/app.js"), "utf8");
const manifestXml = fs.readFileSync(path.join(ROOT, "android/app/src/main/AndroidManifest.xml"), "utf8");
const keepAliveKt = fs.readFileSync(
  path.join(ROOT, "android/app/src/main/java/net/localmcp/mobile/KeepAliveService.kt"),
  "utf8"
);
const mainActivityKt = fs.readFileSync(
  path.join(ROOT, "android/app/src/main/java/net/localmcp/mobile/MainActivity.kt"),
  "utf8"
);
const notificationHelperKt = fs.readFileSync(
  path.join(ROOT, "android/app/src/main/java/net/localmcp/mobile/NotificationHelper.kt"),
  "utf8"
);

test("session and room send failure paths reconcile server delivery before restoring draft", () => {
  assert.match(appJs, /function isSessionSendConfirmedLocally\(sid, probe\)/);
  assert.match(appJs, /function clearRestoredDraftIfUntouched\(sid, expectedDraft\)/);
  assert.match(appJs, /function clearRestoredRoomDraftIfUntouched\(rid, expectedDraft\)/);
  assert.match(appJs, /let alreadyDelivered = isSessionSendConfirmedLocally\(sid, deliveryProbe\);/);
  assert.match(appJs, /if \(!alreadyDelivered && isAmbiguousTransportFailure\)/);
  assert.match(appJs, /if \(pendingEntry && pendingEntry\.restoredDraft\)/);
  assert.match(appJs, /const shouldRestoreDraft = includeComposerExtras && !curDraftAfterFail\.trim\(\);/);
  assert.match(appJs, /const shouldRestoreRoomDraft = !curRoomDraft\.trim\(\);/);
});

test("background mode keeps persistent connection alive on Android and defers uncached image fetches", () => {
  assert.match(appJs, /function isAppInBackground\(\)/);
  assert.match(appJs, /function isAndroidKeepAliveActive\(\)/);
  assert.match(appJs, /function hydrateDeferredForegroundImages\(\)/);
  assert.match(appJs, /window\.addEventListener\("localmcp:app-lifecycle"/);
  assert.match(appJs, /if \(bgPaused\) \{\s*img\.dataset\.bgDeferred = "1";\s*continue;\s*\}/);
  assert.match(appJs, /WS_HEARTBEAT_HIDDEN_MS = 25_000;/);
});

test("Android keep-alive foreground service, manifest permissions, and 9-locale strings are wired", () => {
  assert.match(manifestXml, /android\.permission\.FOREGROUND_SERVICE"/);
  assert.match(manifestXml, /android\.permission\.FOREGROUND_SERVICE_REMOTE_MESSAGING"/);
  assert.match(manifestXml, /android:name="\.KeepAliveService"/);
  assert.match(manifestXml, /android:foregroundServiceType="remoteMessaging"/);
  assert.match(keepAliveKt, /FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING/);
  assert.match(keepAliveKt, /override fun onTaskRemoved/);
  assert.match(keepAliveKt, /ACTION_EXIT/);
  assert.match(notificationHelperKt, /CHANNEL_KEEP_ALIVE/);
  assert.match(notificationHelperKt, /buildKeepAliveNotification/);
  assert.match(mainActivityKt, /private fun isKeepAliveDesired\(\)/);
  assert.match(mainActivityKt, /dispatchAppLifecycleEvent\(foreground = false, keepAlive = true\)/);
  assert.match(mainActivityKt, /userRequestedExit = true/);

  const resDir = path.join(ROOT, "android/app/src/main/res");
  const localeDirs = [
    "values",
    "values-zh",
    "values-b+zh+Hant",
    "values-ja",
    "values-es",
    "values-ko",
    "values-fr",
    "values-de",
    "values-pt",
  ];
  for (const dir of localeDirs) {
    const xml = fs.readFileSync(path.join(resDir, dir, "strings.xml"), "utf8");
    assert.match(xml, /name="notif_channel_keepalive_name"/, `${dir} missing notif_channel_keepalive_name`);
    assert.match(xml, /name="notif_channel_keepalive_desc"/, `${dir} missing notif_channel_keepalive_desc`);
    assert.match(xml, /name="notif_keepalive_running"/, `${dir} missing notif_keepalive_running`);
    assert.match(xml, /name="notif_keepalive_exit"/, `${dir} missing notif_keepalive_exit`);
  }
});
