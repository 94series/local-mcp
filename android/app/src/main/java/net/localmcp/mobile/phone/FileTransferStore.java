package net.localmcp.mobile.phone;

/** LocalMCP Phase 1 stub. */
final class FileTransferStore {
    private static final FileTransferStore INSTANCE = new FileTransferStore();

    private FileTransferStore() {}

    static FileTransferStore shared() {
        return INSTANCE;
    }

    void clear() {}
}
