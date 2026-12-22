package net.localmcp.mobile.phone;

import android.content.Context;

/** LocalMCP Phase 1 no-op AMOLED black-screen shim. */
final class BlackScreen {
    static final class Pass implements AutoCloseable {
        volatile boolean intercepted = false;

        boolean canDispatch() {
            return true;
        }

        @Override
        public void close() {}
    }

    BlackScreen(Context ctx) {}

    void show() {}

    void remove() {}

    Pass allow(int x, int y) {
        return new Pass();
    }

    Pass allow(int[] starts) {
        return new Pass();
    }
}
