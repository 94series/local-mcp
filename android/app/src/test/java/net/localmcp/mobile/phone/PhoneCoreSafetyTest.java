package net.localmcp.mobile.phone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class PhoneCoreSafetyTest {
    @Test
    public void defaultSensitiveAppsPreSeedsBankingPaymentAndPasswordManagers() {
        SensitiveApps apps = SensitiveApps.of(Prefs.DEFAULT_SENSITIVE_APPS);
        assertTrue(apps.covers("com.eg.android.AlipayGphone"));
        assertTrue(apps.covers("com.unionpay"));
        assertTrue(apps.covers("com.icbc"));
        assertTrue(apps.covers("com.chinamworld.main"));
        assertTrue(apps.covers("cmb.pb"));
        assertTrue(apps.covers("com.vivo.wallet"));
        assertTrue(apps.covers("com.google.android.apps.walletnfcrel"));
        assertTrue(apps.covers("com.onepassword.android"));
        assertTrue(apps.covers("com.x8bit.bitwarden"));
        assertTrue(apps.covers("com.google.android.apps.authenticator2"));
        assertFalse(apps.covers("com.android.settings"));
        assertFalse(apps.covers("com.android.deskclock"));
    }

    @Test
    public void sensitiveAppsSupportsUserOptOutAndExactMatching() {
        SensitiveApps base = SensitiveApps.of("com.venmo, com.example.pay.*");
        assertTrue(base.covers("com.venmo"));
        assertFalse(base.covers("com.venmoney"));
        assertTrue(base.covers("com.example.pay.wallet"));

        SensitiveApps edited = base.unprotect("com.venmo").unprotect("com.example.pay.wallet");
        assertFalse(edited.covers("com.venmo"));
        assertFalse(edited.covers("com.example.pay.wallet"));
        assertTrue(edited.covers("com.example.pay.bank"));
    }

    @Test
    public void volumePauseDetectsDoublePressAndRejectsHeldRepeat() {
        VolumePause vp = new VolumePause();
        assertFalse(vp.press(1, true, 100L, false));
        assertFalse(vp.press(1, false, 150L, false));
        assertTrue(vp.press(1, true, 300L, false));

        assertFalse(vp.press(1, true, 1000L, false));
        assertFalse(vp.press(1, true, 1100L, true));
        assertFalse(vp.press(1, true, 1200L, false));
    }

    @Test
    public void bridgeExceptionProducesStructuredOutcomes() {
        BridgeException notSent = BridgeException.notSent("busy", "Still running.");
        assertEquals("not_sent", notSent.outcome);
        assertEquals("busy", notSent.code);

        BridgeException unknown = BridgeException.unknown("internal_error", "Uncertain.");
        assertEquals("unknown", unknown.outcome);

        BridgeException guarded = BridgeException.blockedApp("com.eg.android.AlipayGphone");
        assertEquals("not_sent", guarded.outcome);
        assertEquals("blocked_app", guarded.code);
    }

    @Test
    public void safeUrlsValidatesTailscaleAndOwnHost() {
        assertTrue(SafeUrls.isTailscale("https://login.tailscale.com/a/b"));
        assertFalse(SafeUrls.isTailscale("http://login.tailscale.com/a/b"));
        assertFalse(SafeUrls.isTailscale("javascript:alert(1)"));
        assertTrue(SafeUrls.isOwnHost("https://PHONE.example.ts.net/consent", "https://phone.example.ts.net"));
        assertFalse(SafeUrls.isOwnHost("https://evil.example/consent", "https://phone.example.ts.net"));
    }
}
