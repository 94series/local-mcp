package net.localmcp.mobile.phone;

import android.content.Context;
import org.json.JSONObject;

/** LocalMCP Phase 1 stub (self-updater excluded). */
final class Updater {
    private Updater() {}

    static boolean installing() {
        return false;
    }

    static JSONObject statusJson(Context ctx) {
        JSONObject o = new JSONObject();
        try {
            o.put("supported", false);
        } catch (Exception ignored) {}
        return o;
    }

    static JSONObject fromAgent(Context ctx, String callerId, long budgetMs) throws BridgeException {
        throw BridgeException.notSent("unsupported_in_phase1", "phone_update is excluded in LocalMCP Phase 1.");
    }
}
