package net.localmcp.mobile.phone;

import android.content.Context;
import java.util.concurrent.atomic.AtomicLong;

/** LocalMCP Phase 1 minimal screen-hold shim. */
final class ControlScreenHold {
    private final AtomicLong gen = new AtomicLong(0);

    ControlScreenHold(Context ctx) {}

    long generation() {
        return gen.get();
    }

    boolean begin(long ticket, long leaseTtlMs) {
        return false;
    }

    void sent(long ticket, long leaseTtlMs) {}

    void cancel() {
        gen.incrementAndGet();
    }

    void checkWindow(String pkg) {}
}
