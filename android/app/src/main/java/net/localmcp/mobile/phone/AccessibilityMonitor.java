package net.localmcp.mobile.phone;

import android.content.ComponentName;
import android.content.Context;
import android.provider.Settings;
import android.text.TextUtils;

/** LocalMCP Phase 1 minimal accessibility monitor shim. */
final class AccessibilityMonitor {
    private AccessibilityMonitor() {}

    static boolean configured(Context ctx) {
        try {
            String enabled = Settings.Secure.getString(
                    ctx.getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
            if (TextUtils.isEmpty(enabled)) return false;
            String expected = new ComponentName(ctx, PhoneAccessibilityService.class).flattenToString();
            String expectedShort = new ComponentName(ctx, PhoneAccessibilityService.class).flattenToShortString();
            for (String part : enabled.split(":")) {
                if (expected.equalsIgnoreCase(part) || expectedShort.equalsIgnoreCase(part)) {
                    return true;
                }
            }
        } catch (Throwable ignored) {}
        return false;
    }

    static BridgeException disconnected(Context ctx) {
        if (configured(ctx)) {
            return BridgeException.notSent("accessibility_unbound",
                    "Accessibility service is enabled but not connected yet. Toggle it off and on if it persists.");
        }
        return BridgeException.notSent("accessibility_disabled",
                "Accessibility service is not enabled for LocalMCP on this device.");
    }
}
