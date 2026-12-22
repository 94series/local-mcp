package net.localmcp.mobile.phone;

import java.util.ArrayDeque;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * LocalMCP Phase 1 metadata-only local activity log shim (no payload text stored).
 * Replaces upstream DroidPod R.string formatting until Phase 2/3 UI integration.
 */
final class ActivityLog {
    private static final int MAX_ENTRIES = 100;
    private static final ArrayDeque<JSONObject> ENTRIES = new ArrayDeque<>();

    private ActivityLog() {}

    static synchronized void record(String tool, String outcome, String errorCode, long tookMs) {
        JSONObject o = new JSONObject();
        try {
            o.put("ts", System.currentTimeMillis());
            o.put("tool", tool == null ? "" : tool);
            o.put("outcome", outcome == null ? "" : outcome);
            if (errorCode != null && !errorCode.isEmpty()) o.put("error_code", errorCode);
            o.put("took_ms", tookMs);
        } catch (Exception ignored) {}
        ENTRIES.addLast(o);
        while (ENTRIES.size() > MAX_ENTRIES) ENTRIES.removeFirst();
    }

    static synchronized JSONArray snapshot() {
        JSONArray arr = new JSONArray();
        for (JSONObject o : ENTRIES) arr.put(o);
        return arr;
    }

    static synchronized void clear() {
        ENTRIES.clear();
    }
}
