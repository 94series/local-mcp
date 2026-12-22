package net.localmcp.mobile.phone;

import android.content.Context;
import android.graphics.Bitmap;
import android.os.Build;

/** LocalMCP Phase 1 legacy screenshot stub (Android 11+ uses Accessibility takeScreenshot). */
final class LegacyScreenCapture {
    interface Guard {
        void check() throws BridgeException;
    }

    private LegacyScreenCapture() {}

    static boolean isLegacy() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.R;
    }

    static boolean ready() {
        return false;
    }

    static boolean consentPending() {
        return false;
    }

    static void release() {}

    static void release(Context ctx) {}

    static Bitmap capture(Context ctx, Guard guard) throws BridgeException {
        throw BridgeException.notSent("legacy_capture_unsupported",
                "MediaProjection legacy capture is not enabled in Phase 1 (requires Android 11+).");
    }
}
