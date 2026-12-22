package net.localmcp.mobile.phone;

import android.content.Context;
import android.graphics.Rect;

/** LocalMCP Phase 1 no-op overlay shim (visual cursor overlay deferred). */
final class AgentOverlay {
    static final String WINDOW_TITLE = "LocalMCP Control Indicator";
    static final long GLIDE_CAP_MS = 350;
    static final long NODE_LONG_HOLD_MS = 600;

    AgentOverlay(Context ctx) {}

    void onActionStart(String callerName, String action) {}

    void onActionEnd(long leaseTtlMs) {}

    void hideNow() {}

    void suppressForScreenshot(boolean suppress) {}

    void moveTo(int x, int y) {}

    void moveInto(Rect r) {}

    void glideTo(int x, int y) {}

    void glideInto(Rect r) {}

    void press(int x, int y, long holdMs) {}

    void drag(int x1, int y1, int x2, int y2, long durationMs) {}

    void nudge(int x, int y, int dx, int dy) {}

    void curtainChanged() {}

    void destroy() {}
}
