# Android Phone Control Core Upstream Mapping

The phone-control core under `android/app/src/main/java/net/localmcp/mobile/phone/`
is selectively ported from **HyunSeob/droidpod** (MIT License, Copyright (c) 2026 HyunSeob).

- Upstream repository: `https://github.com/HyunSeob/droidpod`
- Upstream commit: `d96b593` (`Add a manual AMOLED black screen for remote control on Android 13+ (#94)`)
- License: MIT (see repository root `THIRD_PARTY_NOTICES.md` and `NOTICE`)
- Package rename: `me.hyunseob.droidpod` -> `net.localmcp.mobile.phone`

## Ported files (minimal diff from upstream)

| LocalMCP path | Upstream file | Notes |
| --- | --- | --- |
| `phone/Selector.java` | `android-app/src/me/hyunseob/droidpod/Selector.java` | Zero-coupling selector engine |
| `phone/ScreenTree.java` | `android-app/src/me/hyunseob/droidpod/ScreenTree.java` | Zero-coupling accessibility tree serializer |
| `phone/Screenshot.java` | `android-app/src/me/hyunseob/droidpod/Screenshot.java` | Zero-coupling screenshot geometry/encoding |
| `phone/SensitiveApps.java` | `android-app/src/me/hyunseob/droidpod/SensitiveApps.java` | Zero-coupling package/prefix guard parser |
| `phone/BridgeException.java` | `android-app/src/me/hyunseob/droidpod/BridgeException.java` | `sent` / `not_sent` / `unknown` structured contract |
| `phone/GuardText.java` | `android-app/src/me/hyunseob/droidpod/GuardText.java` | Protected notification text normalization |
| `phone/InputPauseGuard.java` | `android-app/src/me/hyunseob/droidpod/InputPauseGuard.java` | Pause epoch guard across concurrent/in-flight inputs |
| `phone/ListMerge.java` | `android-app/src/me/hyunseob/droidpod/ListMerge.java` | Scroll list deduplication helper |
| `phone/Visibility.java` | `android-app/src/me/hyunseob/droidpod/Visibility.java` | Node visibility helper |
| `phone/OperationLog.java` | `android-app/src/me/hyunseob/droidpod/OperationLog.java` | Duplicate reply claim tracking (explicit `OperationLog.Entry` generic type for javac 21) |
| `phone/ImeEditor.java` | `android-app/src/me/hyunseob/droidpod/ImeEditor.java` | Text input helper |
| `phone/SafeUrls.java` | `android-app/src/me/hyunseob/droidpod/SafeUrls.java` | URL safety checks for `open_url` |
| `phone/LockScreen.java` | `android-app/src/me/hyunseob/droidpod/LockScreen.java` | Credential lock-screen detection/refusal |
| `phone/VolumePause.java` | `android-app/src/me/hyunseob/droidpod/VolumePause.java` | Double Volume Down pause detector |
| `phone/NotificationBridgeService.java` | `android-app/src/me/hyunseob/droidpod/NotificationBridgeService.java` | Notification reader + `RemoteInput` quick reply |
| `phone/RpcDispatcher.java` | `android-app/src/me/hyunseob/droidpod/RpcDispatcher.java` | Action dispatch, single-writer busy lock, outcome semantics |
| `phone/PhoneAccessibilityService.java` | `android-app/src/me/hyunseob/droidpod/PhoneAccessibilityService.java` | Core accessibility service |
| `res/xml/accessibility_service_config.xml` | `android-app/res/xml/accessibility_service_config.xml` | Accessibility capability descriptor |

## LocalMCP Phase 1 shims (not from upstream)

- `phone/Prefs.java` — SharedPreferences shim; **pre-seeds common banking, payment, wallet, and password manager packages** (user-editable), with Sensitive App Guard enabled by default.
- `phone/BridgeService.java`, `phone/BridgeState.java` — minimal lifecycle/state shims.
- `phone/AgentOverlay.java`, `phone/BlackScreen.java`, `phone/ControlScreenHold.java` — minimal no-op shims (visual cursor overlay and AMOLED black screen deferred).
- `phone/ActivityLog.java`, `phone/Diagnostics.java`, `phone/AccessibilityMonitor.java`, `phone/StatusIssues.java` — minimal local metadata-only log/diagnostics/status helpers (drops DroidPod UI `R.string` references).
- `phone/ClipboardActivity.java`, `phone/ImageStore.java`, `phone/LegacyScreenCapture.java` — minimal clipboard/image-cache/legacy stubs.
- `phone/LockScreenActivity.java`, `phone/Webhooks.java`, `phone/PhoneFiles.java`, `phone/FileRules.java`, `phone/FileTransferStore.java`, `phone/Updater.java`, `phone/UpdateRules.java` — minimal Phase 1 stubs.

## Intentionally excluded

- Go `tsfunnel` server (Tailscale Funnel/ACME/OAuth/MCP HTTP server)
- `MainActivity`, `MainUi`, `SetupExtras`, `ShareReceiverActivity`
- `Updater` self-update source (GitHub Releases)
- `goja` JS script engine (`phone_script*`)
- `ControlClient`, `LocalLink`, `TsSupervisor`, `TsEvents`
- `BlackScreen` UI overlay
- Default-empty sensitive apps list (LocalMCP pre-seeds bank/payment/password apps)
