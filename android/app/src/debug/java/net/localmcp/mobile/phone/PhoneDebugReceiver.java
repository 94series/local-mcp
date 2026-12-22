package net.localmcp.mobile.phone;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.SystemClock;
import android.util.Base64;
import android.util.Log;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Debug-only BroadcastReceiver for Phase 1 real-device verification via adb.
 * Excluded from release builds and guarded by android.permission.DUMP.
 */
public final class PhoneDebugReceiver extends BroadcastReceiver {
    private static final String TAG = "LocalMCPPhoneProbe";
    private static final ExecutorService POOL = Executors.newCachedThreadPool();

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        final PendingResult pending = goAsync();
        final Context appCtx = context.getApplicationContext();
        final String action = intent.getStringExtra("action");
        final String paramsB64 = intent.getStringExtra("params_b64");
        final String paramsFile = intent.getStringExtra("params_file");
        final String outFile = intent.getStringExtra("out_file");
        final String reqId = intent.getStringExtra("req_id");
        final long timeoutMs = intent.getLongExtra("timeout_ms", 20000L);
        final boolean saveImage = intent.getBooleanExtra("save_image", false);

        POOL.execute(() -> {
            long startMs = SystemClock.elapsedRealtime();
            JSONObject response = new JSONObject();
            try {
                BridgeService.ensureStarted(appCtx);
                JSONObject params = parseParams(paramsB64, paramsFile);
                JSONObject result = runAction(appCtx, action, params, timeoutMs, saveImage, reqId);
                long elapsedMs = SystemClock.elapsedRealtime() - startMs;
                response.put("ok", !result.has("error_code"));
                response.put("req_id", reqId != null ? reqId : "");
                response.put("action", action != null ? action : "");
                response.put("elapsed_ms", elapsedMs);
                response.put("result", result);
            } catch (Throwable t) {
                long elapsedMs = SystemClock.elapsedRealtime() - startMs;
                Log.e(TAG, "probe failed action=" + action, t);
                try {
                    response.put("ok", false);
                    response.put("req_id", reqId != null ? reqId : "");
                    response.put("action", action != null ? action : "");
                    response.put("elapsed_ms", elapsedMs);
                    response.put("error", String.valueOf(t));
                } catch (Exception ignored) {}
            } finally {
                writeOutput(appCtx, outFile, reqId, response);
                pending.finish();
            }
        });
    }

    private static JSONObject parseParams(String paramsB64, String paramsFile) throws Exception {
        if (paramsFile != null && !paramsFile.isEmpty()) {
            File f = new File(paramsFile);
            byte[] buf = new byte[(int) f.length()];
            try (FileInputStream fis = new FileInputStream(f)) {
                int off = 0;
                while (off < buf.length) {
                    int n = fis.read(buf, off, buf.length - off);
                    if (n <= 0) break;
                    off += n;
                }
            }
            String text = new String(buf, StandardCharsets.UTF_8).trim();
            return text.isEmpty() ? new JSONObject() : new JSONObject(text);
        }
        if (paramsB64 != null && !paramsB64.isEmpty()) {
            byte[] raw = Base64.decode(paramsB64, Base64.DEFAULT);
            String text = new String(raw, StandardCharsets.UTF_8).trim();
            return text.isEmpty() ? new JSONObject() : new JSONObject(text);
        }
        return new JSONObject();
    }

    private static JSONObject runAction(
            Context ctx,
            String action,
            JSONObject params,
            long timeoutMs,
            boolean saveImage,
            String reqId) throws Exception {
        if (action == null || action.isEmpty()) {
            return BridgeException.notSent("missing_action", "Extra 'action' is required.").toJson(false);
        }
        switch (action) {
            case "debug_get_prefs": {
                SensitiveApps apps = Prefs.sensitiveApps(ctx);
                JSONObject o = new JSONObject();
                o.put("paused", Prefs.isPaused(ctx));
                o.put("sensitive_guard_enabled", Prefs.sensitiveGuardEnabled(ctx));
                o.put("sensitive_apps_raw", apps.saved);
                o.put("sensitive_apps_count", apps.added().size());
                o.put("accessibility_connected", PhoneAccessibilityService.instance != null);
                o.put("accessibility_configured", AccessibilityMonitor.configured(ctx));
                o.put("notification_connected", NotificationBridgeService.instance != null);
                o.put("notification_granted", NotificationBridgeService.isGranted(ctx));
                return o;
            }
            case "debug_set_paused": {
                boolean paused = params.optBoolean("paused", false);
                BridgeService.setPaused(ctx, paused);
                return new JSONObject().put("paused", Prefs.isPaused(ctx));
            }
            case "debug_set_sensitive_apps": {
                String apps = params.optString("apps", Prefs.DEFAULT_SENSITIVE_APPS);
                Prefs.setSensitiveApps(ctx, apps);
                return new JSONObject().put("sensitive_apps_raw", Prefs.sensitiveApps(ctx).saved);
            }
            case "debug_add_sensitive_app": {
                String pkg = params.optString("package", "");
                SensitiveApps cur = Prefs.sensitiveApps(ctx).protect(pkg);
                Prefs.setSensitiveApps(ctx, cur.saved);
                return new JSONObject().put("added", pkg).put("covered", Prefs.sensitiveApps(ctx).covers(pkg));
            }
            case "debug_remove_sensitive_app": {
                String pkg = params.optString("package", "");
                SensitiveApps cur = Prefs.sensitiveApps(ctx).unprotect(pkg);
                Prefs.setSensitiveApps(ctx, cur.saved);
                return new JSONObject().put("removed", pkg).put("covered", Prefs.sensitiveApps(ctx).covers(pkg));
            }
            case "debug_reset_sensitive_apps": {
                Prefs.resetSensitiveApps(ctx);
                return new JSONObject().put("sensitive_apps_count", Prefs.sensitiveApps(ctx).added().size());
            }
            case "debug_get_diagnostics": {
                return new JSONObject().put("events", Diagnostics.snapshot());
            }
            case "debug_concurrent_test": {
                // Launch a slow mutating call (scroll with wait or long click/swipe) and immediately
                // fire a second mutating call to prove RpcDispatcher returns not_sent/busy.
                RpcDispatcher dispatcher = new RpcDispatcher(ctx);
                long d = SystemClock.uptimeMillis() + Math.max(5000L, timeoutMs);
                CountDownLatch started = new CountDownLatch(1);
                AtomicReference<JSONObject> firstRes = new AtomicReference<>();
                AtomicReference<JSONObject> secondRes = new AtomicReference<>();
                JSONObject firstParams = params.optJSONObject("first_params");
                if (firstParams == null) {
                    firstParams = new JSONObject()
                            .put("x1", 500).put("y1", 1800)
                            .put("x2", 500).put("y2", 1200)
                            .put("duration_ms", 1200);
                }
                String firstAction = params.optString("first_action", "scroll");
                String secondAction = params.optString("second_action", "click");
                JSONObject secondParams = params.optJSONObject("second_params");
                if (secondParams == null) {
                    secondParams = new JSONObject().put("x", 10).put("y", 10);
                }
                final JSONObject fp = firstParams;
                final JSONObject sp = secondParams;
                Thread t1 = new Thread(() -> {
                    started.countDown();
                    firstRes.set(dispatcher.dispatch(firstAction, fp, d, "probe-1", 0));
                });
                t1.start();
                started.await(1, TimeUnit.SECONDS);
                Thread.sleep(params.optLong("stagger_ms", 120L));
                secondRes.set(dispatcher.dispatch(secondAction, sp, d, "probe-2", 0));
                t1.join(timeoutMs);
                return new JSONObject()
                        .put("first", firstRes.get())
                        .put("second", secondRes.get());
            }
            default: {
                RpcDispatcher dispatcher = new RpcDispatcher(ctx);
                long deadline = SystemClock.uptimeMillis() + Math.max(2000L, timeoutMs);
                JSONObject res = dispatcher.dispatch(action, params, deadline, "phase1-probe", 0);
                if (saveImage && "screenshot".equals(action)) {
                    String b64 = res.optString("image_base64", "");
                    if (b64.isEmpty()) b64 = res.optString("data", "");
                    if (!b64.isEmpty()) {
                        File dir = ctx.getExternalFilesDir("probes");
                        if (dir == null) dir = new File(ctx.getFilesDir(), "probes");
                        dir.mkdirs();
                        String suffix = (reqId != null && !reqId.isEmpty()) ? reqId : String.valueOf(System.currentTimeMillis());
                        String ext = "png";
                        String mime = res.optString("mime_type", "image/jpeg");
                        if (mime.contains("jpeg") || mime.contains("jpg")) ext = "jpg";
                        File imgFile = new File(dir, "shot_" + suffix + "." + ext);
                        byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
                        try (FileOutputStream fos = new FileOutputStream(imgFile)) {
                            fos.write(bytes);
                        }
                        res.put("saved_path", imgFile.getAbsolutePath());
                        res.put("saved_bytes", bytes.length);
                        // Replace inline base64 with length summary to keep JSON output compact.
                        res.remove("image_base64");
                        res.remove("data");
                        res.put("image_base64_length", b64.length());
                    }
                }
                return res;
            }
        }
    }

    private static void writeOutput(Context ctx, String outFile, String reqId, JSONObject response) {
        String text = response.toString();
        try {
            File target;
            if (outFile != null && !outFile.isEmpty()) {
                target = new File(outFile);
                File parent = target.getParentFile();
                if (parent != null) parent.mkdirs();
            } else {
                File dir = ctx.getExternalFilesDir("probes");
                if (dir == null) dir = new File(ctx.getFilesDir(), "probes");
                dir.mkdirs();
                String name = (reqId != null && !reqId.isEmpty()) ? ("res_" + reqId + ".json") : "res_latest.json";
                target = new File(dir, name);
            }
            try (FileOutputStream fos = new FileOutputStream(target)) {
                fos.write(text.getBytes(StandardCharsets.UTF_8));
            }
            Log.i(TAG, "wrote " + target.getAbsolutePath() + " (" + text.length() + " chars)");
        } catch (Throwable t) {
            Log.e(TAG, "failed to write output", t);
        }
    }
}
