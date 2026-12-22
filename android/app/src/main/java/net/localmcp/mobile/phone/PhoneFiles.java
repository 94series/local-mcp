package net.localmcp.mobile.phone;

import android.content.Context;
import org.json.JSONObject;

/** LocalMCP Phase 1 stub (phone_files deferred past Phase 1). */
final class PhoneFiles {
    private PhoneFiles() {}

    static JSONObject dispatch(Context ctx, PhoneAccessibilityService ax, JSONObject p) throws BridgeException {
        throw BridgeException.notSent("unsupported_in_phase1", "phone_files is out of scope for Phase 1.");
    }
}
