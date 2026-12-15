import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { parseWindowsVersionParts } = require("../../desktop/build/build-release.cjs");
const { buildBundledPackageManifest } = require("../../desktop/build/release-bins.cjs");

test("parseWindowsVersionParts maps stable and SemVer 2.0 phased prereleases into monotonic 4-part Windows numeric versions", () => {
  assert.deepEqual(parseWindowsVersionParts("0.2.10"), {
    numeric: "0.2.10.0",
    buildNumber: "",
  });
  assert.deepEqual(parseWindowsVersionParts("0.3.0-alpha.1"), {
    numeric: "0.3.0.1001",
    buildNumber: "1001",
  });
  assert.deepEqual(parseWindowsVersionParts("0.3.0-beta.1"), {
    numeric: "0.3.0.2001",
    buildNumber: "2001",
  });
  assert.deepEqual(parseWindowsVersionParts("0.3.0-beta.10"), {
    numeric: "0.3.0.2010",
    buildNumber: "2010",
  });
  assert.deepEqual(parseWindowsVersionParts("0.3.0-rc.2"), {
    numeric: "0.3.0.3002",
    buildNumber: "3002",
  });
  assert.deepEqual(parseWindowsVersionParts("0.3.0-preview.42"), {
    numeric: "0.3.0.42",
    buildNumber: "42",
  });
  assert.deepEqual(parseWindowsVersionParts("v0.3.0-preview.70000"), {
    numeric: "0.3.0.65535",
    buildNumber: "65535",
  });
});

test("buildBundledPackageManifest honors versionOverride without mutating repository package.json", () => {
  const repoPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  const { prodPkg } = buildBundledPackageManifest({
    rootDir: REPO_ROOT,
    versionOverride: "0.3.0-preview.99",
  });
  assert.equal(prodPkg.version, "0.3.0-preview.99");
  const repoPkgAfter = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  assert.equal(repoPkgAfter.version, repoPkg.version);
});

test("scripts/pack-npm.js applies LOCALMCP_BUILD_VERSION only in temporary CLI package directory", () => {
  const repoPkgBefore = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  const outDir = execFileSync(process.execPath, [path.join(REPO_ROOT, "scripts", "pack-npm.js")], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    windowsHide: true,
    env: {
      ...process.env,
      LOCALMCP_BUILD_VERSION: "0.3.0-preview.123",
    },
  }).trim();
  try {
    assert.ok(outDir && existsSync(path.join(outDir, "package.json")), "Expected packed CLI directory");
    const cliPkg = JSON.parse(readFileSync(path.join(outDir, "package.json"), "utf8"));
    assert.equal(cliPkg.name, "localmcp-cli");
    assert.equal(cliPkg.version, "0.3.0-preview.123");
    const repoPkgAfter = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
    assert.equal(repoPkgAfter.version, repoPkgBefore.version);
  } finally {
    if (outDir && existsSync(outDir)) {
      rmSync(outDir, { recursive: true, force: true });
    }
  }
});

test("preview-release.yml & release.yml cover all 4 platforms, lock npm --tag preview via OIDC, keep prerelease isolated, and avoid duplicate Android pushes", () => {
  const previewWf = readFileSync(path.join(REPO_ROOT, ".github", "workflows", "preview-release.yml"), "utf8");
  const releaseWf = readFileSync(path.join(REPO_ROOT, ".github", "workflows", "release.yml"), "utf8");
  assert.match(previewWf, /^  workflow_call:/m);
  assert.match(previewWf, /^  workflow_dispatch:/m);
  assert.doesNotMatch(previewWf, /^  push:/m, "preview-release.yml should be invoked via release.yml on preview push to avoid duplicate runs");
  assert.match(previewWf, /cancel-in-progress:\s*true/);
  assert.match(previewWf, /contents:\s*write/);
  assert.match(previewWf, /LocalMCP-android-preview\.apk/);
  assert.match(previewWf, /LocalMCP-preview-win-x64\.msi/);
  assert.match(previewWf, /LocalMCP-preview-win-x64-portable\.zip/);
  assert.match(previewWf, /LocalMCP-preview-mac-arm64\.dmg/);
  assert.match(previewWf, /LocalMCP-preview-mac-arm64\.zip/);
  assert.match(previewWf, /SHA256SUMS-preview\.txt/);
  assert.match(previewWf, /preview-version\.json/);
  assert.match(previewWf, /npm run desktop:ui\s*\n\s*npm run ui:web\s*\n\s*npm run check/);
  assert.match(previewWf, /prerelease_stage:/);
  assert.match(previewWf, /prerelease_version:/);
  assert.match(previewWf, /\^\[\s*0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+-\(alpha\|beta\|rc\)\\\.\[1-9\]\[0-9\]\*\$/);
  assert.match(previewWf, /generate-android-version\.mjs --compute-code/);
  assert.match(previewWf, /refs\/tags\/\$\{ARCHIVE_TAG\}:refs\/tags\/\$\{ARCHIVE_TAG\}/);
  assert.match(previewWf, /refs\/tags\/preview:refs\/tags\/preview/);
  assert.match(previewWf, /--prerelease/);
  assert.doesNotMatch(previewWf, /gh release (?:create|edit)[^\n]*--latest/);
  assert.match(previewWf, /npx localmcp-cli@preview/);
  assert.match(previewWf, /\btargets:/);
  assert.match(previewWf, /\brun_android:/);
  assert.match(previewWf, /\brun_win:/);
  assert.match(previewWf, /\brun_mac:/);
  assert.match(previewWf, /\brun_npm:/);
  assert.match(previewWf, /needs\.prepare\.outputs\.run_android\s*==\s*'true'/);
  assert.match(previewWf, /needs\.prepare\.outputs\.run_win\s*==\s*'true'/);
  assert.match(previewWf, /needs\.prepare\.outputs\.run_mac\s*==\s*'true'/);
  assert.match(previewWf, /needs\.prepare\.outputs\.run_npm\s*==\s*'true'/);
  assert.match(previewWf, /always\(\) && inputs\.dry_run != true && needs\.prepare\.result == 'success'/);
  assert.match(previewWf, /platformVersions/);

  assert.match(releaseWf, /branches:\s*\n\s*-\s*preview/);
  assert.match(releaseWf, /!\(startsWith\(github\.ref, 'refs\/tags\/v'\) && contains\(github\.ref_name, '-'\)\)/);
  assert.match(releaseWf, /uses:\s*\.\/\.github\/workflows\/preview-release\.yml/);
  assert.match(releaseWf, /targets:\s*"all"/);
  assert.match(releaseWf, /always\(\) && needs\.preview-pipeline\.result == 'success' && needs\.preview-pipeline\.outputs\.run_npm == 'true'/);
  assert.match(releaseWf, /npm run desktop:ui\s*\n\s*npm run ui:web/);
  assert.match(releaseWf, /id-token:\s*write/);
  assert.match(releaseWf, /npm publish "\$TGZ_PATH" --tag preview --provenance --access public/);
  assert.match(releaseWf, /github\.ref != 'refs\/heads\/preview'/);

  const androidWf = readFileSync(path.join(REPO_ROOT, ".github", "workflows", "android-apk.yml"), "utf8");
  assert.doesNotMatch(androidWf, /^  push:/m, "android-apk.yml should not duplicate push builds on preview");
  assert.match(androidWf, /^  pull_request:/m);
});

test("buildPreviewChangelogNotes extracts categorized trilingual highlights and preview-release.yml integrates it", async () => {
  const { buildPreviewChangelogNotes } = await import("../format-release-notes.mjs");
  const out = buildPreviewChangelogNotes({
    commits: [
      { sha: "adc5ca9", subject: "feat(ui): 补全用户多类型附件展示与会话内嵌子代理抽屉交互" },
      { sha: "e14bd25", subject: "fix(sessions): 修复 POSIX 平台下 Windows 路径附件去重一致性" },
      { sha: "9999999", subject: "chore(merge): 合入临时分支" },
    ],
    previewVersion: "0.3.0-beta.5",
    shortSha: "e14bd25",
    builtTargets: ["android", "win", "mac", "npm"],
    prevTag: "v0.3.0-beta.4",
  });
  assert.equal(out.notesI18n.zh.length, 2);
  assert.ok(out.notesI18n.zh[0].startsWith("[新增] "));
  assert.ok(out.notesI18n.zh[1].startsWith("[修复] "));
  assert.ok(out.notesI18n.en[0].startsWith("[Feat] "));
  assert.ok(out.notesI18n.ja[0].startsWith("[新機能] "));
  assert.notEqual(out.summary, out.highlights[0]);
  assert.ok(out.markdown.includes("adc5ca9"));

  const wf = readFileSync(path.join(REPO_ROOT, ".github", "workflows", "preview-release.yml"), "utf8");
  assert.ok(wf.includes("buildPreviewChangelogNotes"));
  assert.ok(wf.includes("preview-changelog.md"));
});
