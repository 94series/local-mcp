#!/usr/bin/env node
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const BROWSER_TEST_RE =
  /\b(?:playwright|sync_playwright|async_playwright|chromium\.launch|findBrowserExecutable|launchBrowser|spawnElectron|electronExe|verifyPackagedHotRelaunchBootLifecycle)\b/i;

// Empirical duration weights (seconds) for true LPT (Longest Processing Time first) scheduling
// so slow stragglers start at t=0 and never drag the tail of either test pool.
const LPT_WEIGHT_SEC = new Map([
  // Browser & real Electron E2E pool
  ["scripts/tests/ui-desktop-governance-shift.test.js", 45],
  ["scripts/tests/ui-desktop-governance-shelf.test.js", 35],
  ["scripts/tests/ui-desktop-governance-pin.test.js", 30],
  ["scripts/tests/group-mesh-phase1.test.js", 43],
  ["scripts/tests/mobile-weak-network-resilience.test.js", 43],
  ["scripts/ui-layout-gate.test.js", 42],
  ["scripts/ui-layout-gate-shift.test.js", 30],
  ["scripts/ui-layout-gate-steer.test.js", 15],
  ["scripts/ui-workbench-files-snap.test.js", 30],
  ["scripts/ui-workbench-perf-sse-stop-model.test.js", 25],
  ["scripts/tests/multidevice-ui.test.js", 41],
  ["scripts/tests/mobile-ux-bugs-regression.test.js", 40],
  ["scripts/tests/i18n-coverage.test.js", 38],
  ["scripts/tests/ws-multiplex-calm-net.test.js", 38],
  ["scripts/tests/pane-scroll-gesture-anchor.test.js", 27],
  ["scripts/tests/mobile-back-and-swipe-nav.test.js", 24],
  ["scripts/tests/desktop-boot-circuit.test.js", 22],
  ["scripts/tests/mobile-hub-peer-forwarding.test.js", 21],
  ["scripts/tests/mobile-selection-drop-draft.test.js", 19],
  ["scripts/tests/device-type-icons.test.js", 18],
  ["scripts/tests/browser-webrtc-p2p.test.js", 18],
  ["scripts/tests/desktop-local-protocol.test.js", 18],
  ["scripts/tests/engine-launch-and-idle-stop.test.js", 17],
  ["scripts/tests/ui-attachments-subagents.test.js", 15],
  ["scripts/tests/mobile-optimistic-weak-net.test.js", 13],
  ["scripts/tests/p2p-file-share.test.js", 13],
  ["scripts/tests/mobile-unslop-nav-skills.test.js", 12],
  ["scripts/tests/deeplink-samesite-auth.test.js", 9],
  ["scripts/tests/android-shell-contract.test.js", 8],
  ["scripts/tests/android-video-preview-download.test.js", 6],
  ["scripts/tests/ui-windowed-file-preview.test.js", 8],
  ["scripts/tests/boot-recovery-guard.test.js", 8],
  // Fast Node pool
  ["scripts/tests/hermes-session-filter.test.js", 55],
  ["scripts/tests/ui-desktop-governance.test.js", 45],
  ["scripts/tests/external-bot-cross-db-race.test.js", 25],
  ["scripts/tests/tunnel-lease.test.js", 30],
  ["scripts/tests/tunnel-lease-part2.test.js", 35],
  ["scripts/tests/tunnel-lease-part3.test.js", 35],
  ["scripts/tests/tunnel-lease-part4.test.js", 35],
  ["scripts/tests/tunnel-lease-part5.test.js", 25],
  ["scripts/tests/hot-updater.test.js", 30],
  ["scripts/tests/hot-updater-part2.test.js", 35],
  ["scripts/tests/hot-updater-part3.test.js", 30],
  ["scripts/backend.test.js", 20],
  ["scripts/backend-part2.test.js", 25],
  ["scripts/backend-part3.test.js", 25],
  ["scripts/tests/agents-orchestration.test.js", 25],
  ["scripts/tests/agents-orchestration-part2.test.js", 25],
  ["scripts/tests/agents-orchestration-part3.test.js", 25],
  ["scripts/tests/shell-lifecycle.test.js", 43],
  ["scripts/tests/pre-push-gate.test.js", 42],
  ["scripts/tests/auth-oauth-security.test.js", 42],
  ["scripts/tests/cli-stdio.test.js", 40],
  ["scripts/tests/bg-window-capture.test.js", 26],
  ["scripts/cli.test.js", 24],
  ["scripts/tests/mcp-multidevice-gateway.test.js", 22],
  ["scripts/acp.test.js", 21],
  ["scripts/install-ps1.test.js", 20],
  ["scripts/tests/session-steer-interrupt.test.js", 20],
  ["scripts/media-preview.test.js", 14],
  ["scripts/tests/providers-modules.test.js", 13],
  ["scripts/ui-attachments.test.js", 13],
  ["scripts/tests/disk-write-guard.test.js", 12],
  ["scripts/tests/update-download-accel.test.js", 12],
  // CPU-sensitive micro-benchmark runs when pool load winds down
  ["scripts/sessions-perf.test.js", 0],
]);

// Isolated full-server tests that spawn nested PowerShell/CLR bridges run cleanly
// at concurrency=1 right after parallel fast workers wind down to avoid t=0 CPU starvation on 4-vCPU CI runners.
const SERIAL_TAIL_FAST_TESTS = new Set([
  "scripts/tests/external-bot-server.test.js",
]);

function normalizeRelTestPath(filePath) {
  return String(filePath || "").replace(/\\/g, "/").replace(/^\.\//, "");
}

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

export function sortFilesByLpt(files) {
  return [...files]
    .map((file, idx) => ({
      file,
      idx,
      weight: LPT_WEIGHT_SEC.get(normalizeRelTestPath(file)) ?? 1,
    }))
    .sort((a, b) => (b.weight - a.weight) || (a.idx - b.idx))
    .map((item) => item.file);
}

function resolvePositiveInt(raw, fallback) {
  const n = Number.parseInt(String(raw || "").trim(), 10);
  return Number.isFinite(n) && n >= 1 ? n : fallback;
}

function buildCleanTestEnv(baseEnv = process.env) {
  const clean = { ...baseEnv };
  for (const key of Object.keys(clean)) {
    if (key.startsWith("__MCP_UPD_") || key === "LOCAL_MCP_HOT_OVERRIDE_ACTIVE") {
      delete clean[key];
    }
  }
  return clean;
}

function killTestProcessTree(child) {
  const pid = child?.pid;
  if (!pid) return;
  if (process.platform === "win32") {
    try {
      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.unref?.();
    } catch {}
  }
  try {
    child.kill("SIGKILL");
  } catch {}
}

function runSingleTestFile(file, poolLabel) {
  const fileTimeoutMs = resolvePositiveInt(process.env.LOCALMCP_TEST_FILE_TIMEOUT_MS, 300_000);
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const child = spawn(process.execPath, ["--test", file], {
      cwd: process.cwd(),
      env: buildCleanTestEnv(process.env),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const outChunks = [];
    const errChunks = [];
    let settled = false;
    let timedOut = false;
    const finish = (code, extraErr = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stderrBase = Buffer.concat(errChunks).toString("utf8");
      resolve({
        file,
        pool: poolLabel,
        code,
        timedOut,
        durationMs: Date.now() - startedAt,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: extraErr ? `${stderrBase}${stderrBase && !stderrBase.endsWith("\n") ? "\n" : ""}${extraErr}` : stderrBase,
      });
    };
    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      killTestProcessTree(child);
      const timeoutSec = Math.round(fileTimeoutMs / 1000);
      const grace = setTimeout(() => {
        finish(124, `[test-runner] TIMEOUT: ${file} exceeded ${timeoutSec}s and was terminated.`);
      }, 3000);
      grace.unref?.();
    }, fileTimeoutMs);
    timer.unref?.();
    child.stdout.on("data", (d) => outChunks.push(d));
    child.stderr.on("data", (d) => errChunks.push(d));
    child.on("error", (err) => {
      finish(1, err.message);
    });
    child.on("close", (code) => {
      const timeoutNote = timedOut
        ? `[test-runner] TIMEOUT: ${file} exceeded ${Math.round(fileTimeoutMs / 1000)}s and was terminated.`
        : "";
      finish(timedOut ? 124 : (code ?? 1), timeoutNote);
    });
  });
}

function parseSummaryCounts(stdout) {
  const get = (key) => {
    const m = stdout.match(new RegExp(`(?:^|\\n)[^\\n]*\\b${key}\\s+(\\d+)`));
    return m ? Number(m[1]) : 0;
  };
  return {
    pass: get("pass"),
    fail: get("fail"),
    skipped: get("skipped"),
  };
}

async function runLptPool(label, files, concurrency) {
  if (files.length === 0) {
    return { code: 0, elapsedSec: 0, results: [] };
  }
  const startedAt = Date.now();
  console.log(`\n[test-runner] ${label}: ${files.length} files (concurrency=${concurrency}, schedule=LPT)`);
  const queue = [...files];
  const results = [];
  let failed = 0;

  async function worker() {
    while (queue.length > 0) {
      const file = queue.shift();
      const res = await runSingleTestFile(file, label);
      results.push(res);
      const sec = (res.durationMs / 1000).toFixed(1);
      const counts = parseSummaryCounts(res.stdout);
      if (res.code === 0) {
        console.log(`  [PASS] ${sec.padStart(5)}s  ${file} (pass=${counts.pass}, skip=${counts.skipped})`);
      } else {
        failed += 1;
        console.error(`  [FAIL] ${sec.padStart(5)}s  ${file} (exit=${res.code})`);
        if (res.stdout.trim()) console.error(res.stdout.trim());
        if (res.stderr.trim()) console.error(res.stderr.trim());
      }
    }
  }

  const workerCount = Math.min(concurrency, files.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const elapsedSec = Number(((Date.now() - startedAt) / 1000).toFixed(1));
  const exitCode = failed > 0 ? 1 : 0;
  console.log(`[test-runner] ${label} finished in ${elapsedSec.toFixed(1)}s (exit=${exitCode}, files=${files.length}, failed=${failed})`);
  return { code: exitCode, elapsedSec, results };
}

function printSlowestSummary(results) {
  if (!results.length) return;
  const top = [...results].sort((a, b) => b.durationMs - a.durationMs).slice(0, 10);
  console.log("\n[test-runner] Top 10 slowest test files:");
  for (const r of top) {
    console.log(`  ${(r.durationMs / 1000).toFixed(1).padStart(5)}s  [${r.pool}] ${r.file}`);
  }
}

async function main() {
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
    : Math.max(2, Math.min(10, Math.floor(cpuCount / 2)));
  const defaultBrowser = isCi ? 2 : 3;

  const fastConcurrency = resolvePositiveInt(process.env.LOCALMCP_TEST_FAST_CONCURRENCY, defaultFast);
  const browserConcurrency = resolvePositiveInt(process.env.LOCALMCP_TEST_BROWSER_CONCURRENCY, defaultBrowser);

  const { fastFiles: rawFastFiles, browserFiles: rawBrowserFiles } = partitionTestFiles(files);
  const fastFiles = sortFilesByLpt(rawFastFiles);
  const browserFiles = sortFilesByLpt(rawBrowserFiles);
  const overallStart = Date.now();

  const runFastStage = async () => {
    const parallelFast = fastFiles.filter((f) => !SERIAL_TAIL_FAST_TESTS.has(normalizeRelTestPath(f)));
    const serialTailFast = fastFiles.filter((f) => SERIAL_TAIL_FAST_TESTS.has(normalizeRelTestPath(f)));
    const parRes = await runLptPool("fast-node-pool", parallelFast, fastConcurrency);
    if (parRes.code !== 0 || serialTailFast.length === 0) return parRes;
    const tailRes = await runLptPool("fast-serial-tail", serialTailFast, 1);
    return {
      code: tailRes.code,
      results: [...parRes.results, ...tailRes.results],
    };
  };

  if (pool === "fast") {
    const res = await runFastStage();
    printSlowestSummary(res.results);
    const totalSec = ((Date.now() - overallStart) / 1000).toFixed(1);
    console.log(`[test-runner] fast pool finished in ${totalSec}s (skipped ${browserFiles.length} browser/Electron E2E files)`);
    process.exit(res.code);
  }

  if (pool === "browser") {
    const res = await runLptPool("browser-e2e-pool", browserFiles, browserConcurrency);
    printSlowestSummary(res.results);
    process.exit(res.code);
  }

  const fastRes = await runFastStage();
  if (fastRes.code !== 0) {
    printSlowestSummary(fastRes.results);
    process.exit(fastRes.code);
  }

  const browserRes = await runLptPool("browser-e2e-pool", browserFiles, browserConcurrency);
  printSlowestSummary([...fastRes.results, ...browserRes.results]);
  const totalSec = ((Date.now() - overallStart) / 1000).toFixed(1);
  console.log(`[test-runner] full suite finished in ${totalSec}s (exit=${browserRes.code})`);
  process.exit(browserRes.code);
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
if (isEntrypoint) {
  main();
}
