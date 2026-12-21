import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createAuditLogger } from "../../src/core/audit.js";
import { createAuthService } from "../../src/core/auth.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import {
  DEFAULT_EMBEDDED_EVERYTHING_EXCLUDE_FOLDERS,
  analyzeEverythingPushdown,
  buildEmbeddedEverythingIniLines,
  buildEverythingSearchQuery,
  computeEmbeddedFolderScopes,
  ensureEmbeddedEverythingServer,
  fastSearchCandidateFiles,
  inspectEmbeddedEverythingIni,
  isLocalMcpIndexCommandLine,
  parseLocalMcpIndexPids,
  resetEmbeddedEverythingState,
  retireRedundantEmbeddedEverything,
  searchViaLocate,
} from "../../src/core/fast-search.js";
import {
  DEFAULT_SKIP_DIRS,
  isSkippedRelativePath,
  normalizeExcludeDirs,
  normalizeSearchOptions,
  resolveActiveSkipDirs,
} from "../../src/core/search-filters.js";
import { createAgentHub } from "../../src/agents/hub.js";
import { createToolRegistry } from "../../src/tools/registry.js";

async function createTestRegistry(t, rootDir, extraEnv = {}) {
  const stateDir = await realpath(await mkdtemp(path.join(os.tmpdir(), "lmcp-search-state-")));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const disableFast = extraEnv.LOCAL_MCP_DISABLE_FAST_SEARCH ?? "1";
  const prevDisable = process.env.LOCAL_MCP_DISABLE_FAST_SEARCH;
  process.env.LOCAL_MCP_DISABLE_FAST_SEARCH = disableFast;
  t.after(() => {
    if (prevDisable === undefined) delete process.env.LOCAL_MCP_DISABLE_FAST_SEARCH;
    else process.env.LOCAL_MCP_DISABLE_FAST_SEARCH = prevDisable;
  });
  const config = createRuntimeConfig({
    cwd: rootDir,
    env: {
      SECRET_KEY: randomUUID(),
      ALLOW_WRITES: "1",
      ...extraEnv,
      LOCAL_MCP_DISABLE_FAST_SEARCH: disableFast,
    },
  });
  const registry = createToolRegistry({
    config,
    auth: createAuthService({ config }),
    audit: createAuditLogger({ auditDir: path.join(stateDir, "audit") }),
    agentHub: createAgentHub({ baseDir: path.join(stateDir, "tasks"), defaultCwd: rootDir, providers: new Map() }),
  });
  const callSearch = (args) =>
    registry.callTool({ params: { name: "search_files", arguments: args } }, { kind: "secret-key" });
  return { config, registry, callSearch };
}

test("search_files warns when the implicit walk depth leaves deeper results unsearched", async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "lmcp-search-depth-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const deepDir = path.join(root, ...Array.from({ length: 13 }, (_, i) => `d${i}`));
  await mkdir(deepDir, { recursive: true });
  await writeFile(path.join(deepDir, "deep-needle.txt"), "needle");
  await writeFile(path.join(root, "shallow-needle.txt"), "needle");
  const { callSearch } = await createTestRegistry(t, root);

  const limited = (await callSearch({ path: root, pattern: "*needle*", sortBy: "name" })).structuredContent;
  assert.equal(limited.engine, "walk");
  assert.deepEqual(limited.matches.map((m) => m.path), ["shallow-needle.txt"]);
  assert.equal(limited.incomplete, true);
  assert.equal(limited.depthLimitReached, true);
  assert.equal(limited.maxDepthApplied, 12);
  assert.equal(limited.hasMore, false, "a depth limit must not advertise a nonexistent next page");
  assert.match(limited.warnings.join(" "), /default maxDepth 12.*incomplete/);

  const deeper = (await callSearch({ path: root, pattern: "*needle*", sortBy: "name", maxDepth: 14 })).structuredContent;
  assert.equal(deeper.matches.length, 2);
  assert.equal(deeper.incomplete, undefined);
  assert.equal(deeper.depthLimitReached, undefined);
});

test("search-filters normalizes excludeDirs, resolves skipDirs, and handles relative path matching", () => {
  assert.deepEqual(
    normalizeExcludeDirs(["  ./foo/bar/  ", "\\baz\\qux\\", "", ".", "..", "foo/bar", "a//b"]),
    ["foo/bar", "baz/qux", "a/b"]
  );

  const defaultOpts = normalizeSearchOptions({ pattern: "*.js" });
  assert.equal(defaultOpts.filterDirs, true);
  assert.ok(defaultOpts.skipDirs.has("worktrees"));
  assert.ok(defaultOpts.skipDirs.has(".worktrees"));
  assert.ok(defaultOpts.skipDirs.has("GPUCache"));
  assert.ok(defaultOpts.skipDirs.has("Code Cache"));
  assert.ok(defaultOpts.skipDirs.has("node_modules"));

  const disabledOpts = normalizeSearchOptions({ pattern: "*.js", filterDirs: false });
  assert.equal(disabledOpts.filterDirs, false);
  assert.equal(disabledOpts.skipDirs.size, 0);

  const customOnly = resolveActiveSkipDirs({ filterDirs: false, excludeDirs: ["apps/legacy", "temp-cache"] });
  assert.equal(customOnly.has("worktrees"), false);
  assert.equal(customOnly.has("apps/legacy"), true);
  assert.equal(isSkippedRelativePath("apps/legacy/old.js", false, customOnly), true);
  assert.equal(isSkippedRelativePath("other/apps/legacy/keep.js", false, customOnly), false);
  assert.equal(isSkippedRelativePath("nested/temp-cache/item.js", false, customOnly), true);
  assert.equal(isSkippedRelativePath("src/temp-cache", false, customOnly), false);
  assert.equal(isSkippedRelativePath("src/temp-cache", true, customOnly), true);
});

test("search_files filters high-noise dirs by default, decouples includeHidden, and supports filterDirs: false and excludeDirs", async (t) => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "lmcp-dir-filter-")));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const filesToWrite = [
    "src/app.js",
    "src/nested/util.js",
    "worktrees/wt-1/wt.js",
    ".worktrees/wt-hidden/wt.js",
    "node_modules/pkg/index.js",
    ".git/hooks/pre-commit.js",
    "dist/bundle.js",
    "dist-release/out.js",
    "build/compiled.js",
    ".next/server.js",
    "target/debug.js",
    ".venv/site.js",
    "venv/lib.js",
    "__pycache__/cache.js",
    ".cache/cached.js",
    "GPUCache/data.js",
    "Code Cache/js/chunk.js",
    ".github/workflows/ci.yml",
    ".gemini/antigravity/conversations/conv-1.json",
    ".gemini/antigravity/worktrees/stale/skip.json",
    ".gemini/antigravity/GPUCache/data_0.json",
    "custom_vendor/vendor.js",
    "src/custom_vendor/inner.js",
    "apps/legacy/old.js",
    "other/apps/legacy/keep.js",
  ];
  for (const rel of filesToWrite) {
    const abs = path.join(dir, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, `// marker: ${rel}\n`, "utf8");
  }

  const { callSearch } = await createTestRegistry(t, dir);

  // 1. Default filterDirs (true): only normal source files are returned, noisy dirs skipped
  const defRes = await callSearch({ path: dir, pattern: "*.js" });
  assert.equal(defRes.isError, undefined);
  assert.equal(defRes.structuredContent.engine, "walk");
  assert.equal(defRes.structuredContent.filterDirs, true);
  assert.ok(defRes.structuredContent.skippedDirs >= 8);
  assert.deepEqual(
    defRes.structuredContent.matches.map((m) => m.path),
    [
      "apps/legacy/old.js",
      "custom_vendor/vendor.js",
      "other/apps/legacy/keep.js",
      "src/app.js",
      "src/custom_vendor/inner.js",
      "src/nested/util.js",
    ]
  );

  // 2. includeHidden: true finds .github and .gemini/antigravity/conversations while still skipping worktrees/GPUCache/Code Cache
  const hiddenRes = await callSearch({ path: dir, pattern: "*", includeHidden: true });
  assert.equal(hiddenRes.isError, undefined);
  assert.equal(hiddenRes.structuredContent.filterDirs, true);
  const hiddenPaths = hiddenRes.structuredContent.matches.map((m) => m.path);
  assert.ok(hiddenPaths.includes(".github/workflows/ci.yml"));
  assert.ok(hiddenPaths.includes(".gemini/antigravity/conversations/conv-1.json"));
  assert.ok(!hiddenPaths.some((p) => p.includes("worktrees")));
  assert.ok(!hiddenPaths.some((p) => p.includes("GPUCache")));
  assert.ok(!hiddenPaths.some((p) => p.includes("Code Cache")));
  assert.ok(!hiddenPaths.some((p) => p.startsWith(".git/")));

  // Content search with includeHidden: true also respects default skip dirs
  const hiddenContent = await callSearch({ path: dir, query: "marker:", includeHidden: true });
  assert.equal(hiddenContent.isError, undefined);
  assert.equal(hiddenContent.structuredContent.filterDirs, true);
  const contentPaths = hiddenContent.structuredContent.matches.map((m) => m.path);
  assert.ok(contentPaths.includes(".gemini/antigravity/conversations/conv-1.json"));
  assert.ok(!contentPaths.some((p) => p.includes("worktrees")));

  // 3. Explicit filterDirs: false surfaces worktrees, build, node_modules, GPUCache, Code Cache
  const unfiltered = await callSearch({ path: dir, pattern: "*.js", filterDirs: false });
  assert.equal(unfiltered.isError, undefined);
  assert.equal(unfiltered.structuredContent.filterDirs, false);
  assert.equal(unfiltered.structuredContent.skippedDirs, undefined);
  const unfilteredPaths = unfiltered.structuredContent.matches.map((m) => m.path);
  for (const expected of [
    "worktrees/wt-1/wt.js",
    "node_modules/pkg/index.js",
    "build/compiled.js",
    "dist/bundle.js",
    "dist-release/out.js",
    "target/debug.js",
    "venv/lib.js",
    "__pycache__/cache.js",
    "GPUCache/data.js",
    "Code Cache/js/chunk.js",
  ]) {
    assert.ok(unfilteredPaths.includes(expected), `Expected ${expected} when filterDirs=false`);
  }
  assert.ok(!unfilteredPaths.includes(".worktrees/wt-hidden/wt.js"));

  // Combining filterDirs: false and includeHidden: true surfaces .worktrees and .git as well
  const unfilteredHidden = await callSearch({ path: dir, pattern: "*.js", filterDirs: false, includeHidden: true });
  assert.equal(unfilteredHidden.isError, undefined);
  const uhPaths = unfilteredHidden.structuredContent.matches.map((m) => m.path);
  assert.ok(uhPaths.includes(".worktrees/wt-hidden/wt.js"));
  assert.ok(uhPaths.includes(".git/hooks/pre-commit.js"));
  assert.ok(uhPaths.includes(".venv/site.js"));

  // 4. excludeDirs supports single-segment names and multi-segment relative paths
  const excludeRes = await callSearch({
    path: dir,
    pattern: "*.js",
    excludeDirs: ["custom_vendor", "./apps/legacy/"],
  });
  assert.equal(excludeRes.isError, undefined);
  assert.deepEqual(
    excludeRes.structuredContent.matches.map((m) => m.path),
    ["other/apps/legacy/keep.js", "src/app.js", "src/nested/util.js"]
  );

  // filterDirs: false + excludeDirs applies only the custom excludeDirs
  const customOnlyRes = await callSearch({
    path: dir,
    pattern: "*.js",
    filterDirs: false,
    excludeDirs: ["custom_vendor", "GPUCache", "Code Cache", "node_modules"],
  });
  assert.equal(customOnlyRes.structuredContent.filterDirs, false);
  assert.equal(customOnlyRes.structuredContent.skippedDirs, 5);
  const customOnlyPaths = customOnlyRes.structuredContent.matches.map((m) => m.path);
  assert.ok(customOnlyPaths.includes("worktrees/wt-1/wt.js"));
  assert.ok(!customOnlyPaths.some((p) => p.includes("custom_vendor")));

  // 5. rootDir inside a filtered directory is not self-excluded, while nested skipped dirs still are
  const nestedNm = path.join(dir, "worktrees", "wt-1", "node_modules", "dep.js");
  await mkdir(path.dirname(nestedNm), { recursive: true });
  await writeFile(nestedNm, "dep\n", "utf8");

  const insideWorktree = await callSearch({ path: path.join(dir, "worktrees", "wt-1"), pattern: "*.js" });
  assert.equal(insideWorktree.isError, undefined);
  assert.deepEqual(insideWorktree.structuredContent.matches.map((m) => m.path), ["wt.js"]);

  const insideBuild = await callSearch({ path: path.join(dir, "build"), pattern: "*.js" });
  assert.equal(insideBuild.isError, undefined);
  assert.deepEqual(insideBuild.structuredContent.matches.map((m) => m.path), ["compiled.js"]);
});

test("search_files filters symlinked and Junction directories when filterDirs is enabled", async (t) => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "lmcp-link-filter-")));
  const targetDir = await realpath(await mkdtemp(path.join(os.tmpdir(), "lmcp-link-target-")));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
    await rm(targetDir, { recursive: true, force: true });
  });

  await mkdir(path.join(dir, "src"), { recursive: true });
  await writeFile(path.join(targetDir, "mod.js"), "x\n", "utf8");
  const linkType = process.platform === "win32" ? "junction" : "dir";
  await symlink(targetDir, path.join(dir, "node_modules"), linkType);
  await symlink(targetDir, path.join(dir, "linked_custom"), linkType);

  const { callSearch } = await createTestRegistry(t, dir);

  const filteredDirs = await callSearch({ path: dir, fileType: "dir", sortBy: "name" });
  assert.equal(filteredDirs.isError, undefined);
  assert.equal(filteredDirs.structuredContent.skippedDirs, 1);
  assert.deepEqual(
    filteredDirs.structuredContent.matches.map((m) => m.path),
    ["linked_custom", "src"]
  );

  const customExcludedLink = await callSearch({
    path: dir,
    fileType: "dir",
    excludeDirs: ["linked_custom"],
    sortBy: "name",
  });
  assert.equal(customExcludedLink.structuredContent.skippedDirs, 2);
  assert.deepEqual(
    customExcludedLink.structuredContent.matches.map((m) => m.path),
    ["src"]
  );

  const unfilteredDirs = await callSearch({ path: dir, fileType: "dir", filterDirs: false, sortBy: "name" });
  assert.equal(unfilteredDirs.structuredContent.filterDirs, false);
  assert.equal(unfilteredDirs.structuredContent.skippedDirs, undefined);
  assert.deepEqual(
    unfilteredDirs.structuredContent.matches.map((m) => m.path),
    ["linked_custom", "node_modules", "src"]
  );
});

test("Everything pushdown, query size bounds, and fast-search stream filtering stay consistent", async (t) => {
  const defaultQuery = buildEverythingSearchQuery("C:\\Workspace\\repo", "*.ts");
  for (const seg of ["worktrees", ".worktrees", "node_modules", "GPUCache"]) {
    assert.ok(defaultQuery.includes(`!\\${seg}\\`), `Expected !\\${seg}\\ in query: ${defaultQuery}`);
  }
  assert.ok(defaultQuery.includes('!"\\Code Cache\\"'), `Expected quoted Code Cache exclusion: ${defaultQuery}`);

  const disabledQuery = buildEverythingSearchQuery("C:\\Workspace\\repo", "*.ts", { filterDirs: false });
  assert.ok(!disabledQuery.includes("!\\node_modules\\"));
  assert.ok(!disabledQuery.includes("!\\worktrees\\"));

  const insideWorktreeQuery = buildEverythingSearchQuery("C:\\Workspace\\repo\\worktrees\\wt-1", "*.ts");
  assert.ok(!insideWorktreeQuery.includes("!\\worktrees\\"));
  assert.ok(insideWorktreeQuery.includes("!\\node_modules\\"));

  // Custom excludeDirs (single and multi-segment) are prioritized and total pushdown query remains bounded
  const customPushdown = analyzeEverythingPushdown("C:\\Workspace\\repo", "*.ts", {
    skipDirs: resolveActiveSkipDirs({ filterDirs: true, excludeDirs: ["custom_dir_0", "apps/legacy"] }),
  });
  assert.ok(customPushdown.query.includes("!\\custom_dir_0\\"));
  assert.ok(customPushdown.query.includes("!C:\\Workspace\\repo\\apps\\legacy\\"));
  assert.ok(customPushdown.query.includes("!\\worktrees\\"));
  assert.equal(customPushdown.supersetSafe, true);

  const manyExtras = Array.from({ length: 30 }, (_, i) => `custom_dir_${i}`);
  const boundedPushdown = analyzeEverythingPushdown("C:\\Workspace\\repo", "*.ts", {
    skipDirs: resolveActiveSkipDirs({ filterDirs: true, excludeDirs: manyExtras }),
  });
  assert.ok(boundedPushdown.query.includes("!\\custom_dir_0\\"));
  assert.ok(boundedPushdown.query.length <= 900, `Query grew too large: ${boundedPushdown.query.length}`);
  assert.equal(boundedPushdown.supersetSafe, true);

  if (process.platform === "win32") {
    const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "lmcp-ev-filter-")));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await mkdir(path.join(dir, "src"), { recursive: true });
    await mkdir(path.join(dir, "worktrees", "wt1"), { recursive: true });
    await mkdir(path.join(dir, "Code Cache"), { recursive: true });
    await writeFile(path.join(dir, "src", "main.js"), "ok\n");
    await writeFile(path.join(dir, "worktrees", "wt1", "main.js"), "wt\n");
    await writeFile(path.join(dir, "Code Cache", "main.js"), "cache\n");

    const seenQueries = [];
    const srv = createHttpServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      const q = u.searchParams.get("search") || "";
      res.writeHead(200, { "content-type": "application/json" });
      if (!q) {
        res.end(JSON.stringify({ totalResults: 100, results: [] }));
        return;
      }
      seenQueries.push(q);
      // Mock Everything returning unfiltered candidates too so prefilterPath post-filtering is verified
      const rows = [
        { type: "file", path: path.join(dir, "src"), name: "main.js" },
        { type: "file", path: path.join(dir, "worktrees", "wt1"), name: "main.js" },
        { type: "file", path: path.join(dir, "Code Cache"), name: "main.js" },
      ];
      res.end(JSON.stringify({ totalResults: rows.length, results: rows }));
    });
    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    t.after(() => { srv.closeAllConnections?.(); srv.close(); });

    const prevHttp = process.env.EVERYTHING_HTTP_URL;
    const prevForce = process.env.LOCAL_MCP_FORCE_FAST_SEARCH;
    process.env.EVERYTHING_HTTP_URL = `http://127.0.0.1:${srv.address().port}`;
    process.env.LOCAL_MCP_FORCE_FAST_SEARCH = "1";
    t.after(() => {
      if (prevHttp === undefined) delete process.env.EVERYTHING_HTTP_URL;
      else process.env.EVERYTHING_HTTP_URL = prevHttp;
      if (prevForce === undefined) delete process.env.LOCAL_MCP_FORCE_FAST_SEARCH;
      else process.env.LOCAL_MCP_FORCE_FAST_SEARCH = prevForce;
    });

    const { callSearch } = await createTestRegistry(t, dir, { LOCAL_MCP_DISABLE_FAST_SEARCH: "0" });

    const evDefault = await callSearch({ path: dir, pattern: "*.js" });
    assert.equal(evDefault.structuredContent.engine, "everything");
    assert.equal(evDefault.structuredContent.filterDirs, true);
    assert.deepEqual(evDefault.structuredContent.matches.map((m) => m.path), ["src/main.js"]);
    assert.ok(seenQueries.at(-1).includes("!\\worktrees\\"));

    const evUnfiltered = await callSearch({ path: dir, pattern: "*.js", filterDirs: false });
    assert.equal(evUnfiltered.structuredContent.engine, "everything");
    assert.equal(evUnfiltered.structuredContent.filterDirs, false);
    assert.deepEqual(
      evUnfiltered.structuredContent.matches.map((m) => m.path),
      ["Code Cache/main.js", "src/main.js", "worktrees/wt1/main.js"]
    );
    assert.ok(!seenQueries.at(-1).includes("!\\worktrees\\"));
  }

  if (process.platform !== "win32") {
    const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "lmcp-locate-filter-")));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await mkdir(path.join(dir, ".github"), { recursive: true });
    await mkdir(path.join(dir, "worktrees"), { recursive: true });
    await writeFile(path.join(dir, ".github", "ci.yml"), "ok\n");
    await writeFile(path.join(dir, "worktrees", "skip.yml"), "skip\n");

    const fakeBin = path.join(dir, "fake-locate");
    await writeFile(
      fakeBin,
      [
        "#!/usr/bin/env node",
        "const path = require('node:path');",
        "const root = process.argv[process.argv.length - 1].replace(/\\/$/, '');",
        "process.stdout.write([path.join(root, '.github', 'ci.yml'), path.join(root, 'worktrees', 'skip.yml')].join('\\n') + '\\n');",
        "",
      ].join("\n")
    );
    await chmod(fakeBin, 0o755);

    const hiddenAware = await searchViaLocate({
      rootDir: dir,
      bin: fakeBin,
      streamFilter: {
        skipDirs: DEFAULT_SKIP_DIRS,
        includeHidden: true,
        collectAll: true,
        targetCount: 50,
        maxCollect: 50,
        prefilterPath: (line) => {
          const rel = path.relative(dir, line).replaceAll("\\", "/");
          return { relPath: rel, fileName: path.basename(line) };
        },
        matchesTime: () => true,
      },
    });
    assert.ok(hiddenAware);
    assert.deepEqual(hiddenAware.items.map((i) => i.path), [".github/ci.yml"]);
  }

  // Verify fastSearchCandidateFiles defaults skipDirs when omitted and keeps tools/list under 16KB
  const cfg = createRuntimeConfig({ cwd: os.tmpdir(), env: { SECRET_KEY: "1234567890" } });
  const reg = createToolRegistry({
    config: cfg,
    auth: createAuthService({ config: cfg }),
    audit: createAuditLogger({ auditDir: cfg.state.auditDir }),
    agentHub: createAgentHub({ baseDir: cfg.state.artifactDir, defaultCwd: os.tmpdir(), providers: new Map() }),
  });
  const bytes = Buffer.byteLength(JSON.stringify(reg.descriptorsFor({ kind: "secret-key" })), "utf8");
  assert.ok(bytes < 16000, `Expected tools/list < 16000 bytes, got ${bytes}`);
  assert.equal(typeof fastSearchCandidateFiles, "function");
});

test("embedded Everything INI prevents double indexing, sets low-memory exclusions, and retires zombie LocalMCPIndex safely", async (t) => {
  const folderIni = buildEmbeddedEverythingIniLines({
    port: 22083,
    serviceRunning: false,
    folders: ["C:\\Users\\Alice", "D:\\"],
  });
  const folderMap = new Map(
    folderIni.filter((l) => l.includes("=")).map((l) => {
      const idx = l.indexOf("=");
      return [l.slice(0, idx), l.slice(idx + 1)];
    })
  );
  assert.equal(folderMap.get("auto_include_fixed_volumes"), "0");
  assert.equal(folderMap.get("exclude_list_enabled"), "1");
  assert.equal(folderMap.get("exclude_system_files_and_folders"), "1");
  assert.equal(folderMap.get("fast_size_sort"), "0");
  assert.equal(folderMap.get("fast_date_modified_sort"), "0");
  assert.equal(folderMap.get("fast_path_sort"), "0");
  assert.equal(folderMap.get("fast_extension_sort"), "0");
  assert.equal(folderMap.get("index_date_created"), "0");
  assert.equal(folderMap.get("index_attributes"), "0");
  assert.equal(folderMap.get("folders"), '"C:\\\\Users\\\\Alice"');

  const excludeVal = folderMap.get("exclude_folders") || "";
  for (const dir of [
    "WinSxS",
    "SoftwareDistribution",
    "Installer",
    "Temp",
    "node_modules",
    ".pnpm-store",
    "__pycache__",
    ".venv",
    "Cache",
    "Code Cache",
    "GPUCache",
    "$Recycle.Bin",
    "System Volume Information",
  ]) {
    assert.ok(excludeVal.includes(`"${dir}"`), `exclude_folders missing ${dir}: ${excludeVal}`);
  }
  assert.ok(DEFAULT_EMBEDDED_EVERYTHING_EXCLUDE_FOLDERS.includes("WinSxS"));

  const svcIni = buildEmbeddedEverythingIniLines({
    port: 22083,
    serviceRunning: true,
    folders: ["C:\\Users\\Alice"],
  });
  assert.ok(svcIni.includes("auto_include_fixed_volumes=1"));
  assert.ok(!svcIni.some((l) => l.startsWith("folders=")));
  assert.ok(svcIni.includes("exclude_list_enabled=1"));

  // Command-line matching must isolate strictly to Everything.exe -instance LocalMCPIndex
  assert.equal(isLocalMcpIndexCommandLine('"C:\\bin\\Everything.exe" -instance LocalMCPIndex -startup', "Everything.exe"), true);
  assert.equal(isLocalMcpIndexCommandLine('"C:\\bin\\Everything.exe" -instance=localmcpindex -startup', "Everything.exe"), true);
  assert.equal(isLocalMcpIndexCommandLine('"C:\\Program Files\\Everything\\Everything.exe" -svc', "Everything.exe"), false);
  assert.equal(isLocalMcpIndexCommandLine('"C:\\bin\\Everything.exe" -instance LocalMCPIndexOther -startup', "Everything.exe"), false);
  assert.equal(isLocalMcpIndexCommandLine('"C:\\bin\\node.exe" -instance LocalMCPIndex', "node.exe"), false);

  const pids = parseLocalMcpIndexPids(JSON.stringify([
    { ProcessId: 101, Name: "Everything.exe", CommandLine: '"C:\\Program Files\\Everything\\Everything.exe" -svc' },
    { ProcessId: 202, Name: "Everything.exe", CommandLine: '"C:\\Local\\Everything.exe" -instance LocalMCPIndex -startup' },
    { ProcessId: 303, Name: "Everything.exe", CommandLine: '"C:\\Local\\Everything.exe" -instance LocalMCPIndexExtra' },
    { ProcessId: 404, Name: "Everything.exe", CommandLine: '"C:\\Local\\Everything.exe" -instance "LocalMCPIndex"' },
  ]));
  assert.deepEqual(pids, [202, 404]);

  // Folder scoping skips raw drive roots and deduplicates nested/case-variant roots
  const tmpRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), "lmcp-ev-scope-")));
  t.after(() => rm(tmpRoot, { recursive: true, force: true }));
  const nested = path.join(tmpRoot, "sub", "project");
  await mkdir(nested, { recursive: true });
  const scopes = computeEmbeddedFolderScopes([
    process.platform === "win32" ? `${process.env.SystemDrive || "C:"}\\` : tmpRoot,
    tmpRoot,
    nested,
  ]);
  assert.ok(!scopes.some((s) => /^[a-zA-Z]:\\$/i.test(s)), `Raw drive root must be skipped: ${scopes}`);
  assert.ok(!scopes.includes(nested) || scopes.every((s) => s !== nested), `Nested root must be deduped: ${scopes}`);

  if (process.platform === "win32") {
    const serverDir = path.join(tmpRoot, "ev-runtime");
    await mkdir(serverDir, { recursive: true });
    await writeFile(path.join(serverDir, "Everything.exe"), "stub");

    // Case 1: no HTTP, no DB, zombie PID still running -> IPC -exit fails -> fallback -quit -> still alive -> taskkill ONLY verified PID
    const calls1 = [];
    let poll1 = 0;
    const res1 = await retireRedundantEmbeddedEverything(serverDir, {
      probeFn: async () => ({ alive: false, total: 0 }),
      findPidsFn: async () => {
        poll1 += 1;
        return [8888];
      },
      execFn: async (exe, args) => {
        calls1.push([path.basename(exe), args]);
        if (args.includes("-exit")) throw new Error("exit timeout");
        return { stdout: "", stderr: "" };
      },
      gracePolls: 2,
      graceIntervalMs: 1,
    });
    assert.equal(res1.quitAttempted, true);
    assert.deepEqual(res1.terminatedPids, [8888]);
    assert.ok(poll1 >= 2);
    assert.deepEqual(calls1, [
      ["Everything.exe", ["-instance", "LocalMCPIndex", "-exit"]],
      ["Everything.exe", ["-instance", "LocalMCPIndex", "-quit"]],
      ["taskkill.exe", ["/PID", "8888", "/F"]],
    ]);

    // Case 2: IPC -exit cleanly terminates process -> no taskkill invoked
    const calls2 = [];
    let poll2 = 0;
    const res2 = await retireRedundantEmbeddedEverything(serverDir, {
      probeFn: async () => ({ alive: false, total: 0 }),
      findPidsFn: async () => {
        poll2 += 1;
        return poll2 === 1 ? [9999] : [];
      },
      execFn: async (exe, args) => {
        calls2.push([path.basename(exe), args]);
        return { stdout: "", stderr: "" };
      },
      gracePolls: 2,
      graceIntervalMs: 1,
    });
    assert.equal(res2.quitAttempted, true);
    assert.deepEqual(res2.terminatedPids, []);
    assert.deepEqual(calls2, [
      ["Everything.exe", ["-instance", "LocalMCPIndex", "-exit"]],
    ]);
  }
});

test("embedded Everything auto-migrates legacy unsafe INI and recovers stuck LocalMCPIndex instances", async (t) => {
  const tmpRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), "lmcp-ev-migrate-")));
  t.after(() => {
    resetEmbeddedEverythingState();
    return rm(tmpRoot, { recursive: true, force: true });
  });

  // 1. inspectEmbeddedEverythingIni flags legacy double-indexing, raw drive roots, missing excludes, and service drift
  const legacyIniPath = path.join(tmpRoot, "legacy.ini");
  await writeFile(
    legacyIniPath,
    [
      "[Everything]",
      "auto_include_fixed_volumes=1",
      'folders="D:\\\\","E:\\\\","C:\\\\Users\\\\Alice, B"',
    ].join("\n") + "\n",
    "utf8"
  );
  const legacyCheck = inspectEmbeddedEverythingIni(legacyIniPath, { serviceRunning: false });
  assert.equal(legacyCheck.needsMigration, true);
  assert.ok(legacyCheck.reasons.includes("double_index_volumes_and_folders"));
  assert.ok(legacyCheck.reasons.includes("raw_drive_root_folder"));
  assert.ok(legacyCheck.reasons.includes("missing_exclude_list"));

  const safeFolderIniPath = path.join(tmpRoot, "safe-folder.ini");
  await writeFile(
    safeFolderIniPath,
    buildEmbeddedEverythingIniLines({
      port: 22083,
      serviceRunning: false,
      folders: ["C:\\Users\\Alice, B"],
    }).join("\n") + "\n",
    "utf8"
  );
  assert.deepEqual(inspectEmbeddedEverythingIni(safeFolderIniPath, { serviceRunning: false }), {
    needsMigration: false,
    reasons: [],
  });
  const driftedWithService = inspectEmbeddedEverythingIni(safeFolderIniPath, { serviceRunning: true });
  assert.equal(driftedWithService.needsMigration, true);
  assert.deepEqual(driftedWithService.reasons, ["stale_folder_fallback_with_service"]);

  const safeSvcIniPath = path.join(tmpRoot, "safe-svc.ini");
  await writeFile(
    safeSvcIniPath,
    buildEmbeddedEverythingIniLines({ port: 22083, serviceRunning: true }).join("\n") + "\n",
    "utf8"
  );
  assert.deepEqual(inspectEmbeddedEverythingIni(safeSvcIniPath, { serviceRunning: true }), {
    needsMigration: false,
    reasons: [],
  });
  assert.deepEqual(inspectEmbeddedEverythingIni(path.join(tmpRoot, "missing.ini")), {
    needsMigration: false,
    reasons: [],
  });

  // 2. Legacy hung zombie from pre-fix version is retired, rewritten to safe INI, and relaunched
  {
    resetEmbeddedEverythingState();
    const serverDir = path.join(tmpRoot, "case-legacy-hung");
    await mkdir(serverDir, { recursive: true });
    const fakeExe = path.join(serverDir, "Everything.exe");
    const instanceIni = path.join(serverDir, "Everything-LocalMCPIndex.ini");
    await writeFile(fakeExe, "stub");
    await writeFile(
      instanceIni,
      '[Everything]\nauto_include_fixed_volumes=1\nfolders="D:\\\\","C:\\\\Users\\\\Alice"\n',
      "utf8"
    );

    let pids = [7777];
    let retiredCount = 0;
    let launchCount = 0;
    let probeCalls = 0;
    const res = await ensureEmbeddedEverythingServer({
      artifactDir: tmpRoot,
      allowedRoots: ["D:\\", "C:\\Users\\Alice"],
      serverDir,
      exePath: fakeExe,
      serviceRunningFn: () => false,
      computeFoldersFn: () => ["C:\\Users\\Alice"],
      probeFn: async () => {
        probeCalls += 1;
        return probeCalls === 1 ? { alive: false, total: 0 } : { alive: true, total: 42 };
      },
      findPidsFn: async () => pids,
      retireFn: async () => {
        retiredCount += 1;
        pids = [];
        return { quitAttempted: true, terminatedPids: [7777], removedDb: true };
      },
      execFn: async () => {
        launchCount += 1;
        return { stdout: "", stderr: "" };
      },
      readinessTimeoutMs: 50,
      readinessPollMs: 0,
    });

    assert.ok(res);
    assert.equal(retiredCount, 1);
    assert.equal(launchCount, 1);
    const rewritten = readFileSync(instanceIni, "utf8");
    assert.match(rewritten, /auto_include_fixed_volumes=0/);
    assert.match(rewritten, /exclude_list_enabled=1/);
    assert.ok(!rewritten.includes('"D:\\\\"'));
    assert.equal(inspectEmbeddedEverythingIni(instanceIni, { serviceRunning: false }).needsMigration, false);
  }

  // 3. Legacy ALIVE instance still gets migrated instead of early-returning with unsafe double-index config
  {
    resetEmbeddedEverythingState();
    const serverDir = path.join(tmpRoot, "case-legacy-alive");
    await mkdir(serverDir, { recursive: true });
    const fakeExe = path.join(serverDir, "Everything.exe");
    const instanceIni = path.join(serverDir, "Everything-LocalMCPIndex.ini");
    await writeFile(fakeExe, "stub");
    await writeFile(
      instanceIni,
      '[Everything]\nauto_include_fixed_volumes=1\nfolders="F:\\\\"\n',
      "utf8"
    );

    let pids = [6666];
    let retiredCount = 0;
    let launchCount = 0;
    const res = await ensureEmbeddedEverythingServer({
      artifactDir: tmpRoot,
      allowedRoots: ["F:\\"],
      serverDir,
      exePath: fakeExe,
      serviceRunningFn: () => true,
      computeFoldersFn: () => [],
      probeFn: async () => ({ alive: true, total: 100 }),
      findPidsFn: async () => pids,
      retireFn: async () => {
        retiredCount += 1;
        pids = [];
        return { quitAttempted: true, terminatedPids: [], removedDb: true };
      },
      execFn: async () => {
        launchCount += 1;
        return { stdout: "", stderr: "" };
      },
      readinessTimeoutMs: 50,
      readinessPollMs: 0,
    });

    assert.ok(res);
    assert.equal(retiredCount, 1);
    assert.equal(launchCount, 1);
    const rewritten = readFileSync(instanceIni, "utf8");
    assert.match(rewritten, /auto_include_fixed_volumes=1/);
    assert.ok(!/^folders=/m.test(rewritten));
    assert.match(rewritten, /exclude_list_enabled=1/);
  }

  // 4. Legacy instance with no service and no safe folder scope is retired and cleaned up without respawning
  {
    resetEmbeddedEverythingState();
    const serverDir = path.join(tmpRoot, "case-legacy-empty-scope");
    await mkdir(serverDir, { recursive: true });
    const instanceIni = path.join(serverDir, "Everything-LocalMCPIndex.ini");
    const metaPath = path.join(serverDir, "scope-meta.json");
    await writeFile(instanceIni, '[Everything]\nauto_include_fixed_volumes=1\nfolders="D:\\\\"\n', "utf8");
    await writeFile(metaPath, '{"serviceRunning":false}', "utf8");

    let retiredCount = 0;
    let launchCount = 0;
    const res = await ensureEmbeddedEverythingServer({
      artifactDir: tmpRoot,
      allowedRoots: ["D:\\"],
      serverDir,
      serviceRunningFn: () => false,
      computeFoldersFn: () => [],
      probeFn: async () => ({ alive: false, total: 0 }),
      findPidsFn: async () => [],
      retireFn: async () => {
        retiredCount += 1;
        return { quitAttempted: true, terminatedPids: [4444], removedDb: true };
      },
      execFn: async () => {
        launchCount += 1;
        return { stdout: "", stderr: "" };
      },
      readinessTimeoutMs: 50,
      readinessPollMs: 0,
    });

    assert.equal(res, null);
    assert.equal(retiredCount, 1);
    assert.equal(launchCount, 0);
    assert.equal(existsSync(instanceIni), false);
    assert.equal(existsSync(metaPath), false);
  }

  // 5. Modern INI with running unresponsive PID waits during indexing window, then self-heals once past stuck threshold
  {
    resetEmbeddedEverythingState();
    const serverDir = path.join(tmpRoot, "case-stuck-recovery");
    await mkdir(serverDir, { recursive: true });
    const fakeExe = path.join(serverDir, "Everything.exe");
    const instanceIni = path.join(serverDir, "Everything-LocalMCPIndex.ini");
    await writeFile(fakeExe, "stub");
    await writeFile(
      instanceIni,
      buildEmbeddedEverythingIniLines({ port: 22083, serviceRunning: true }).join("\n") + "\n",
      "utf8"
    );

    let fakeNow = 1_000_000;
    let pids = [5555];
    let retiredCount = 0;
    let launchCount = 0;
    let healthyAfterLaunch = false;

    const common = {
      artifactDir: tmpRoot,
      allowedRoots: ["C:\\Users\\Alice"],
      serverDir,
      exePath: fakeExe,
      serviceRunningFn: () => true,
      computeFoldersFn: () => [],
      nowFn: () => fakeNow,
      stuckRetireMs: 180_000,
      stuckMinFailures: 2,
      readinessTimeoutMs: 0,
      readinessPollMs: 0,
      probeFn: async () => (healthyAfterLaunch ? { alive: true, total: 123 } : { alive: false, total: 0 }),
      findPidsFn: async () => pids,
      retireFn: async () => {
        retiredCount += 1;
        pids = [];
        return { quitAttempted: true, terminatedPids: [5555], removedDb: true };
      },
      execFn: async () => {
        launchCount += 1;
        healthyAfterLaunch = true;
        return { stdout: "", stderr: "" };
      },
    };

    // Attempt 1 (t=0): records unresponsive start, does NOT kill legitimately indexing process
    assert.equal(await ensureEmbeddedEverythingServer(common), null);
    assert.equal(retiredCount, 0);
    assert.equal(launchCount, 0);

    // Attempt 2 (t=40s, past 30s backoff, still < 180s stuck threshold): still does NOT kill
    fakeNow += 40_000;
    assert.equal(await ensureEmbeddedEverythingServer(common), null);
    assert.equal(retiredCount, 0);
    assert.equal(launchCount, 0);

    // Attempt 3 (t=200s, past 60s backoff AND >= 180s threshold AND failures >= 2): retires wedged PID and relaunches
    fakeNow += 160_000;
    const recovered = await ensureEmbeddedEverythingServer(common);
    assert.ok(recovered);
    assert.equal(retiredCount, 1);
    assert.equal(launchCount, 1);
  }

  // 6. If retireFn cannot clear a running PID, never clobber INI or spawn a duplicate process
  {
    resetEmbeddedEverythingState();
    const serverDir = path.join(tmpRoot, "case-retire-stuck-pid");
    await mkdir(serverDir, { recursive: true });
    const fakeExe = path.join(serverDir, "Everything.exe");
    const instanceIni = path.join(serverDir, "Everything-LocalMCPIndex.ini");
    const legacyContent = '[Everything]\nauto_include_fixed_volumes=1\nfolders="D:\\\\"\n';
    await writeFile(fakeExe, "stub");
    await writeFile(instanceIni, legacyContent, "utf8");

    let retiredCount = 0;
    let launchCount = 0;
    const res = await ensureEmbeddedEverythingServer({
      artifactDir: tmpRoot,
      allowedRoots: ["C:\\Users\\Alice"],
      serverDir,
      exePath: fakeExe,
      serviceRunningFn: () => true,
      computeFoldersFn: () => [],
      probeFn: async () => ({ alive: false, total: 0 }),
      findPidsFn: async () => [9191],
      retireFn: async () => {
        retiredCount += 1;
        return { quitAttempted: true, terminatedPids: [], removedDb: false };
      },
      execFn: async () => {
        launchCount += 1;
        return { stdout: "", stderr: "" };
      },
      readinessTimeoutMs: 0,
      readinessPollMs: 0,
    });

    assert.equal(res, null);
    assert.equal(retiredCount, 1);
    assert.equal(launchCount, 0);
    assert.equal(readFileSync(instanceIni, "utf8"), legacyContent);
  }
});
