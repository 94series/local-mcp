package net.localmcp.mobile.phone;

import android.content.Context;
import android.util.Log;
import java.util.ArrayDeque;
import org.json.JSONArray;
import org.json.JSONObject;

/** LocalMCP Phase 1 lightweight local diagnostics ring buffer. */
final class Diagnostics {
    private static final String TAG = "LocalMCPPhone";
    private static final int MAX_EVENTS = 64;
    private static final ArrayDeque<JSONObject> EVENTS = new ArrayDeque<>();

    enum Event {
        ACCESS_CONNECTED,
        ACCESS_UNBOUND,
        ACCESS_DESTROYED
    }

    private Diagnostics() {}

    static void record(Context ctx, Event event) {
        JSONObject o = new JSONObject();
        try {
            o.put("ts", System.currentTimeMillis());
            o.put("event", event != null ? event.name() : "UNKNOWN");
        } catch (Exception ignored) {}
        synchronized (EVENTS) {
            EVENTS.addLast(o);
            while (EVENTS.size() > MAX_EVENTS) EVENTS.removeFirst();
        }
        Log.i(TAG, "diagnostics event=" + (event != null ? event.name() : "UNKNOWN"));
    }

    static JSONArray snapshot() {
        JSONArray arr = new JSONArray();
        synchronized (EVENTS) {
            for (JSONObject o : EVENTS) arr.put(o);
        }
        return arr;
    }
}
