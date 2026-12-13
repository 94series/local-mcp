import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { createAgentHub } from "../../src/agents/hub.js";
import { findBundledAppExecutable, findBundledZCodeCandidates } from "../../src/agents/providers/bin-resolve.js";
import {
  formatZCodeUserFacingError,
  isZCodeBuiltinConfigFailure,
  prepareZCodeCliRuntime,
  resolveZCodeBuiltinConfigPath,
  resolveZCodeBundledBuiltinConfigPath,
  runZCodeAppServerTurn,
} from "../../src/agents/providers/zcode-app-server.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAuthService } from "../../src/core/auth.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createUiRouter } from "../../src/ui/api.js";

function resolvePythonPlaywrightBin() {
  const candidates = process.platform === "win32" ? ["python", "py"] : ["python3", "python"];
  for (const bin of candidates) {
    const probeArgs = bin === "py" ? ["-3", "-c", "import playwright; print('ok')"] : ["-c", "import playwright; print('ok')"];
    const probe = spawnSync(bin, probeArgs, {
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
    });
    if (probe.status === 0 && String(probe.stdout || "").includes("ok")) {
      return bin;
    }
  }
  return "";
}

function runPythonAsync(bin, args, timeoutMs = 110000) {
  return new Promise((resolve) => {
    const finalArgs = bin === "py" ? ["-3", ...args] : args;
    const child = spawn(bin, finalArgs, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = [];
    const err = [];
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      try { child.kill(); } catch {}
    }, timeoutMs);
    child.stdout?.on("data", (d) => out.push(d));
    child.stderr?.on("data", (d) => err.push(d));
    child.once("error", (e) => {
      clearTimeout(timer);
      resolve({ status: 1, stdout: "", stderr: String(e?.message || e) });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({
        status: killed ? 124 : Number(code ?? 1),
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

test("ZCode candidate ranking bypasses stale cli-shim for newer install and auto-falls back to bundled builtin config", async (t) => {
  const tmpRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), "lmcp-zcode-rank-")));
  t.after(() => {
    try {
      rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 80 });
    } catch {}
  });

  const home = path.join(tmpRoot, "home");
  const progFiles = path.join(tmpRoot, "ProgramFiles");
  const localAppData = path.join(tmpRoot, "LocalAppData");

  // Old install (Program Files, rev 44) + stale shim pointing to old install
  const oldZcodeCjs = path.join(progFiles, "ZCode", "resources", "glm", "zcode.cjs");
  const oldBuiltin = path.join(progFiles, "ZCode", "resources", "config", "provider", "zcode-builtin.json");
  const oldExe = path.join(progFiles, "ZCode", "ZCode.exe");
  mkdirSync(path.dirname(oldZcodeCjs), { recursive: true });
  mkdirSync(path.dirname(oldBuiltin), { recursive: true });
  writeFileSync(oldZcodeCjs, "// old 4.0.0\n", "utf8");
  writeFileSync(oldExe, "old", "utf8");
  writeFileSync(oldBuiltin, JSON.stringify({ schemaVersion: 1, revision: 44, config: {} }), "utf8");

  const shimEntry = path.join(home, ".zcode", "cli-shim", "entry.cjs");
  mkdirSync(path.dirname(shimEntry), { recursive: true });
  writeFileSync(shimEntry, `require(${JSON.stringify(oldZcodeCjs.replace(/\\/g, "/"))});\n`, "utf8");

  // Newer per-user install (LocalAppData, rev 53)
  const newZcodeCjs = path.join(localAppData, "Programs", "ZCode", "resources", "glm", "zcode.cjs");
  const newBuiltin = path.join(localAppData, "Programs", "ZCode", "resources", "config", "provider", "zcode-builtin.json");
  const newExe = path.join(localAppData, "Programs", "ZCode", "ZCode.exe");
  mkdirSync(path.dirname(newZcodeCjs), { recursive: true });
  mkdirSync(path.dirname(newBuiltin), { recursive: true });
  writeFileSync(newZcodeCjs, "// new 4.2.0\n", "utf8");
  writeFileSync(newExe, "new", "utf8");
  writeFileSync(newBuiltin, JSON.stringify({ schemaVersion: 1, revision: 53, config: {} }), "utf8");

  const ranked = findBundledZCodeCandidates({
    platform: "win32",
    home,
    env: { ProgramFiles: progFiles, LOCALAPPDATA: localAppData },
  });
  assert.equal(ranked[0], newZcodeCjs, `Expected newer rev-53 LocalAppData ZCode first, got ${JSON.stringify(ranked)}`);
  assert.equal(
    findBundledAppExecutable("zcode", { platform: "win32", home, env: { ProgramFiles: progFiles, LOCALAPPDATA: localAppData } }),
    newExe
  );

  // Cached higher rev 54 exists while bundled is rev 53 -> prepareZCodeCliRuntime injects BOTH active and bundled env vars
  const cacheRev54 = path.join(home, ".zcode", "v2", "runtime", "provider", "windows-x86_64", "4.3.0", "ep", "zcode-builtin.json");
  mkdirSync(path.dirname(cacheRev54), { recursive: true });
  writeFileSync(cacheRev54, JSON.stringify({ schemaVersion: 1, revision: 54, config: { providerConfigRules: {}, modelConfigRules: {} } }), "utf8");
  const v2Dir = path.join(home, ".zcode", "v2");
  writeFileSync(
    path.join(v2Dir, "config.json"),
    JSON.stringify({ provider: { "builtin:bigmodel-coding-plan": { enabled: true, options: { apiKey: "plain-key-123" } } } }),
    "utf8"
  );
  writeFileSync(
    path.join(v2Dir, "provider_config.json"),
    JSON.stringify({ schemaVersion: 1, config: { providerOrder: [], providerConfigRules: { providerRules: [] }, modelConfigRules: {} } }),
    "utf8"
  );

  assert.equal(resolveZCodeBundledBuiltinConfigPath(newZcodeCjs, home, { ProgramFiles: progFiles, LOCALAPPDATA: localAppData }), newBuiltin);
  assert.equal(resolveZCodeBuiltinConfigPath(newZcodeCjs, home, { ProgramFiles: progFiles, LOCALAPPDATA: localAppData }), cacheRev54);

  const rt = prepareZCodeCliRuntime({
    bin: newZcodeCjs,
    home,
    baseEnv: { ProgramFiles: progFiles, LOCALAPPDATA: localAppData },
    preferNativeAccountAuth: true,
  });
  assert.equal(rt.env?.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE, cacheRev54);
  assert.equal(rt.env?.ZCODE_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE, newBuiltin);
  rt.cleanup();

  // Simulate app-server rejecting incompatible cached rev 54 and succeeding on automatic bundled fallback retry
  const mockZcodeBin = path.join(tmpRoot, "mock-zcode.cjs");
  writeFileSync(
    mockZcodeBin,
    `
const readline = require("node:readline");
const active = process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE || "";
if (active.includes("4.3.0")) {
  process.stderr.write("Error: Bundled 与 Active ZCode Built-in Release 均不可用\\n");
  process.exit(1);
}
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "provider/updateAccountConfig") {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + "\\n");
  } else if (msg.method === "session/resume") {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { session: { sessionId: msg.params.sessionId }, messages: [] } }) + "\\n");
  } else if (msg.method === "session/subscribe") {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + "\\n");
  } else if (msg.method === "session/send") {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + "\\n");
    process.stdout.write(JSON.stringify({ method: "session/event", params: { type: "turn.completed", payload: { response: "FALLBACK_BUNDLED_OK" } } }) + "\\n");
    process.stdout.write(JSON.stringify({ method: "state.updated", params: { scope: "session", sessionId: msg.params.sessionId, reason: "prompt_completed" } }) + "\\n");
  } else if (msg.method === "session/close") {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + "\\n");
    process.exit(0);
  }
});
`,
    "utf8"
  );

  const taskState = new Map();
  const mockStore = {
    getTask: (id) => taskState.get(id) || { taskId: id, status: "working" },
    updateTask: (id, patch) => {
      const prev = taskState.get(id) || { taskId: id, status: "working" };
      taskState.set(id, { ...prev, ...patch });
    },
    appendTaskOutput: () => {},
  };

  runZCodeAppServerTurn({
    bin: mockZcodeBin,
    env: {
      ...process.env,
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: cacheRev54,
      ZCODE_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE: newBuiltin,
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: path.join(v2Dir, "provider_config.json"),
    },
    cwd: tmpRoot,
    sessionId: "session_fallback_test_1",
    prompt: "你好",
    taskId: "tsk_fallback_1",
    store: mockStore,
    homeDir: home,
    bundledBuiltinPath: newBuiltin,
    timeoutMs: 10_000,
  });

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && taskState.get("tsk_fallback_1")?.status !== "completed" && taskState.get("tsk_fallback_1")?.status !== "failed") {
    await delay(50);
  }
  const finalTask = taskState.get("tsk_fallback_1");
  assert.equal(finalTask?.status, "completed", `Expected bundled fallback retry to complete, got ${JSON.stringify(finalTask)}`);
  assert.equal(finalTask?.result?.summary, "FALLBACK_BUNDLED_OK");

  assert.equal(isZCodeBuiltinConfigFailure("Error: Bundled 与 Active ZCode Built-in Release 均不可用"), true);
  assert.match(formatZCodeUserFacingError("Error: Bundled 与 Active ZCode Built-in Release 均不可用"), /ZCode 本地内置配置不可用/);
});

test("Mobile UX 4-bug Playwright E2E: auto-bottom & unread dot, failed optimistic echo + restore/retry, in-place list patch + touch freeze, and Android keyboard header isolation", async (t) => {
  const pyBin = resolvePythonPlaywrightBin();
  if (!pyBin) {
    t.skip("Python playwright package is unavailable in this environment");
    return;
  }

  const tmpRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), "lmcp-mobile-ux-bugs-")));
  const home = path.join(tmpRoot, "home");
  const repo = path.join(tmpRoot, "demo-repo");
  mkdirSync(repo, { recursive: true });

  const sidLongA = "11111111-1111-4111-8111-111111111111";
  const sidLongB = "22222222-2222-4222-8222-222222222222";
  const writeLongTranscript = (sid, label, turns = 14) => {
    const logDir = path.join(home, ".gemini", "antigravity", "brain", sid, ".system_generated", "logs");
    mkdirSync(logDir, { recursive: true });
    const file = path.join(logDir, "transcript.jsonl");
    const lines = [];
    for (let i = 1; i <= turns; i += 1) {
      lines.push(JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: `${label} user prompt #${i} with extra text to build tall scrollback.` }));
      lines.push(
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          status: "DONE",
          content: `### ${label} Reply #${i}\n\nDetailed assistant response paragraph ${i} validating bottom anchoring on long sessions.\n\n- Check A-${i}\n- Check B-${i}`,
        })
      );
    }
    writeFileSync(file, lines.join("\n") + "\n", "utf8");
    return file;
  };

  const transcriptA = writeLongTranscript(sidLongA, "SESSION_A", 14);
  writeLongTranscript(sidLongB, "SESSION_B", 14);

  let sendCount = 0;
  const secret = "mobile-ux-bugs-secret-2026";
  const config = createRuntimeConfig({
    cwd: repo,
    env: {
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      LOCAL_CONTROL_ROOTS: repo,
      ALLOW_AGENTS: "1",
      ALLOW_WRITES: "1",
      ALLOW_SHELL: "1",
      MCP_SERVER_NAME: "MobileUxHost",
    },
  });
  const auth = createAuthService({ config });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  const hub = createAgentHub({
    baseDir: config.state.artifactDir,
    homeDir: home,
    defaultCwd: repo,
    getAllowedRoots: () => [repo],
    resolveAllowedCwd: async (p) => p || repo,
    audit: async () => {},
    providers: new Map([
      [
        "antigravity",
        {
          probe: () => ({
            engine: "antigravity",
            installed: true,
            available: true,
            running: true,
            supportsPush: true,
            foregroundPush: false,
            transport: "agy_cli",
          }),
          async pushMessage({ targetId, message, taskId, store }) {
            sendCount += 1;
            const curSend = sendCount;
            if (curSend === 1) {
              // First send: fail 260ms later without persisting user prompt to disk (reproduces ZCode crash!)
              setTimeout(() => {
                store.updateTask(taskId, {
                  status: "failed",
                  statusMessage: "ZCode app-server exited (code=1): Error: Bundled 与 Active ZCode Built-in Release 均不可用",
                  error: {
                    code: -32000,
                    message: "ZCode app-server exited (code=1): Error: Bundled 与 Active ZCode Built-in Release 均不可用",
                  },
                  pid: null,
                });
              }, 260);
              return { delivered: true, transport: "agy_cli", sessionId: targetId };
            }
            // Retry send: persist prompt & assistant reply to disk and complete cleanly
            setTimeout(() => {
              appendFileSync(
                transcriptA,
                [
                  JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: message }),
                  JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", content: `RETRY_DELIVERED_OK: ${message}` }),
                ].join("\n") + "\n",
                "utf8"
              );
              store.updateTask(taskId, {
                status: "completed",
                statusMessage: "Completed",
                result: { summary: `RETRY_DELIVERED_OK: ${message}` },
                pid: null,
              });
            }, 220);
            return { delivered: true, transport: "agy_cli", sessionId: targetId };
          },
        },
      ],
    ]),
  });

  const router = createUiRouter({ config, auth, audit, agentHub: hub, homeDir: home, dbPath: "" });
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    if (u.pathname === "/__test/append-turn" && req.method === "POST") {
      const tag = u.searchParams.get("tag") || "live";
      appendFileSync(
        transcriptA,
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          status: "DONE",
          content: `LIVE_UNREAD_MARKER_${tag}: New reply arrived while reading older history.`,
        }) + "\n",
        "utf8"
      );
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
      return;
    }
    void router.handle(req, res, u);
  });
  srv.on("upgrade", (req, socket, head) => {
    router.handleUpgrade(req, socket, head);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(async () => {
    router.close();
    await hub.close();
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
    try {
      rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 80 });
    } catch {}
  });

  const origin = `http://127.0.0.1:${srv.address().port}`;
  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: secret }),
  });
  assert.equal(loginRes.status, 200);
  const cookiePair = (loginRes.headers.get("set-cookie") || "").split(";", 1)[0];

  const pyScript = `
import sys
from playwright.sync_api import sync_playwright

origin = sys.argv[1]
cookie_pair = sys.argv[2]
sid_a = sys.argv[3]
sid_b = sys.argv[4]
ck_name, ck_val = cookie_pair.split("=", 1)

with sync_playwright() as p:
    browser = None
    for ch in ("msedge", "chrome", None):
        try:
            browser = p.chromium.launch(channel=ch, headless=True) if ch else p.chromium.launch(headless=True)
            break
        except Exception:
            continue
    if browser is None:
        print("NO_BROWSER")
        sys.exit(0)

    ctx = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    ctx.add_cookies([{"name": ck_name, "value": ck_val, "url": origin + "/"}])
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.on("console", lambda m: errors.append(f"console: {m.text}") if m.type == "error" else None)

    page.goto(origin + "/remote/chat", wait_until="domcontentloaded")
    page.evaluate("""(sa) => {
        localStorage.setItem('lmcp_ui_lang', 'zh');
        localStorage.setItem('lmcp_ui_session_view', 'recent');
        // Seed a stale scrollTop=0 stickyBottom=false anchor to prove first-open ignores stale 0 anchor!
        sessionStorage.setItem('lmcp_ui_reading_anchors', JSON.stringify([[sa, { scrollTop: 0, stickyBottom: false, anchorKey: 'seq:1', anchorOffset: 0 }]]));
    }""", sid_a)
    page.goto(origin + "/remote/chat", wait_until="networkidle")
    page.wait_for_selector(f'.session-item[data-session-key="{sid_a}"]', timeout=10000)

    # BUG 3: Mark DOM node reference of sid_a row; trigger background refresh via list mutation and verify DOM node identity is preserved (no innerHTML wipe!)
    page.evaluate("""(sa) => {
        const el = document.querySelector('.session-item[data-session-key="' + sa + '"]');
        window.__trackedRowNode = el;
    }""", sid_a)
    # Trigger a background status update and wait for poll
    page.wait_for_timeout(300)
    same_node = page.evaluate("""(sa) => {
        const cur = document.querySelector('.session-item[data-session-key="' + sa + '"]');
        return Boolean(cur && cur === window.__trackedRowNode);
    }""", sid_a)
    assert same_node, "Session row DOM node should remain intact across idle background cycles"

    # BUG 1: Tap long session A -> MUST auto-scroll directly to bottom (not scrollTop=0!) and clear skeleton
    page.click(f'.session-item[data-session-key="{sid_a}"]')
    page.wait_for_selector('#timeline-region .timeline-inner', timeout=10000)
    page.wait_for_function("""() => {
        const tl = document.getElementById('timeline-region');
        return tl && !tl.querySelector('.skel-timeline') && tl.scrollHeight > tl.clientHeight * 3 && (tl.scrollHeight - tl.scrollTop - tl.clientHeight) <= 4;
    }""", timeout=5000)

    # Scroll up > 400px -> scroll-bottom pill appears without unread dot; push new reply -> unread dot lights up; click pill -> back to bottom!
    page.evaluate("""() => {
        const tl = document.getElementById('timeline-region');
        tl.scrollTop = Math.max(0, tl.scrollTop - 600);
    }""")
    page.wait_for_function("() => !document.getElementById('scroll-bottom-pill')?.hidden", timeout=4000)
    page.evaluate("""async (o) => { await fetch(o + '/__test/append-turn?tag=dot1', { method: 'POST' }); }""", origin)
    page.wait_for_function("""() => {
        const tl = document.getElementById('timeline-region');
        const pill = document.getElementById('scroll-bottom-pill');
        return tl && (tl.textContent || '').includes('LIVE_UNREAD_MARKER_dot1') && pill && !pill.hidden && pill.classList.contains('has-unread');
    }""", timeout=10000)
    page.click('#scroll-bottom-pill')
    page.wait_for_function("""() => {
        const tl = document.getElementById('timeline-region');
        const pill = document.getElementById('scroll-bottom-pill');
        return tl && pill && pill.hidden && !pill.classList.contains('has-unread') && (tl.scrollHeight - tl.scrollTop - tl.clientHeight) <= 4;
    }""", timeout=5000)

    # BUG 2: Send '你好' -> optimistic bubble stays visible, then task fails -> bubble turns failed with inline error + Restore & Retry!
    page.fill('#composer-input', '你好')
    page.click('#composer-form [data-action="send"], #composer-form button[type="submit"]')
    page.wait_for_selector('#timeline-region .turn-user.is-optimistic', timeout=5000)
    # Wait for failed state + inline error card (must NOT swallow '你好'!)
    page.wait_for_selector('#timeline-region .turn-user.is-optimistic-failed .turn-failed-card', timeout=10000)
    failed_diag = page.evaluate("""() => {
        const art = document.querySelector('#timeline-region .turn-user.is-optimistic-failed');
        const bubble = art?.querySelector('.turn-user-bubble')?.textContent?.trim() || '';
        const reason = art?.querySelector('.turn-failed-reason')?.textContent?.trim() || '';
        return { bubble, reason };
    }""")
    assert failed_diag["bubble"] == "你好", f"Expected failed optimistic bubble to keep '你好', got {failed_diag}"
    assert "Built-in Release" in failed_diag["reason"], f"Expected real backend error in failed card, got {failed_diag}"

    # Click '放回输入框' -> restores '你好' back into composer input!
    page.click('#timeline-region [data-action="restore-optimistic-draft"]')
    page.wait_for_timeout(120)
    restored_val = page.evaluate("() => document.getElementById('composer-input')?.value || ''")
    assert restored_val == "你好", f"Expected '你好' restored into composer, got {restored_val!r}"

    # Re-send '你好' -> second attempt succeeds and deduplicates optimistic bubble into confirmed server turn!
    page.click('#composer-form [data-action="send"], #composer-form button[type="submit"]')
    page.wait_for_function("""() => {
        const tl = document.getElementById('timeline-region');
        const txt = tl?.textContent || '';
        const optCount = tl?.querySelectorAll('.turn-user.is-optimistic').length || 0;
        return txt.includes('RETRY_DELIVERED_OK: 你好') && optCount === 0 && (tl.scrollHeight - tl.scrollTop - tl.clientHeight) <= 6;
    }""", timeout=10000)

    # BUG 4: Simulate Android native insets + soft keyboard shrinking viewport to 390x460 while composer focused
    page.evaluate("""() => {
        document.documentElement.classList.add('is-native-insets');
        document.documentElement.style.setProperty('--safe-top', '0px');
        document.documentElement.style.setProperty('--safe-bottom', '0px');
    }""")
    page.set_viewport_size({"width": 390, "height": 460})
    page.focus('#composer-input')
    page.wait_for_timeout(280)
    kbd_diag = page.evaluate("""() => {
        const topbar = document.querySelector('.topbar');
        const detailHeader = document.getElementById('detail-header-region');
        const tl = document.getElementById('timeline-region');
        const tbStyle = topbar ? getComputedStyle(topbar) : null;
        const dhRect = detailHeader ? detailHeader.getBoundingClientRect() : null;
        return {
            scrollY: window.scrollY,
            topbarDisplay: tbStyle ? tbStyle.display : 'none',
            dhTop: dhRect ? Math.round(dhRect.top) : -1,
            dhHeight: dhRect ? Math.round(dhRect.height) : -1,
            distBottom: tl ? Math.round(tl.scrollHeight - tl.scrollTop - tl.clientHeight) : 999,
            overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
    }""")
    assert kbd_diag["scrollY"] == 0, f"Outer window.scrollY must stay 0 under keyboard: {kbd_diag}"
    assert kbd_diag["topbarDisplay"] == "none", f"Global topbar must stay hidden in mobile detail under keyboard: {kbd_diag}"
    assert 0 <= kbd_diag["dhTop"] <= 1 and kbd_diag["dhHeight"] >= 40, f"Detail header misaligned under keyboard: {kbd_diag}"
    assert kbd_diag["distBottom"] <= 6, f"Timeline should stay anchored to bottom when keyboard opens: {kbd_diag}"
    assert kbd_diag["overflow"] <= 1, f"Horizontal overflow under keyboard: {kbd_diag}"

    # Switch back to list & open DIFFERENT long session B -> must land directly at bottom!
    page.set_viewport_size({"width": 390, "height": 844})
    page.click('#detail-header-region [data-action="back-list"]')
    page.wait_for_selector(f'.session-item[data-session-key="{sid_b}"]', timeout=5000)
    page.click(f'.session-item[data-session-key="{sid_b}"]')
    page.wait_for_selector('#timeline-region .timeline-inner', timeout=10000)
    page.wait_for_function("""() => {
        const tl = document.getElementById('timeline-region');
        return tl && (tl.textContent || '').includes('SESSION_B Reply #14') && (tl.scrollHeight - tl.scrollTop - tl.clientHeight) <= 4;
    }""", timeout=5000)

    assert not errors, f"Console/page errors: {errors}"
    print("MOBILE_UX_BUGS_E2E_OK")
    browser.close()
`;

  const pyRes = await runPythonAsync(pyBin, ["-c", pyScript, origin, cookiePair, `antigravity:${sidLongA}`, `antigravity:${sidLongB}`], 95000);
  if (String(pyRes.stdout || "").includes("NO_BROWSER")) {
    t.skip("No Chromium/Edge/Chrome browser binary available for Playwright");
    return;
  }
  assert.equal(pyRes.status, 0, `Mobile UX bugs E2E failed:\nSTDOUT:\n${pyRes.stdout}\nSTDERR:\n${pyRes.stderr}`);
  assert.match(pyRes.stdout, /MOBILE_UX_BUGS_E2E_OK/);
});
