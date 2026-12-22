package net.localmcp.mobile.phone;

import android.content.Context;
import java.util.concurrent.CountDownLatch;

/**
 * LocalMCP Phase 1 stub for non-credential keyguard dismissal.
 * Always closes without unlocking credential-protected lock screens.
 */
public class LockScreenActivity {
    static final class Request {
        final CountDownLatch closed = new CountDownLatch(1);
        volatile boolean granted = false;
    }

    static void open(Context ctx, Request request) {
        if (request != null) {
            request.granted = false;
            request.closed.countDown();
        }
    }

    static void withdraw(Request request) {
        if (request != null) {
            request.closed.countDown();
        }
    }
}
