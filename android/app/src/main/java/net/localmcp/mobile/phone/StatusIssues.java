package net.localmcp.mobile.phone;

import java.util.ArrayList;
import java.util.List;

/** LocalMCP Phase 1 minimal status issues collector. */
final class StatusIssues {
    static final class Issue {
        final String code;
        final String userAction;

        Issue(String code, String userAction) {
            this.code = code;
            this.userAction = userAction;
        }
    }

    private StatusIssues() {}

    static List<Issue> collect(
            BridgeState state,
            boolean accessibilityEnabled,
            Boolean accessibilityConfigured,
            boolean notifListenerEnabled,
            boolean notifListenerGranted,
            boolean batteryOptIgnored,
            boolean postNotifsGranted,
            long nowSec) {
        List<Issue> list = new ArrayList<>();
        if (!accessibilityEnabled) {
            list.add(new Issue("accessibility_disabled", "Enable LocalMCP Accessibility Service in system settings."));
        }
        if (!notifListenerGranted || !notifListenerEnabled) {
            list.add(new Issue("notification_listener_disabled", "Enable LocalMCP Notification Access in system settings."));
        }
        return list;
    }
}
