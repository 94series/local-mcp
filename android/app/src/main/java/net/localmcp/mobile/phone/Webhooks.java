package net.localmcp.mobile.phone;

import android.content.Context;
import org.json.JSONObject;

/** LocalMCP Phase 1 no-op webhook shim. */
final class Webhooks {
    private Webhooks() {}

    static boolean dispatchNotificationWebhook(Context ctx, JSONObject notification) {
        return false;
    }
}
