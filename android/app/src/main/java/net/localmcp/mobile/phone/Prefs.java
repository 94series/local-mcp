package net.localmcp.mobile.phone;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * LocalMCP Phase 1 minimal preferences shim.
 *
 * Unlike upstream DroidPod (which starts with an empty Sensitive App Guard list),
 * LocalMCP pre-seeds common banking, payment, wallet, and password manager apps
 * while allowing the owner to customize or opt out individual entries.
 */
final class Prefs {
    static final String PREFS = "localmcp_phone_control";
    static final String KEY_PAUSED = "paused";
    static final String KEY_SENSITIVE_GUARD = "sensitive_guard_enabled";
    static final String KEY_SENSITIVE_APPS = "sensitive_apps";
    static final String KEY_HARDWARE_PAUSE = "hardware_pause_enabled";
    static final String KEY_SHOW_OVERLAY = "show_overlay_enabled";

    static final String DEFAULT_SENSITIVE_APPS = String.join(", ",
            // Payment and wallets
            "com.eg.android.AlipayGphone",
            "com.unionpay",
            "com.google.android.apps.walletnfcrel",
            "com.paypal.android.p2pmobile",
            "com.venmo",
            "com.vivo.wallet",
            "com.mipay.wallet",
            "com.huawei.wallet",
            "com.samsung.android.spay",
            // Major banking apps
            "com.icbc",
            "com.chinamworld.main",
            "com.android.bankabc",
            "com.chinamworld.bocmbci",
            "cmb.pb",
            "com.pingan.paces.ccms",
            "com.ecitic.bank.mobile",
            "com.bankcomm.Bankcomm",
            "com.cgbchina.xpt",
            "com.spdbccc.app",
            "com.cebbank.mobile.cemb",
            "com.yitong.mbank.psbc",
            // Password managers and authenticators
            "com.onepassword.android",
            "com.agilebits.onepassword",
            "com.x8bit.bitwarden",
            "com.kunzisoft.keepass.free",
            "keepass2android.keepass2android",
            "com.lastpass.lpandroid",
            "com.dashlane",
            "com.authy.authy",
            "com.google.android.apps.authenticator2",
            "com.microsoft.azureauthenticator");

    private Prefs() {}

    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean isPaused(Context ctx) {
        return prefs(ctx).getBoolean(KEY_PAUSED, false);
    }

    static boolean sensitiveGuardEnabled(Context ctx) {
        return prefs(ctx).getBoolean(KEY_SENSITIVE_GUARD, true);
    }

    static void setSensitiveGuardEnabled(Context ctx, boolean enabled) {
        prefs(ctx).edit().putBoolean(KEY_SENSITIVE_GUARD, enabled).apply();
    }

    static SensitiveApps sensitiveApps(Context ctx) {
        SharedPreferences p = prefs(ctx);
        String saved = p.contains(KEY_SENSITIVE_APPS)
                ? p.getString(KEY_SENSITIVE_APPS, DEFAULT_SENSITIVE_APPS)
                : DEFAULT_SENSITIVE_APPS;
        if (saved == null) saved = DEFAULT_SENSITIVE_APPS;
        return SensitiveApps.of(saved);
    }

    static void setSensitiveApps(Context ctx, String csv) {
        String value = csv == null ? "" : csv;
        prefs(ctx).edit().putString(KEY_SENSITIVE_APPS, value).apply();
        NotificationBridgeService.protectedAppsChanged(ctx);
    }

    static void resetSensitiveApps(Context ctx) {
        prefs(ctx).edit().putString(KEY_SENSITIVE_APPS, DEFAULT_SENSITIVE_APPS).apply();
        NotificationBridgeService.protectedAppsChanged(ctx);
    }

    static boolean hardwarePauseEnabled(Context ctx) {
        return prefs(ctx).getBoolean(KEY_HARDWARE_PAUSE, true);
    }

    static boolean showOverlayEnabled(Context ctx) {
        return prefs(ctx).getBoolean(KEY_SHOW_OVERLAY, false);
    }

    static String networkMode(Context ctx) {
        return "local_phase1";
    }

    static String getPairingCode(Context ctx) {
        return "";
    }

    static String redactOwnSecrets(String text) {
        return text == null ? "" : text;
    }

    static String redactOwnSecrets(Context ctx, String text) {
        return text == null ? "" : text;
    }
}
