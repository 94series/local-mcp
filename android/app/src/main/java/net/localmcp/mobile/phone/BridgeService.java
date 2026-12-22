package net.localmcp.mobile.phone;

import android.content.Context;

/** LocalMCP Phase 1 minimal bridge lifecycle shim (no Go/tsfunnel server). */
final class BridgeService {
    static volatile String PACKAGE = "net.localmcp.mobile";

    private BridgeService() {}

    static void ensureStarted(Context ctx) {
        if (ctx != null) PACKAGE = ctx.getPackageName();
        BridgeState.get().serviceRunning = true;
    }

    static void accessibilityChanged() {
        BridgeState.get().accessibilityConnected = PhoneAccessibilityService.instance != null;
        if (BridgeState.get().accessibilityConnected) {
            BridgeState.get().serviceRunning = true;
        }
    }

    static void accessibilityChanged(Context ctx, boolean connected) {
        if (ctx != null) PACKAGE = ctx.getPackageName();
        BridgeState.get().accessibilityConnected = connected;
        if (connected) {
            BridgeState.get().serviceRunning = true;
        }
    }

    static void refreshPowerAndDataState(Context ctx) {
        // No-op in Phase 1.
    }

    static void setPaused(Context ctx, boolean paused) {
        InputPauseGuard.setPaused(ctx, paused);
        BridgeState.get().paused = paused;
        if (paused) {
            PhoneAccessibilityService.clearScreenshotsNow();
            FileTransferStore.shared().clear();
        }
    }
}
