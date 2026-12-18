#!/usr/bin/env node
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const BROWSER_TEST_RE = /\b(?:playwright|chromium|findBrowserExecutable|launchBrowser)\b/i;

export function isBrowserTestFile(filePath, cwd = process.cwd()) {
  try {
    const abs = path.isAbsolute(filePath) ? filePath : path.resolve(cwd, filePath);
    const content = readFileSync(abs, "utf8");
    return BROWSER_TEST_RE.test(content);
  } catch {
    return false;
  }
}

export function partitionTestFiles(files, cwd = process.cwd()) {
  const fastFiles = [];
  const browserFiles = [];
  for (const file of files) {
    if (isBrowserTestFile(file, cwd)) {
      browserFiles.push(file);
    } else {
      fastFiles.push(file);
    }
  }
  return { fastFiles, browserFiles };
}

function resolvePositiveInt(raw, fallback) {
  const n = Number.parseInt(String(raw || "").trim(), 10);
  return Number.isFinite(n) && n >= 1 ? n : fallback;
}

function runNodeTestPool(label, files, concurrency) {
  if (files.length === 0) return 0;
  const startedAt = Date.now();
  console.log(`\n[test-runner] ${label}: ${files.length} files (concurrency=${concurrency})`);
  const res = spawnSync(
    process.execPath,
    ["--test", `--test-concurrency=${concurrency}`, ...files],
    {
      cwd: process.cwd(),
      stdio: "inherit",
      env: process.env,
    }
  );
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`[test-runner] ${label} finished in ${elapsedSec}s (exit=${res.status ?? 1})`);
  return res.status ?? 1;
}

function main() {
  const rawArgs = process.argv.slice(2);
  let pool = String(process.env.LOCALMCP_TEST_POOL || "all").trim().toLowerCase();
  const files = [];
  for (const arg of rawArgs) {
    if (arg.startsWith("--pool=")) {
      pool = arg.slice("--pool=".length).trim().toLowerCase();
      continue;
    }
    files.push(arg);
  }

  if (files.length === 0) {
    console.error("[test-runner] No test files specified.");
    process.exit(1);
  }

  const cpuCount = Math.max(1, os.cpus()?.length || 4);
  const isCi = Boolean(process.env.CI);
  const defaultFast = isCi
    ? Math.max(2, Math.min(4, cpuCount))
    : Math.max(2, Math.min(8, Math.floor(cpuCount / 2)));
  const defaultBrowser = isCi
    ? 2
    : Math.max(2, Math.min(3, Math.floor(cpuCount / 6)));

  const fastConcurrency = resolvePositiveInt(process.env.LOCALMCP_TEST_FAST_CONCURRENCY, defaultFast);
  const browserConcurrency = resolvePositiveInt(process.env.LOCALMCP_TEST_BROWSER_CONCURRENCY, defaultBrowser);

  const { fastFiles, browserFiles } = partitionTestFiles(files);
  const overallStart = Date.now();

  if (pool === "fast") {
    const code = runNodeTestPool("fast-node-pool", fastFiles, fastConcurrency);
    if (code !== 0) process.exit(code);
    const totalSec = ((Date.now() - overallStart) / 1000).toFixed(1);
    console.log(`[test-runner] fast pool passed in ${totalSec}s (skipped ${browserFiles.length} browser E2E files)`);
    process.exit(0);
  }

  if (pool === "browser") {
    const code = runNodeTestPool("browser-e2e-pool", browserFiles, browserConcurrency);
    process.exit(code);
  }

  const fastCode = runNodeTestPool("fast-node-pool", fastFiles, fastConcurrency);
  if (fastCode !== 0) process.exit(fastCode);

  const browserCode = runNodeTestPool("browser-e2e-pool", browserFiles, browserConcurrency);
  const totalSec = ((Date.now() - overallStart) / 1000).toFixed(1);
  console.log(`[test-runner] full suite finished in ${totalSec}s (exit=${browserCode})`);
  process.exit(browserCode);
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
if (isEntrypoint) {
  main();
}
