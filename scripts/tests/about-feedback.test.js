import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_ISSUE_BASE_URL,
  buildReportIssueUrl,
  buildSanitizedDiagnostics,
  resolveCommunityLink,
  sanitizeDiagnosticText,
} from "../../src/ui/public/about-feedback.js";
import { SUPPORTED_UI_LOCALES, UI_LOCALES } from "../../src/ui/copy.js";

const FEEDBACK_KEYS = [
  "meAboutFeedbackTitle",
  "meCopyDiagnosticsTitle",
  "meCopyDiagnosticsSub",
  "meCopiedDiagnosticsToast",
  "meCopyDiagnosticsFailedToast",
  "meReportIssueTitle",
  "meCommunityTitle",
];

test("sanitizeDiagnosticText strips secrets, tokens, cookies, full domains, emails, and user paths", () => {
  const raw = [
    "ERR Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig",
    "secret=my-super-secret-value token: abcdef1234567890",
    "cookie=lmcp_sid=99887766554433221100; api_key=sk-1234567890abcdef",
    "ghp_1234567890abcdef1234567890abcdef",
    "https://mcp-4060-29bh.localmcp.net/mcp?token=topsecret",
    "host mcp-4060-stable.localmcp.net user@example.com 192.168.1.42:8080",
    "C:\\Users\\quietphoenix\\Documents\\secret.txt /Users/alice/app.log /home/bob/config",
  ].join(" ");

  const clean = sanitizeDiagnosticText(raw, { maxLength: 500 });
  assert.doesNotMatch(clean, /eyJhbGciOi/);
  assert.doesNotMatch(clean, /my-super-secret-value/);
  assert.doesNotMatch(clean, /abcdef1234567890/);
  assert.doesNotMatch(clean, /sk-1234567890abcdef/);
  assert.doesNotMatch(clean, /ghp_1234567890abcdef/);
  assert.doesNotMatch(clean, /topsecret/);
  assert.doesNotMatch(clean, /mcp-4060-29bh\.localmcp\.net/i);
  assert.doesNotMatch(clean, /mcp-4060-stable\.localmcp\.net/i);
  assert.doesNotMatch(clean, /user@example\.com/i);
  assert.doesNotMatch(clean, /192\.168\.1\.42/);
  assert.doesNotMatch(clean, /quietphoenix/i);
  assert.doesNotMatch(clean, /\/Users\/alice/);
  assert.doesNotMatch(clean, /\/home\/bob/);
});

test("diagnostics never expose arbitrary error text, PIN, internal hosts, IPv6 or disguised metadata", () => {
  const out = buildSanitizedDiagnostics({
    version: "v1.2.3-secret-pin-123456",
    lang: "secret123456",
    errors: ["PIN: 123456 host intranet.corp IPv6 2001:db8::1234", "timeout password='hidden value'"],
  });
  for (const secret of ["123456", "intranet.corp", "2001:db8::1234", "hidden value", "secret"]) {
    assert.ok(!out.includes(secret));
  }
  assert.match(out, /- Errors: error \| timeout/);
  assert.match(out, /- Version: unknown/);
  assert.match(out, /- Lang: en/);
});

test("buildSanitizedDiagnostics formats compact metadata with at most 2 sanitized errors", () => {
  const out = buildSanitizedDiagnostics({
    version: "v0.3.1-beta.5",
    platform: "android",
    channel: "preview",
    transport: "p2p_udp",
    latencyMs: "42 ms",
    lang: "zh",
    errors: [
      "Failed calling https://mcp-4060-29bh.localmcp.net with token=lmcp_secret123456",
      "Timeout reading C:\\Users\\alice\\config.json",
      "Third error should be truncated out",
    ],
  });

  assert.match(out, /- Version: v0\.3\.1-beta\.5/);
  assert.match(out, /- Platform: android/);
  assert.match(out, /- Channel: preview/);
  assert.match(out, /- Transport: p2p/);
  assert.match(out, /- Latency: 42ms/);
  assert.match(out, /- Lang: zh/);
  assert.doesNotMatch(out, /mcp-4060-29bh\.localmcp\.net/);
  assert.doesNotMatch(out, /lmcp_secret123456/);
  assert.doesNotMatch(out, /alice/);
  assert.doesNotMatch(out, /Third error/);
});

test("buildReportIssueUrl pre-fills GitHub issue body safely", () => {
  const diag = buildSanitizedDiagnostics({ version: "0.3.0", platform: "desktop", lang: "en" });
  const url = buildReportIssueUrl(diag);
  assert.ok(url.startsWith(`${DEFAULT_ISSUE_BASE_URL}?body=`));
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("body"), diag);
});

test("issue body and copied diagnostics share only sanitized fields", () => {
  const secret = "token=private-value@example.invalid";
  const diagnostics = buildSanitizedDiagnostics({
    platform: "android",
    channel: "preview",
    version: "0.3.1-beta.5",
    errors: [secret],
  });
  const issueBody = new URL(buildReportIssueUrl(diagnostics)).searchParams.get("body");
  assert.equal(issueBody, diagnostics);
  assert.doesNotMatch(diagnostics, /private-value|example\.invalid/);
  assert.match(diagnostics, /- Errors: error/);
});

test("diagnostics do not infer an update channel from version or unknown values", () => {
  for (const version of ["", "0.3.1", "0.3.1-beta.5"]) {
    for (const channel of ["", "unrecognized"]) {
      assert.match(buildSanitizedDiagnostics({ version, channel }), /- Channel: unknown/);
    }
  }
  assert.match(buildSanitizedDiagnostics({ channel: "stable" }), /- Channel: stable/);
  assert.match(buildSanitizedDiagnostics({ channel: "preview" }), /- Channel: preview/);
});

test("latency rejects arbitrary text containing a numeric suffix", () => {
  const diagnostics = buildSanitizedDiagnostics({ latencyMs: "token=12345ms" });
  assert.match(diagnostics, /- Latency: --/);
  assert.doesNotMatch(diagnostics, /12345/);
  assert.match(buildSanitizedDiagnostics({ latencyMs: "42 ms" }), /- Latency: 42ms/);
});

test("diagnostics use route identifiers instead of translated display labels", () => {
  for (const route of ["local", "lan", "p2p", "relay"]) {
    assert.match(buildSanitizedDiagnostics({ transport: route }), new RegExp(`- Transport: ${route}`));
  }
  for (const label of ["Local Direct", "云端中转", "LAN Direct"]) {
    assert.match(buildSanitizedDiagnostics({ transport: label }), /- Transport: unknown/);
  }
});

test("resolveCommunityLink hides empty, hash, javascript, and placeholder links", () => {
  assert.equal(resolveCommunityLink(""), "");
  assert.equal(resolveCommunityLink("   "), "");
  assert.equal(resolveCommunityLink("#"), "");
  assert.equal(resolveCommunityLink("javascript:alert(1)"), "");
  assert.equal(resolveCommunityLink("http://example.com/group"), "");
  assert.equal(resolveCommunityLink("https://example.com/group"), "");
  assert.equal(resolveCommunityLink("https://placeholder.local/chat"), "");
  assert.equal(resolveCommunityLink("https://discord.gg/localmcp"), "https://discord.gg/localmcp");
});

test("copy.js exposes about-feedback keys across all 9 locales", () => {
  for (const loc of SUPPORTED_UI_LOCALES) {
    const rooms = UI_LOCALES[loc]?.workbench?.rooms;
    assert.ok(rooms, `Missing workbench.rooms copy for locale ${loc}`);
    for (const key of FEEDBACK_KEYS) {
      assert.equal(typeof rooms[key], "string", `Missing workbench.rooms.${key} for locale ${loc}`);
      assert.ok(rooms[key].trim().length > 0, `Empty workbench.rooms.${key} for locale ${loc}`);
    }
  }
});
