package net.localmcp.mobile.phone;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import org.json.JSONObject;

/** LocalMCP Phase 1 minimal clipboard shim. */
final class ClipboardActivity {
    private ClipboardActivity() {}

    static JSONObject read(Context ctx, long deadline) throws BridgeException {
        try {
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null) {
                throw BridgeException.notSent("clipboard_unavailable", "ClipboardManager unavailable.");
            }
            ClipData clip = cm.getPrimaryClip();
            String text = "";
            if (clip != null && clip.getItemCount() > 0) {
                CharSequence cs = clip.getItemAt(0).coerceToText(ctx);
                if (cs != null) text = cs.toString();
            }
            return new JSONObject()
                    .put("outcome", BridgeException.SENT)
                    .put("action", "read")
                    .put("text", text);
        } catch (BridgeException e) {
            throw e;
        } catch (Throwable t) {
            throw BridgeException.notSent("clipboard_error", String.valueOf(t));
        }
    }

    static JSONObject write(Context ctx, String text) throws BridgeException {
        try {
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null) {
                throw BridgeException.notSent("clipboard_unavailable", "ClipboardManager unavailable.");
            }
            cm.setPrimaryClip(ClipData.newPlainText("localmcp", text));
            return new JSONObject()
                    .put("outcome", BridgeException.SENT)
                    .put("action", "write")
                    .put("length", text != null ? text.length() : 0);
        } catch (BridgeException e) {
            throw e;
        } catch (Throwable t) {
            throw BridgeException.notSent("clipboard_error", String.valueOf(t));
        }
    }
}
