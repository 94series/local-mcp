import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildCmsReleasePayload,
  buildDryRunSummary,
  extractRelativeReleasePath,
  pushCmsRelease,
  redactSensitiveText,
  resolveCmsWebhookSecret,
  signCmsWebhookRequest,
} from "../push-cms-release.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const FAKE_SHA_WIN = "a".repeat(64);
const FAKE_SHA_PORTABLE = "b".repeat(64);
const FAKE_SHA_MAC_DMG = "c".repeat(64);
const FAKE_SHA_ANDROID = "d".repeat(64);
const FAKE_SHA_LINUX = "e".repeat(64);

test("buildCmsReleasePayload builds stable payload matching cms.ts schema with GitHub URLs and relative mirror paths", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lmcp-cms-stable-"));
  try {
    await writeFile(path.join(dir, "LocalMCP-0.3.0-win-x64.msi"), "win-msi");
    await writeFile(path.join(dir, "LocalMCP-win-x64.msi"), "win-msi-dup");
    await writeFile(path.join(dir, "LocalMCP-0.3.0-mac-arm64.dmg"), "mac-dmg");
    await writeFile(path.join(dir, "LocalMCP-0.3.0-android.apk"), "apk");
    await writeFile(path.join(dir, "LocalMCP-0.3.0-app.zip"), "legacy-delta");
    await writeFile(path.join(dir, "LocalMCP-app-manifest.json"), "{}");
    await writeFile(
      path.join(dir, "SHA256SUMS.txt"),
      [
        `${FAKE_SHA_WIN}  LocalMCP-0.3.0-win-x64.msi`,
        `${FAKE_SHA_MAC_DMG}  LocalMCP-0.3.0-mac-arm64.dmg`,
        `${FAKE_SHA_ANDROID}  LocalMCP-0.3.0-android.apk`,
      ].join("\n") + "\n"
    );
    await writeFile(path.join(dir, "release-notes.md"), "# LocalMCP v0.3.0\n\nNotes body.\n");
    const vjPath = path.join(dir, "version.json");
    await writeFile(
      vjPath,
      JSON.stringify({
        version: "0.3.0",
        releasedAt: "2026-12-19",
        releasePage: "https://github.com/ssesweb/local-mcp/releases/latest",
        notes: ["First highlight", "Second highlight"],
        notesI18n: {
          zh: ["中文要点一", "中文要点二"],
          en: ["First highlight", "Second highlight"],
        },
        downloads: {
          winSetup: "https://dl.localmcp.net/releases/download/v0.3.0/LocalMCP-0.3.0-win-x64.msi",
          winPortable: "https://github.com/ssesweb/local-mcp/releases/download/v0.3.0/LocalMCP-0.3.0-win-x64-portable.zip",
          appDeltaZip: "https://github.com/ssesweb/local-mcp/releases/download/v0.3.0/LocalMCP-0.3.0-app.zip",
          appManifest: "https://github.com/ssesweb/local-mcp/releases/download/v0.3.0/LocalMCP-app-manifest.json",
          checksums: "https://github.com/ssesweb/local-mcp/releases/download/v0.3.0/SHA256SUMS.txt",
        },
      })
    );

    const payload = await buildCmsReleasePayload({
      channel: "stable",
      tag: "v0.3.0",
      assetsDir: dir,
      versionJsonPath: vjPath,
      sumsPath: path.join(dir, "SHA256SUMS.txt"),
      notesFilePath: path.join(dir, "release-notes.md"),
      commitSha: "1ba117d28ef041a64f999acc8f559b85b5d0169d",
    });

    assert.equal(payload.channel, "stable");
    assert.equal(payload.tag, "v0.3.0");
    assert.equal(payload.version, "0.3.0");
    assert.equal(payload.title, "LocalMCP v0.3.0");
    assert.equal(payload.date, "2026-12-19");
    assert.equal(payload.is_rolling_preview, false);
    assert.equal(payload.is_latest_stable, true);
    assert.equal(payload.is_latest_preview, false);
    assert.equal(payload.archived, true);
    assert.equal(payload.short_sha, "1ba117d");
    assert.equal(payload.release_url, "https://github.com/ssesweb/local-mcp/releases/tag/v0.3.0");

    // Locale maps for summary, highlights, notes (matching cms.ts)
    assert.deepEqual(payload.summary, {
      en: "First highlight",
      zh: "中文要点一",
    });
    assert.deepEqual(payload.highlights, {
      en: ["First highlight", "Second highlight"],
      zh: ["中文要点一", "中文要点二"],
    });
    assert.deepEqual(payload.notes, {
      en: ["First highlight", "Second highlight"],
      zh: ["中文要点一", "中文要点二"],
    });

    // Checksums emitted as sha256sum string[] lines
    assert.deepEqual(payload.checksums, [
      `${FAKE_SHA_ANDROID}  LocalMCP-0.3.0-android.apk`,
      `${FAKE_SHA_MAC_DMG}  LocalMCP-0.3.0-mac-arm64.dmg`,
      `${FAKE_SHA_WIN}  LocalMCP-0.3.0-win-x64.msi`,
    ]);

    // Build metadata object preserves variant, checksums_path, notes_markdown
    assert.equal(payload.build_meta.variant, "stable");
    assert.equal(payload.build_meta.stage, null);
    assert.equal(payload.build_meta.archive_tag, null);
    assert.equal(payload.build_meta.checksums_path, "releases/download/v0.3.0/SHA256SUMS.txt");
    assert.equal(payload.build_meta.notes_markdown, "# LocalMCP v0.3.0\n\nNotes body.");

    // Every asset has https GitHub URL, clean name, non-negative int size_bytes, lowercase hex or "", and relative mirror_path
    for (const asset of payload.assets) {
      assert.match(asset.url, /^https:\/\/github\.com\/ssesweb\/local-mcp\/releases\//);
      assert.doesNotMatch(asset.name, /[\\/]/);
      assert.equal(Number.isInteger(asset.size_bytes) && asset.size_bytes >= 0, true);
      assert.match(asset.sha256, /^(?:[0-9a-f]{64})?$/);
      assert.doesNotMatch(asset.mirror_path, /^https?:\/\//i);
      if (asset.latest_alias_path) {
        assert.doesNotMatch(asset.latest_alias_path, /^https?:\/\//i);
      }
      assert.doesNotMatch(asset.name, /-app\.zip$|app-manifest\.json$/i);
    }

    const winMsi = payload.assets.find((a) => a.name === "LocalMCP-0.3.0-win-x64.msi");
    assert.ok(winMsi);
    assert.equal(winMsi.url, "https://github.com/ssesweb/local-mcp/releases/download/v0.3.0/LocalMCP-0.3.0-win-x64.msi");
    assert.equal(winMsi.mirror_path, "releases/download/v0.3.0/LocalMCP-0.3.0-win-x64.msi");
    assert.equal(winMsi.latest_alias_path, "releases/latest/download/LocalMCP-win-x64.msi");
    assert.equal(winMsi.sha256, FAKE_SHA_WIN);
    assert.equal(winMsi.platform, "windows");
    assert.equal(winMsi.kind, "installer");

    const dupAlias = payload.assets.find((a) => a.name === "LocalMCP-win-x64.msi");
    assert.equal(dupAlias, undefined, "unversioned alias binary should not duplicate versioned entry");

    const androidApk = payload.assets.find((a) => a.name === "LocalMCP-0.3.0-android.apk");
    assert.ok(androidApk);
    assert.equal(androidApk.latest_alias_path, "releases/latest/download/LocalMCP-android.apk");
    assert.equal(androidApk.sha256, FAKE_SHA_ANDROID);

    const portableFromManifest = payload.assets.find((a) => a.name === "LocalMCP-0.3.0-win-x64-portable.zip");
    assert.ok(portableFromManifest);
    assert.equal(portableFromManifest.url, "https://github.com/ssesweb/local-mcp/releases/download/v0.3.0/LocalMCP-0.3.0-win-x64-portable.zip");
    assert.equal(portableFromManifest.mirror_path, "releases/download/v0.3.0/LocalMCP-0.3.0-win-x64-portable.zip");
    assert.equal(portableFromManifest.latest_alias_path, "releases/latest/download/LocalMCP-win-x64-portable.zip");
    assert.equal(portableFromManifest.size_bytes, 0);
    assert.equal(portableFromManifest.sha256, "");

    const drySummary = buildDryRunSummary(payload, "https://localmcp.net/api/cms/release-upsert?secret=abc");
    assert.equal(drySummary.dryRun, true);
    assert.equal(drySummary.targetUrl, "https://localmcp.net/api/cms/release-upsert");
    assert.equal(drySummary.checksumCount, 3);
    assert.deepEqual(drySummary.summaryLocales, ["en", "zh"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("buildCmsReleasePayload builds archive and rolling preview payloads with merged untouched platform assets", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lmcp-cms-preview-"));
  try {
    const archiveDir = path.join(dir, "archive");
    const rollingDir = path.join(dir, "rolling");
    await writeFile(path.join(dir, "archive-notes.md"), "Archive preview notes");
    await writeFile(path.join(dir, "rolling-notes.md"), "Rolling preview notes");

    const fsMod = await import("node:fs/promises");
    await fsMod.mkdir(archiveDir, { recursive: true });
    await fsMod.mkdir(rollingDir, { recursive: true });

    await writeFile(path.join(archiveDir, "LocalMCP-0.3.1-alpha.2-win-x64.msi"), "win");
    await writeFile(path.join(archiveDir, "LocalMCP-0.3.1-alpha.2-app.zip"), "delta");
    await writeFile(
      path.join(archiveDir, "SHA256SUMS.txt"),
      `${FAKE_SHA_WIN}  LocalMCP-0.3.1-alpha.2-win-x64.msi\n`
    );
    const archiveManifestPath = path.join(archiveDir, "preview-version.json");
    await writeFile(
      archiveManifestPath,
      JSON.stringify({
        channel: "preview",
        stage: "alpha",
        version: "0.3.1-alpha.2",
        archiveTag: "v0.3.1-alpha.2",
        targets: ["win"],
        sourceVersion: "0.3.0",
        shortSha: "abc1234",
        commitSha: "abc1234567890",
        publishedAt: "2026-12-23T02:00:00.000Z",
        releasePage: "https://github.com/ssesweb/local-mcp/releases/tag/v0.3.1-alpha.2",
        summary: "Windows alpha hotfix",
        summaryI18n: { en: "Windows alpha hotfix", zh: "Windows 预览版热修" },
        highlights: ["Fix installer path"],
        notes: ["Fix installer path"],
        notesI18n: { en: ["Fix installer path"] },
        downloads: {
          winSetup: "https://github.com/ssesweb/local-mcp/releases/download/v0.3.1-alpha.2/LocalMCP-0.3.1-alpha.2-win-x64.msi",
          checksums: "https://github.com/ssesweb/local-mcp/releases/download/v0.3.1-alpha.2/SHA256SUMS.txt",
          sha256: {
            "LocalMCP-0.3.1-alpha.2-win-x64.msi": FAKE_SHA_WIN,
          },
        },
      })
    );

    const archivePayload = await buildCmsReleasePayload({
      channel: "preview",
      variant: "archive",
      tag: "v0.3.1-alpha.2",
      assetsDir: archiveDir,
      versionJsonPath: archiveManifestPath,
      sumsPath: path.join(archiveDir, "SHA256SUMS.txt"),
      notesFilePath: path.join(dir, "archive-notes.md"),
    });

    assert.equal(archivePayload.channel, "preview");
    assert.equal(archivePayload.title, "LocalMCP v0.3.1-alpha.2");
    assert.equal(archivePayload.date, "2026-12-23");
    assert.equal(archivePayload.is_rolling_preview, false);
    assert.equal(archivePayload.is_latest_stable, false);
    assert.equal(archivePayload.is_latest_preview, false);
    assert.equal(archivePayload.archived, true);
    assert.equal(archivePayload.build_meta.variant, "archive");
    assert.equal(archivePayload.build_meta.archive_tag, "v0.3.1-alpha.2");
    assert.equal(archivePayload.build_meta.stage, "alpha");
    assert.deepEqual(archivePayload.summary, {
      en: "Windows alpha hotfix",
      zh: "Windows 预览版热修",
    });
    assert.deepEqual(archivePayload.highlights, {
      en: ["Fix installer path"],
      zh: ["Fix installer path"],
    });
    assert.deepEqual(archivePayload.notes, {
      en: ["Fix installer path"],
      zh: ["Fix installer path"],
    });
    assert.ok(archivePayload.assets.some((a) => a.mirror_path === "releases/download/v0.3.1-alpha.2/LocalMCP-0.3.1-alpha.2-app.zip"));

    await writeFile(path.join(rollingDir, "LocalMCP-preview-win-x64.msi"), "win-rolling");
    await writeFile(
      path.join(rollingDir, "SHA256SUMS-preview.txt"),
      `${FAKE_SHA_PORTABLE}  LocalMCP-preview-win-x64.msi\n`
    );
    const rollingManifestPath = path.join(rollingDir, "preview-version.json");
    await writeFile(
      rollingManifestPath,
      JSON.stringify({
        channel: "preview",
        stage: "alpha",
        version: "0.3.1-alpha.2",
        archiveTag: "v0.3.1-alpha.2",
        targets: ["win"],
        platformVersions: {
          win: "0.3.1-alpha.2",
          linux: "0.3.1-alpha.1",
        },
        sourceVersion: "0.3.0",
        shortSha: "abc1234",
        commitSha: "abc1234567890",
        publishedAt: "2026-12-23T02:00:00.000Z",
        releasePage: "https://github.com/ssesweb/local-mcp/releases/tag/v0.3.1-alpha.2",
        summary: "Windows alpha hotfix",
        highlights: ["Fix installer path"],
        notes: ["Fix installer path"],
        downloads: {
          winSetup: "https://dl.localmcp.net/releases/download/v0.3.1-alpha.2/LocalMCP-0.3.1-alpha.2-win-x64.msi",
          linuxAppImage: "https://github.com/ssesweb/local-mcp/releases/download/v0.3.1-alpha.1/LocalMCP-0.3.1-alpha.1-linux-x64.AppImage",
          checksums: "https://github.com/ssesweb/local-mcp/releases/download/preview/SHA256SUMS-preview.txt",
          sha256: {
            "LocalMCP-0.3.1-alpha.1-linux-x64.AppImage": FAKE_SHA_LINUX,
          },
        },
      })
    );

    const rollingPayload = await buildCmsReleasePayload({
      channel: "preview",
      variant: "rolling",
      tag: "preview",
      assetsDir: rollingDir,
      versionJsonPath: rollingManifestPath,
      sumsPath: path.join(rollingDir, "SHA256SUMS-preview.txt"),
      notesFilePath: path.join(dir, "rolling-notes.md"),
    });

    assert.equal(rollingPayload.channel, "preview");
    assert.equal(rollingPayload.tag, "preview");
    assert.equal(rollingPayload.title, "LocalMCP preview");
    assert.equal(rollingPayload.date, "2026-12-23");
    assert.equal(rollingPayload.is_rolling_preview, true);
    assert.equal(rollingPayload.is_latest_stable, false);
    assert.equal(rollingPayload.is_latest_preview, true);
    assert.equal(rollingPayload.archived, false);
    assert.equal(rollingPayload.build_meta.variant, "rolling");
    assert.equal(rollingPayload.build_meta.archive_tag, "v0.3.1-alpha.2");
    assert.equal(rollingPayload.build_meta.checksums_path, "releases/download/preview/SHA256SUMS-preview.txt");
    assert.deepEqual(rollingPayload.build_meta.platform_versions, { linux: "0.3.1-alpha.1", win: "0.3.1-alpha.2" });
    assert.deepEqual(rollingPayload.summary, {
      en: "Windows alpha hotfix",
      zh: "Windows alpha hotfix",
    });

    const untouchedLinux = rollingPayload.assets.find((a) => a.name === "LocalMCP-0.3.1-alpha.1-linux-x64.AppImage");
    assert.ok(untouchedLinux, "rolling payload should retain untouched platform asset from manifest");
    assert.equal(untouchedLinux.url, "https://github.com/ssesweb/local-mcp/releases/download/v0.3.1-alpha.1/LocalMCP-0.3.1-alpha.1-linux-x64.AppImage");
    assert.equal(untouchedLinux.mirror_path, "releases/download/v0.3.1-alpha.1/LocalMCP-0.3.1-alpha.1-linux-x64.AppImage");
    assert.equal(untouchedLinux.size_bytes, 0);
    assert.equal(untouchedLinux.sha256, FAKE_SHA_LINUX);
    assert.equal(extractRelativeReleasePath("https://dl-cn.localmcp.quietphoenix.top/releases/download/preview/preview-version.json"), "releases/download/preview/preview-version.json");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("buildCmsReleasePayload rejects mismatched channel tags to protect stable isolation", async () => {
  await assert.rejects(
    () => buildCmsReleasePayload({ channel: "stable", tag: "v0.3.1-alpha.1" }),
    /Invalid stable tag/
  );
  await assert.rejects(
    () => buildCmsReleasePayload({ channel: "stable", tag: "preview" }),
    /Invalid stable tag/
  );
  await assert.rejects(
    () => buildCmsReleasePayload({ channel: "preview", variant: "rolling", tag: "v0.3.1-alpha.1" }),
    /must use tag "preview"/
  );
  await assert.rejects(
    () => buildCmsReleasePayload({ channel: "preview", variant: "archive", tag: "v0.3.0" }),
    /Invalid preview archive tag/
  );
});

test("HMAC-SHA256 signing, secret isolation, and log redaction work cleanly", () => {
  const rawBody = JSON.stringify({ channel: "stable", tag: "v0.3.0" });
  const secret = "super-secret-value-123";
  const ts = "1766458104";
  const nonce = "0123456789abcdef0123456789abcdef";
  const signed = signCmsWebhookRequest({ secret, rawBody, timestamp: ts, nonce });

  const expectedHex = createHmac("sha256", secret)
    .update(`${ts}.${nonce}.${rawBody}`, "utf8")
    .digest("hex");
  assert.equal(signed.signature, `sha256=${expectedHex}`);
  assert.equal(signed.headers["X-LocalMCP-CMS-Timestamp"], ts);
  assert.equal(signed.headers["X-LocalMCP-CMS-Nonce"], nonce);
  assert.equal(signed.headers["X-LocalMCP-CMS-Signature"], `sha256=${expectedHex}`);

  // Preview NEVER falls back to stable or generic webhook secrets
  assert.deepEqual(
    resolveCmsWebhookSecret({
      channel: "preview",
      env: { CMS_STABLE_WEBHOOK_SECRET: "stable-only", CMS_WEBHOOK_SECRET: "generic-only" },
    }),
    { secret: "", secretEnvName: "CMS_PREVIEW_WEBHOOK_SECRET" }
  );
  assert.deepEqual(
    resolveCmsWebhookSecret({
      channel: "preview",
      env: { CMS_PREVIEW_WEBHOOK_SECRET: "preview-only", CMS_STABLE_WEBHOOK_SECRET: "stable-only" },
    }),
    { secret: "preview-only", secretEnvName: "CMS_PREVIEW_WEBHOOK_SECRET" }
  );
  assert.deepEqual(
    resolveCmsWebhookSecret({
      channel: "stable",
      env: { CMS_STABLE_WEBHOOK_SECRET: "stable-only", CMS_PREVIEW_WEBHOOK_SECRET: "preview-only" },
    }),
    { secret: "stable-only", secretEnvName: "CMS_STABLE_WEBHOOK_SECRET" }
  );
  assert.deepEqual(
    resolveCmsWebhookSecret({
      channel: "stable",
      env: { CMS_WEBHOOK_SECRET: "legacy-stable" },
    }),
    { secret: "legacy-stable", secretEnvName: "CMS_WEBHOOK_SECRET" }
  );

  const redacted = redactSensitiveText(`echo ${secret} sha256=${expectedHex} ?token=xyz`, secret);
  assert.ok(!redacted.includes(secret));
  assert.ok(!redacted.includes(expectedHex));
  assert.ok(!redacted.includes("xyz"));
  assert.match(redacted, /\[REDACTED\]/);
});

test("pushCmsRelease skips gracefully with exit-0 result when secret is missing and supports dry-run", async () => {
  const payload = await buildCmsReleasePayload({ channel: "stable", tag: "v0.3.0" });
  const logs = [];
  let fetchCalled = false;

  const skipped = await pushCmsRelease({
    payload,
    env: {},
    fetchImpl: async () => {
      fetchCalled = true;
      return new Response("unexpected", { status: 500 });
    },
    log: (m) => logs.push(m),
  });
  assert.equal(skipped.ok, true);
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.reason, "missing_secret");
  assert.equal(skipped.secretEnvName, "CMS_STABLE_WEBHOOK_SECRET");
  assert.equal(fetchCalled, false);
  assert.ok(logs.some((m) => m.includes("SKIP")));

  const dryRes = await pushCmsRelease({
    payload,
    dryRun: true,
    env: {},
    fetchImpl: async () => {
      fetchCalled = true;
      return new Response("unexpected", { status: 500 });
    },
    log: (m) => logs.push(m),
  });
  assert.equal(dryRes.ok, true);
  assert.equal(dryRes.dryRun, true);
  assert.equal(fetchCalled, false);
});

test("pushCmsRelease retries on 503 with fresh nonces then succeeds, and stops immediately on 400", async () => {
  const payload = await buildCmsReleasePayload({ channel: "preview", variant: "rolling", tag: "preview" });
  const secret = "preview-hmac-secret-987";
  const seenNonces = [];
  const logs = [];
  let attempt = 0;

  const retryOk = await pushCmsRelease({
    payload,
    url: "https://localmcp.net/api/cms/release-upsert",
    env: { CMS_PREVIEW_WEBHOOK_SECRET: secret },
    baseDelayMs: 1,
    sleepImpl: async () => {},
    nonceFn: () => `nonce-${attempt + 1}`,
    nowMs: () => 1766458104000,
    log: (m) => logs.push(m),
    fetchImpl: async (_url, init) => {
      attempt += 1;
      seenNonces.push(init.headers["X-LocalMCP-CMS-Nonce"]);
      const expected = createHmac("sha256", secret)
        .update(`${init.headers["X-LocalMCP-CMS-Timestamp"]}.${init.headers["X-LocalMCP-CMS-Nonce"]}.${init.body}`, "utf8")
        .digest("hex");
      assert.equal(init.headers["X-LocalMCP-CMS-Signature"], `sha256=${expected}`);
      if (attempt === 1) {
        return new Response("upstream busy", { status: 503 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  assert.equal(retryOk.ok, true);
  assert.equal(retryOk.attempts, 2);
  assert.equal(retryOk.status, 200);
  assert.deepEqual(seenNonces, ["nonce-1", "nonce-2"]);
  for (const line of logs) {
    assert.ok(!line.includes(secret), "logs must never contain secret");
    assert.ok(!line.includes("sha256="), "logs must never contain signatures");
  }

  let badCalls = 0;
  const badLogs = [];
  const badRes = await pushCmsRelease({
    payload,
    env: { CMS_PREVIEW_WEBHOOK_SECRET: secret },
    baseDelayMs: 1,
    sleepImpl: async () => {},
    log: (m) => badLogs.push(m),
    fetchImpl: async () => {
      badCalls += 1;
      return new Response(`bad payload ${secret}`, { status: 400 });
    },
  });
  assert.equal(badRes.ok, false);
  assert.equal(badRes.status, 400);
  assert.equal(badRes.attempts, 1);
  assert.equal(badRes.retryable, false);
  assert.ok(!badRes.error.includes(secret));
  assert.equal(badCalls, 1);
});

test("release.yml and preview-release.yml wire non-blocking CMS webhook steps after sync-r2-mirror.mjs", async () => {
  const releaseWf = await readFile(path.join(REPO_ROOT, ".github", "workflows", "release.yml"), "utf8");
  const previewWf = await readFile(path.join(REPO_ROOT, ".github", "workflows", "preview-release.yml"), "utf8");

  assert.match(
    releaseWf,
    /node scripts\/sync-r2-mirror\.mjs[\s\S]*continue-on-error:\s*true[\s\S]*CMS_STABLE_WEBHOOK_SECRET:\s*\$\{\{\s*secrets\.CMS_STABLE_WEBHOOK_SECRET\s*\}\}[\s\S]*node scripts\/push-cms-release\.mjs[\s\S]*--channel stable/
  );
  assert.doesNotMatch(
    releaseWf,
    /node scripts\/push-cms-release\.mjs[\s\S]*CMS_PREVIEW_WEBHOOK_SECRET/
  );

  assert.match(
    previewWf,
    /node scripts\/sync-r2-mirror\.mjs[\s\S]*continue-on-error:\s*true[\s\S]*CMS_PREVIEW_WEBHOOK_SECRET:\s*\$\{\{\s*secrets\.CMS_PREVIEW_WEBHOOK_SECRET\s*\}\}[\s\S]*node scripts\/push-cms-release\.mjs[\s\S]*--channel preview[\s\S]*--variant archive[\s\S]*node scripts\/push-cms-release\.mjs[\s\S]*--channel preview[\s\S]*--variant rolling/
  );
  assert.doesNotMatch(
    previewWf,
    /CMS_STABLE_WEBHOOK_SECRET/
  );
});
