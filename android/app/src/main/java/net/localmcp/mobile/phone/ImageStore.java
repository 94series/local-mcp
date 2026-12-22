package net.localmcp.mobile.phone;

import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/** LocalMCP Phase 1 minimal in-memory TTL screenshot store. */
final class ImageStore {
    static final long TTL_MS = 10 * 60 * 1000L;
    private static final int MAX_ENTRIES = 16;

    static final class Entry {
        final String caller;
        final byte[] jpeg;
        final long storedAt;

        Entry(String caller, byte[] jpeg, long storedAt) {
            this.caller = caller;
            this.jpeg = jpeg;
            this.storedAt = storedAt;
        }
    }

    private final LinkedHashMap<String, Entry> entries = new LinkedHashMap<>();

    synchronized String put(String caller, byte[] jpeg, long nowMs) {
        prune(nowMs);
        String id = "img_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        entries.put(id, new Entry(caller == null ? "" : caller, jpeg, nowMs));
        while (entries.size() > MAX_ENTRIES) {
            Iterator<String> it = entries.keySet().iterator();
            if (it.hasNext()) {
                it.next();
                it.remove();
            }
        }
        return id;
    }

    synchronized byte[] get(String id, long nowMs) {
        prune(nowMs);
        Entry e = entries.get(id);
        return e != null ? e.jpeg : null;
    }

    synchronized int size() {
        return entries.size();
    }

    synchronized void clear() {
        entries.clear();
    }

    private void prune(long nowMs) {
        Iterator<Map.Entry<String, Entry>> it = entries.entrySet().iterator();
        while (it.hasNext()) {
            Entry e = it.next().getValue();
            if (nowMs - e.storedAt > TTL_MS) it.remove();
        }
    }
}
