import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createAgentHub } from "../src/agents/hub.js";
import { createAuditLogger } from "../src/core/audit.js";
import { createAuthService } from "../src/core/auth.js";
import { createRuntimeConfig } from "../src/core/config.js";
import { createUiRouter } from "../src/ui/api.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const SUB_13PX_RE = /font-size:\s*(?:1[0-2](?:\.\d+)?|[0-9](?:\.\d+)?)\s*px/gi;
const ANY_PX_RADIUS_RE = /border-radius:\s*([0-9]+(?:\.[0-9]+)?)\s*px/gi;

function findOversizedPxRadii(cssText) {
  const hits = [];
  for (const m of String(cssText || "").matchAll(ANY_PX_RADIUS_RE)) {
    const val = Number(m[1]);
    if (val > 3 && val !== 999 && val !== 9999) {
      hits.push(m[0]);
    }
  }
  return hits;
}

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

function runPythonAsync(bin, args, timeoutMs = 90000) {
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

test("Web UI gate enforces modular 64px grid tokens, >=13px font floor, <=3px border-radius, and Lucide icons", () => {
  const cssSrc = readFileSync(path.join(REPO_ROOT, "src", "ui", "public", "styles.css"), "utf8");
  const appSrc = readFileSync(path.join(REPO_ROOT, "src", "ui", "public", "app.js"), "utf8");
  const portalSrc = readFileSync(path.join(REPO_ROOT, "src", "core", "portal-page.js"), "utf8");
  const authSrc = readFileSync(path.join(REPO_ROOT, "src", "core", "auth-page.js"), "utf8");

  for (const [label, content] of [
    ["src/ui/public/styles.css", cssSrc],
    ["src/ui/public/app.js", appSrc],
    ["src/core/portal-page.js", portalSrc],
    ["src/core/auth-page.js", authSrc],
  ]) {
    const smallFonts = content.match(SUB_13PX_RE);
    assert.equal(smallFonts, null, `${label} must not contain font-size < 13px (found: ${smallFonts})`);
    const largeRadii = findOversizedPxRadii(content);
    assert.equal(largeRadii.length, 0, `${label} must not contain border-radius > 3px (found: ${largeRadii})`);
  }

  // Legacy arbitrary button widths must remain retired
  assert.equal(cssSrc.includes("--edge-action-w"), false, "Deprecated --edge-action-w must stay removed");
  for (const forbiddenWidth of ["width: 88px", "width: 112px", "width: 138px"]) {
    assert.equal(cssSrc.includes(forbiddenWidth), false, `Forbidden non-modular ${forbiddenWidth} in styles.css`);
  }

  // Modular tokens & right-pane bilateral alignment default formula must stay intact
  assert.match(cssSrc, /--btn-mod-w:\s*128px;/);
  assert.match(cssSrc, /--btn-icon-mod-w:\s*32px;/);
  assert.match(cssSrc, /--grid-gap:\s*8px;/);
  assert.match(cssSrc, /--pane-resizer-w:\s*8px;/);
  assert.match(cssSrc, /--right-pane-default-w:\s*calc\(var\(--btn-mod-w\)\s*\*\s*3\s*\+\s*var\(--grid-gap\)\s*\*\s*2\s*\+\s*var\(--edge-x\)\);/);

  // No raw ASCII >_ badge in auth-page
  assert.equal(authSrc.includes("&gt;_"), false, "auth-page.js must use Lucide SVG instead of ASCII >_");
  assert.equal(portalSrc.includes("js-slot-desc"), false, "portal-page.js reserved slot must omit redundant desc prose");

  // Portal & auth pages must enforce U = 64px modular widths and uniform 32px topbar control height
  for (const [label, src] of [
    ["src/core/portal-page.js", portalSrc],
    ["src/core/auth-page.js", authSrc],
  ]) {
    assert.match(src, /--grid-unit:\s*64px;/, `${label} missing --grid-unit: 64px`);
    assert.match(src, /--btn-h:\s*32px;/, `${label} missing --btn-h: 32px`);
    assert.match(src, /--btn-mod-w:\s*128px;/, `${label} missing --btn-mod-w: 128px`);
    assert.match(src, /width:\s*calc\(var\(--grid-unit\)\s*\*\s*4\);/, `${label} .lang-seg must use 4U width`);
  }
  assert.match(authSrc, /width:\s*calc\(var\(--grid-unit\)\s*\*\s*3\);/, "auth-page.js oauth 3-lang seg must use 3U width");

  // Verify JS pane bounds math across desktop/ultrawide/tablet tiers
  const fnMatch = appSrc.match(/const MOD_BTN_W =[\s\S]*?function getPaneTierBounds\(\)[\s\S]*?\n\}/);
  assert.ok(fnMatch, "Expected MOD_BTN_W + getPaneTierBounds in app.js");
  const evalBounds = new Function(
    "window",
    `${fnMatch[0]}; return getPaneTierBounds();`
  );
  assert.equal(evalBounds({ innerWidth: 1440 }).rightDefault, 416);
  assert.equal(evalBounds({ innerWidth: 2560 }).rightDefault, 424);
  assert.equal(evalBounds({ innerWidth: 1180 }).rightIsOverlay, true);
});

test("Web Console Playwright 7-viewport x 3-locale alignment, overflow, computed font >=13px, and modal gate", async (t) => {
  const pyBin = resolvePythonPlaywrightBin();
  if (!pyBin) {
    t.skip("Python playwright package is unavailable in this environment");
    return;
  }

  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-ui-layout-gate-"));
  const home = path.join(tmpRoot, "home");
  const repo = path.join(tmpRoot, "repo");
  const agSid = "eeee1111-2222-4333-8444-ffffffffffff";
  const agLogs = path.join(home, ".gemini", "antigravity", "brain", agSid, ".system_generated", "logs");
  mkdirSync(agLogs, { recursive: true });
  mkdirSync(repo, { recursive: true });
  writeFileSync(
    path.join(agLogs, "transcript.jsonl"),
    [
      JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: "Verify modular Web UI alignment" }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        status: "DONE",
        content: "",
        tool_calls: [
          {
            id: "tc_layout_wait_1",
            name: "ask_question",
            args: { questions: JSON.stringify([{ question: "Continue layout verification?", is_multi_select: false, options: ["Yes"] }]) },
          },
        ],
      }),
    ].join("\n") + "\n",
    "utf8"
  );

  const secret = "ui-layout-gate-secret-98765";
  const config = createRuntimeConfig({
    cwd: repo,
    env: {
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      LOCAL_CONTROL_ROOTS: repo,
      ALLOW_AGENTS: "1",
      ALLOW_WRITES: "1",
      ALLOW_SHELL: "1",
      MCP_SERVER_NAME: "LayoutGateHost",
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
          probe: () => ({ engine: "antigravity", installed: true, available: true, running: true, supportsPush: true, foregroundPush: true }),
        },
      ],
    ]),
  });
  const router = createUiRouter({ config, auth, audit, agentHub: hub, homeDir: home, dbPath: "" });
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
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
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  const origin = `http://127.0.0.1:${srv.address().port}`;
  const sessionUrl = `${origin}/remote/chat/${encodeURIComponent(config.state.deviceId)}/antigravity/session/${agSid}`;

  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: secret }),
  });
  assert.equal(loginRes.status, 200);
  const setCookie = loginRes.headers.get("set-cookie") || "";
  const cookiePair = setCookie.split(";", 1)[0];
  assert.ok(cookiePair.includes("="), `Missing session cookie: ${setCookie}`);

  const pyScript = `
import asyncio
import os
import sys
from playwright.async_api import async_playwright

origin = sys.argv[1]
session_url = sys.argv[2]
cookie_pair = sys.argv[3]
ck_name, ck_val = cookie_pair.split("=", 1)
MAX_CTX = 2 if os.environ.get("CI") else 3

INSPECT_COMMON_JS = """({checkRadius}) => {
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    const smallFonts = [];
    const badRadii = [];
    const circularClasses = ['status-dot', 'theme-dot', 'tool-sep', 'composer-mode-dot', 'composer-plus-dot', 'project-running-dot', 'timeline-running-dot', 'ask-card-dot', 'toast-dot', 'desktop-rail-dot', 'mobile-tab-dot'];
    for (const el of document.querySelectorAll('*')) {
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const hasDirectText = Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim().length > 0);
        if (hasDirectText) {
            const fs = parseFloat(st.fontSize);
            if (fs < 12.9) smallFonts.push([el.tagName, el.className, fs, el.textContent.trim().slice(0, 30)]);
        }
        const isCircleDot = circularClasses.some((c) => el.classList.contains(c)) || (el.classList.contains('ask-opt-indicator') && !el.classList.contains('is-multi'));
        if (checkRadius && !isCircleDot && String(st.borderTopLeftRadius || '').endsWith('px')) {
            const rad = parseFloat(st.borderTopLeftRadius || '0');
            if (rad > 3.1) {
                badRadii.push([el.tagName, el.className, rad]);
            }
        }
    }
    return { overflow, smallFonts, badRadii };
}"""

async def inspect_common(page, label, check_radius=True):
    res = await page.evaluate(INSPECT_COMMON_JS, {"checkRadius": check_radius})
    assert res["overflow"] <= 1, f"{label}: horizontal overflow {res['overflow']}px"
    assert len(res["smallFonts"]) == 0, f"{label}: sub-13px fonts: {res['smallFonts'][:5]}"
    assert len(res["badRadii"]) == 0, f"{label}: border-radius > 3px: {res['badRadii'][:5]}"

async def run_all():
    async with async_playwright() as p:
        browser = None
        for ch in ("msedge", "chrome", None):
            try:
                browser = await (p.chromium.launch(channel=ch, headless=True) if ch else p.chromium.launch(headless=True))
                break
            except Exception:
                continue
        if browser is None:
            print("NO_BROWSER")
            return

        errors = []
        sem = asyncio.Semaphore(MAX_CTX)

        async def new_authed_ctx(width, height, init_js=None):
            ctx = await browser.new_context(viewport={"width": width, "height": height})
            await ctx.add_cookies([{"name": ck_name, "value": ck_val, "url": origin + "/"}])
            if init_js:
                await ctx.add_init_script(init_js)
            page = await ctx.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            return ctx, page

        # 1. Check Unauthenticated Auth Page + Authenticated Portal Page
        async def task_auth_and_portal():
            async with sem:
                anon_ctx = await browser.new_context(viewport={"width": 1440, "height": 900})
                try:
                    anon_page = await anon_ctx.new_page()
                    anon_errs = []
                    anon_page.on("pageerror", lambda e: anon_errs.append(str(e)))
                    await anon_page.goto(origin + "/", wait_until="networkidle")
                    await inspect_common(anon_page, "auth-1440")
                    auth_ctrl = await anon_page.evaluate("""() => {
                        const grab = (sel) => {
                            const el = document.querySelector(sel);
                            if (!el) return null;
                            const r = el.getBoundingClientRect();
                            return { w: r.width, h: r.height, clipped: el.scrollWidth > el.clientWidth + 1 };
                        };
                        return { theme: grab('#js-theme-btn'), lang: grab('.lang-seg') };
                    }""")
                    assert auth_ctrl["theme"] and abs(auth_ctrl["theme"]["w"] - 128) <= 1 and abs(auth_ctrl["theme"]["h"] - 32) <= 1, f"auth-1440 theme: {auth_ctrl['theme']}"
                    assert auth_ctrl["lang"] and abs(auth_ctrl["lang"]["w"] - 256) <= 1 and abs(auth_ctrl["lang"]["h"] - 32) <= 1, f"auth-1440 lang: {auth_ctrl['lang']}"
                    assert not auth_ctrl["theme"]["clipped"] and not auth_ctrl["lang"]["clipped"], f"auth-1440 clipped: {auth_ctrl}"
                    await anon_page.set_viewport_size({"width": 375, "height": 812})
                    await inspect_common(anon_page, "auth-375")
                    assert not anon_errs, f"auth-1440 errors: {anon_errs}"
                finally:
                    await anon_ctx.close()

                ctx, page = await new_authed_ctx(1440, 900)
                try:
                    await page.goto(origin + "/", wait_until="networkidle")
                    await inspect_common(page, "portal-1440")
                    for plang in ("zh", "zh-Hant", "en", "ja", "es", "ko", "fr", "de", "pt"):
                        await page.select_option('#js-lang-select', plang)
                        await page.wait_for_timeout(30)
                        pctrl = await page.evaluate("""() => {
                            const grab = (sel) => {
                                const el = document.querySelector(sel);
                                if (!el) return null;
                                const r = el.getBoundingClientRect();
                                return { w: r.width, h: r.height, clipped: el.scrollWidth > el.clientWidth + 1 };
                            };
                            return { lang: grab('.lang-seg'), theme: grab('#js-theme-btn'), logout: grab('#js-logout-btn') };
                        }""")
                        assert pctrl["lang"] and abs(pctrl["lang"]["w"] - 256) <= 1 and abs(pctrl["lang"]["h"] - 32) <= 1, f"portal-1440 {plang} lang: {pctrl['lang']}"
                        assert pctrl["theme"] and abs(pctrl["theme"]["w"] - 128) <= 1 and abs(pctrl["theme"]["h"] - 32) <= 1, f"portal-1440 {plang} theme: {pctrl['theme']}"
                        assert pctrl["logout"] and abs(pctrl["logout"]["w"] - 128) <= 1 and abs(pctrl["logout"]["h"] - 32) <= 1, f"portal-1440 {plang} logout: {pctrl['logout']}"
                        assert not pctrl["lang"]["clipped"] and not pctrl["theme"]["clipped"] and not pctrl["logout"]["clipped"], f"portal-1440 {plang} clipped: {pctrl}"
                    await page.set_viewport_size({"width": 375, "height": 812})
                    await inspect_common(page, "portal-375")
                    pctrl_mob = await page.evaluate("""() => {
                        const h = (sel) => {
                            const el = document.querySelector(sel);
                            return el ? el.getBoundingClientRect().height : null;
                        };
                        return { lang: h('.lang-seg'), theme: h('#js-theme-btn'), logout: h('#js-logout-btn') };
                    }""")
                    for k, hv in pctrl_mob.items():
                        assert hv is not None and abs(hv - 32) <= 1, f"portal-375 {k} height={hv} != 32"
                finally:
                    await ctx.close()

        # 2. Desktop alignment checks across 4 viewports per locale (parallelized by locale)
        async def task_desktop_locale(lang):
            async with sem:
                init_js = f"try{{localStorage.setItem('lmcp_ui_lang', '{lang}'); localStorage.removeItem('lmcp_ui_right_w'); localStorage.setItem('lmcp_ui_right_open', '1');}}catch{{}}"
                ctx, page = await new_authed_ctx(1440, 900, init_js)
                try:
                    for vw, vh in ((1440, 900), (2560, 1080), (1180, 820), (1024, 768)):
                        await page.set_viewport_size({"width": vw, "height": vh})
                        await page.goto(session_url, wait_until="load")
                        await page.wait_for_selector('#detail-header-region [data-action="stop-session"]', timeout=10000)

                        await inspect_common(page, f"chat-{lang}-{vw}x{vh}")

                        btns = await page.evaluate("""() => {
                            const grab = (sel) => {
                                const el = document.querySelector(sel);
                                if (!el) return null;
                                const r = el.getBoundingClientRect();
                                return {
                                    left: r.left,
                                    right: r.right,
                                    width: r.width,
                                    height: r.height,
                                    clipped: el.scrollWidth > el.clientWidth + 1,
                                    text: el.textContent.trim(),
                                    tip: (el.getAttribute('data-tip') || '').trim(),
                                    aria: (el.getAttribute('aria-label') || '').trim(),
                                };
                            };
                            return {
                                newBtn: grab('.topbar-actions [data-action="open-create"]'),
                                shareBtn: grab('.detail-header-actions [data-action="open-share-modal"]'),
                                stopBtn: grab('.detail-header-actions [data-action="stop-session"]'),
                                wsBtn: grab('.detail-header-actions [data-action="toggle-right-panel"]'),
                            };
                        }""")
                        for k, b in btns.items():
                            assert b is not None, f"{lang} {vw}x{vh}: missing {k}"
                            expected_w = 128 if k == "newBtn" else 32
                            assert abs(b["width"] - expected_w) <= 1, f"{lang} {vw}x{vh} {k} width={b['width']} != {expected_w}"
                            assert abs(b["height"] - 32) <= 1, f"{lang} {vw}x{vh} {k} height={b['height']} != 32"
                            assert not b["clipped"], f"{lang} {vw}x{vh} {k} clipped ({b['text']})"
                            if k != "newBtn":
                                assert b["tip"] and b["aria"], f"{lang} {vw}x{vh} {k} icon button missing data-tip/aria-label"

                        close_sel = '.detail-header-actions [data-action="toggle-right-panel"]' if vw >= 1280 else '#right-pane-region [data-action="toggle-right-panel"]'
                        await page.click(close_sel)
                        await page.wait_for_timeout(140)
                        btns_closed = await page.evaluate("""() => {
                            const grab = (sel) => {
                                const el = document.querySelector(sel);
                                if (!el) return null;
                                const r = el.getBoundingClientRect();
                                return { left: r.left, right: r.right };
                            };
                            return {
                                newBtn: grab('.topbar-actions [data-action="open-create"]'),
                                wsBtn: grab('.detail-header-actions [data-action="toggle-right-panel"]'),
                            };
                        }""")
                        assert abs(btns_closed["wsBtn"]["right"] - btns_closed["newBtn"]["right"]) <= 2, (
                            f"{lang} {vw}x{vh} closed ws vs newBtn right: {btns_closed['wsBtn']['right']} vs {btns_closed['newBtn']['right']}"
                        )

                        if lang == "zh" and vw == 1440:
                            await page.hover('.detail-header-actions [data-action="toggle-right-panel"]')
                            await page.wait_for_selector('#lmcp-tooltip.is-visible', timeout=2000)
                            tip_state = await page.evaluate("""() => {
                                const tip = document.getElementById('lmcp-tooltip');
                                const r = tip.getBoundingClientRect();
                                return {
                                    text: tip.textContent.trim(),
                                    inViewport: r.left >= 0 && r.right <= window.innerWidth && r.top >= 0 && r.bottom <= window.innerHeight,
                                };
                            }""")
                            assert tip_state["text"] and tip_state["inViewport"], f"Instant tooltip check failed: {tip_state}"
                            await page.mouse.move(10, 10)
                finally:
                    await ctx.close()

        # 3. Inspect open modals (create, quota, perms) + Calm Network UI on desktop & mobile
        async def task_modals_and_net():
            async with sem:
                ctx, page = await new_authed_ctx(1440, 900)
                try:
                    await page.goto(session_url, wait_until="networkidle")
                    await page.wait_for_selector("#detail-header-region", timeout=10000)
                    desk_net = await page.evaluate("""() => {
                        const badge = document.querySelector('.desktop-only-rtt .link-rtt-pill');
                        const alertVisible = Array.from(document.querySelectorAll('.net-alert-pill')).filter(el => getComputedStyle(el).display !== 'none').length;
                        return {
                            badgeVisible: Boolean(badge && getComputedStyle(badge).display !== 'none' && badge.getBoundingClientRect().width > 0),
                            badgeText: badge ? badge.textContent.trim() : '',
                            alertVisible,
                        };
                    }""")
                    assert desk_net["badgeVisible"] and len(desk_net["badgeText"]) > 0 and not desk_net["badgeText"].startswith("["), f"1440x900 desktop plain net badge expected (no brackets): {desk_net}"
                    assert desk_net["alertVisible"] == 0, f"1440x900 should have 0 alert pills when online: {desk_net}"
                    await page.evaluate("() => { window.__tlBeforeRttToggle = document.getElementById('timeline-region'); }")
                    await page.click('.desktop-only-rtt [data-action="toggle-rtt-popover"]')
                    await page.wait_for_selector('#rtt-popover', timeout=3000)
                    rtt_vis = await page.evaluate("""() => {
                        const pop = document.getElementById('rtt-popover');
                        const btn = pop?.querySelector('.rtt-popover-probe-btn');
                        const pane = document.getElementById('detail-pane-region');
                        const sub = document.querySelector('.detail-sub');
                        const pr = pop.getBoundingClientRect();
                        const br = btn.getBoundingClientRect();
                        const paneR = pane ? pane.getBoundingClientRect() : { left: 0, right: window.innerWidth };
                        const hitPop = document.elementFromPoint(pr.left + pr.width / 2, pr.top + pr.height / 2);
                        const hitBtn = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
                        const tailTurns = Array.from(document.querySelectorAll('#timeline-region .turn-user, #timeline-region .turn-assistant')).slice(-2);
                        return {
                            tlPreserved: document.getElementById('timeline-region') === window.__tlBeforeRttToggle,
                            subOverflow: sub ? getComputedStyle(sub).overflow : '',
                            hitPopInside: Boolean(hitPop && pop.contains(hitPop)),
                            hitBtnInside: Boolean(hitBtn && pop.contains(hitBtn)),
                            inPaneAndViewport: pr.left >= Math.max(0, paneR.left) - 1 && pr.right <= Math.min(window.innerWidth, paneR.right) + 1 && pr.top >= 0 && pr.bottom <= window.innerHeight,
                            tailTurnsVisible: tailTurns.every(el => getComputedStyle(el).contentVisibility === 'visible'),
                        };
                    }""")
                    assert rtt_vis["tlPreserved"], f"Toggling RTT popover must patch in place without replacing #timeline-region: {rtt_vis}"
                    assert rtt_vis["hitPopInside"] and rtt_vis["hitBtnInside"], f"RTT popover must not be clipped by .detail-sub/.detail-pane: {rtt_vis}"
                    assert rtt_vis["inPaneAndViewport"], f"RTT popover must stay within detail pane and viewport: {rtt_vis}"
                    assert rtt_vis["tailTurnsVisible"], f"Tail timeline turns must stay content-visibility:visible even with trailing bars: {rtt_vis}"
                    await inspect_common(page, "rtt-popover-1440x900")
                    await page.click('.desktop-only-rtt [data-action="toggle-rtt-popover"]')
                    assert await page.evaluate("() => !document.getElementById('rtt-popover') && document.getElementById('timeline-region') === window.__tlBeforeRttToggle"), "Closing RTT popover must remove it in place without replacing #timeline-region"

                    await page.click('.topbar-actions [data-action="open-create"]')
                    await page.wait_for_selector(".draft-session-stage", timeout=5000)
                    await page.wait_for_selector('#composer-form [data-combo="draft-engine"]', timeout=5000)
                    await inspect_common(page, "draft-open-create-1440x900")
                    await page.click('.session-item[data-action="select-session"]')
                    await page.wait_for_timeout(60)

                    await page.click('#desktop-left-rail [data-mobile-tab="me"]')
                    await page.wait_for_selector('.tg-settings-panel', timeout=5000)
                    await inspect_common(page, "tg-settings-me-1440x900")
                    await page.click('.tg-settings-panel [data-action="open-perms"]')
                    await page.wait_for_selector(".modal-card", timeout=5000)
                    await inspect_common(page, "modal-open-perms-1440x900")
                    await page.click('.modal-head [data-action="close-modals"]')
                    await page.wait_for_timeout(60)
                    await page.click('.tg-settings-panel [data-action="me-open-subview"][data-me-subview="policy"]')
                    await page.wait_for_selector('.tg-settings-panel [data-action="open-quota"]', timeout=5000)
                    await page.click('.tg-settings-panel [data-action="open-quota"]')
                    await page.wait_for_selector(".modal-card", timeout=5000)
                    await inspect_common(page, "modal-open-quota-1440x900")
                    await page.click('.modal-head [data-action="close-modals"]')
                    await page.wait_for_timeout(60)
                    await page.click('#desktop-left-rail [data-mobile-tab="messages"]')
                    await page.wait_for_timeout(60)

                    await page.set_viewport_size({"width": 375, "height": 812})
                    await page.goto(session_url, wait_until="networkidle")
                    await page.wait_for_selector('#detail-header-region [data-action="open-create"]', timeout=10000)
                    await page.click('#detail-header-region [data-action="open-create"]')
                    await page.wait_for_selector(".draft-session-stage", timeout=5000)
                    await inspect_common(page, "draft-open-create-375x812")
                    await page.click('#detail-header-region [data-action="back-list"]')
                    mob_list_state = await page.evaluate("""() => {
                        const brand = document.querySelector('.brand-title');
                        const drawer = document.getElementById('mobile-filter-drawer');
                        const visibleRttPills = Array.from(document.querySelectorAll('.link-rtt-pill, .net-alert-pill, .desktop-only-rtt')).filter(el => {
                            const st = getComputedStyle(el);
                            return st.display !== 'none' && el.getBoundingClientRect().width > 0;
                        }).length;
                        return {
                            brandClipped: brand ? brand.scrollWidth > brand.clientWidth + 1 : true,
                            drawerHidden: drawer ? getComputedStyle(drawer).display === 'none' : false,
                            visibleRttPills,
                        };
                    }""")
                    assert not mob_list_state["brandClipped"], f"375x812 brand-title clipped: {mob_list_state}"
                    assert mob_list_state["drawerHidden"], f"375x812 filter drawer should be collapsed by default: {mob_list_state}"
                    assert mob_list_state["visibleRttPills"] == 0, f"375x812 topbar must show zero permanent RTT/weak-net pills when online: {mob_list_state}"
                    assert not await page.locator('.topbar-actions [data-action="toggle-topbar-menu"]').is_visible(), "375x812 topbar must hide redundant ... menu (consolidated into Me tab)"
                    await page.click('#mobile-bottom-nav [data-mobile-tab="connect"]')
                    await page.wait_for_selector('[data-tab-panel="connect"]', timeout=3000)
                    assert not await page.locator('.mobile-quick-add-wrap').is_visible(), "375x812 Connect tab must hide quick-add + button in topbar"
                    await inspect_common(page, "connect-tab-375x812")
                    await page.click('#mobile-bottom-nav [data-mobile-tab="me"]')
                    await page.wait_for_selector('[data-tab-panel="me"]', timeout=3000)
                    assert not await page.locator('.mobile-quick-add-wrap').is_visible(), "375x812 Me tab must hide quick-add + button in topbar"
                    await inspect_common(page, "me-tab-375x812")
                    await page.click('[data-action="me-open-subview"][data-me-subview="general"]')
                    await page.wait_for_selector('[data-action="me-open-subview"][data-me-subview="network"]', timeout=3000)
                    await page.click('[data-action="me-open-subview"][data-me-subview="network"]')
                    await page.wait_for_selector('[data-net-card="me-network"]', timeout=3000)
                    await inspect_common(page, "me-network-card-375x812")
                    net_audit = await page.evaluate("""() => {
                        const card = document.querySelector('[data-net-card="me-network"]');
                        const probeBtn = card?.querySelector('[data-action="probe-link-rtt"]');
                        const routeEl = card?.querySelector('[data-net-diag="route"]');
                        return {
                            hasGoldProbe: Boolean(probeBtn && probeBtn.classList.contains('btn-gold')),
                            routeClipped: routeEl ? routeEl.scrollWidth > routeEl.clientWidth + 1 : true,
                            cardClipped: card ? card.scrollWidth > card.clientWidth + 1 : true,
                        };
                    }""")
                    assert not net_audit["hasGoldProbe"], f"375x812 probe button must not use bright gold primary class: {net_audit}"
                    assert not net_audit["routeClipped"] and not net_audit["cardClipped"], f"375x812 network card clipped: {net_audit}"
                    await page.click('[data-action="me-subview-back"]')
                    await page.wait_for_selector('[data-tab-panel="me"][data-me-subview="general"]', timeout=3000)
                    await page.click('[data-action="me-subview-back"]')
                    await page.wait_for_selector('[data-tab-panel="me"] [data-action="open-perms"]', timeout=3000)
                    await page.click('[data-tab-panel="me"] [data-action="open-perms"]')
                    await page.wait_for_selector(".modal-card", timeout=5000)
                    await inspect_common(page, "modal-open-perms-375x812")
                    await page.click('.modal-head [data-action="close-modals"]')
                    await page.wait_for_timeout(60)
                    await page.click('[data-tab-panel="me"] [data-action="me-open-subview"][data-me-subview="policy"]')
                    await page.wait_for_selector('[data-tab-panel="me"] [data-action="open-quota"]', timeout=3000)
                    await page.click('[data-tab-panel="me"] [data-action="open-quota"]')
                    await page.wait_for_selector(".modal-card", timeout=5000)
                    await inspect_common(page, "modal-open-quota-375x812")
                    await page.click('.modal-head [data-action="close-modals"]')
                    await page.wait_for_timeout(60)
                    await page.click('#mobile-bottom-nav [data-mobile-tab="messages"]')
                    await page.wait_for_timeout(50)
                finally:
                    await ctx.close()

        # 4. Tablet / landscape-short / mobile viewports across 3 locales (parallelized by locale)
        async def task_responsive_locale(lang):
            async with sem:
                init_js = f"try{{localStorage.setItem('lmcp_ui_lang', '{lang}'); localStorage.setItem('lmcp_ui_right_open', '0');}}catch{{}}"
                ctx, page = await new_authed_ctx(768, 1024, init_js)
                try:
                    for vw, vh in ((768, 1024), (812, 375), (375, 812)):
                        await page.set_viewport_size({"width": vw, "height": vh})
                        await page.goto(session_url, wait_until="load")
                        await page.wait_for_selector("#detail-header-region", timeout=10000)
                        desk_leak = await page.evaluate("""() => {
                            const d = document.querySelector('.desktop-only-rtt');
                            return d ? (getComputedStyle(d).display !== 'none' || d.getBoundingClientRect().width > 0) : false;
                        }""")
                        assert not desk_leak, f"{lang} {vw}x{vh}: desktop-only-rtt must never leak below 960px"
                        await inspect_common(page, f"responsive-{lang}-{vw}x{vh}")
                finally:
                    await ctx.close()

        # 5. Left pane overflow menu (32px) pause-refresh toggle & hover-freeze DOM preservation
        async def task_left_pane_and_terminal():
            async with sem:
                init_js = "try{localStorage.setItem('lmcp_ui_lang', 'zh'); localStorage.setItem('lmcp_ui_right_open', '1');}catch{}"
                ctx, page = await new_authed_ctx(1440, 900, init_js)
                try:
                    await page.goto(session_url, wait_until="load")
                    await page.wait_for_selector('[data-action="toggle-session-pane-menu"]', timeout=10000)
                    more_box = await page.locator('[data-action="toggle-session-pane-menu"]').bounding_box()
                    assert more_box is not None and abs(more_box["width"] - 32) <= 1, f"session pane more btn width={more_box}"
                    await page.click('[data-action="toggle-session-pane-menu"]')
                    await page.wait_for_selector("#list-pause-btn", timeout=5000)
                    assert not await page.locator("#list-pause-btn").evaluate("el => el.classList.contains('is-active')")
                    await page.click("#list-pause-btn")
                    await page.wait_for_timeout(60)
                    assert await page.locator("#list-pause-btn").evaluate("el => el.classList.contains('is-active')")
                    await page.click("#list-pause-btn")
                    await page.wait_for_timeout(60)
                    assert not await page.locator("#list-pause-btn").evaluate("el => el.classList.contains('is-active')")
                    await page.click('[data-action="toggle-session-pane-menu"]')
                    await page.wait_for_timeout(50)

                    await page.evaluate("() => { const n = document.querySelector('#session-list-region > *'); if (n) n.dataset.keepAlive = '1'; }")
                    pane_box = await page.locator(".session-pane").bounding_box()
                    assert pane_box is not None
                    await page.mouse.move(pane_box["x"] + 80, pane_box["y"] + 200)
                    await page.wait_for_timeout(100)
                    kept = await page.evaluate("() => document.querySelector('#session-list-region > *')?.dataset?.keepAlive")
                    assert kept == "1", f"Left pane node should stay intact under hover freeze, got {kept}"
                    await page.mouse.move(800, 400)

                    # 6. Interactive Terminal Canvas refactor
                    await page.wait_for_selector('[data-action="open-right-launcher"]', timeout=10000)
                    await page.click('[data-action="open-right-launcher"]')
                    await page.wait_for_selector('[data-action="set-right-tab"][data-tab="shell"]', timeout=10000)
                    await page.click('[data-action="set-right-tab"][data-tab="shell"]')
                    await page.wait_for_selector('[data-action="shell-new"]', timeout=5000)
                    await page.click('[data-action="shell-new"]')
                    await page.wait_for_selector('#shell-output-view #shell-cmd-input', timeout=10000)

                    assert await page.locator('#shell-input-form').count() == 0, "Legacy bottom shell-input-form must be removed"
                    await inspect_common(page, "shell-desktop-1440x900")
                    qk_desktop_hidden = await page.evaluate("() => getComputedStyle(document.querySelector('#shell-quick-keys')).display === 'none'")
                    assert qk_desktop_hidden, "Quick-key bar should stay hidden on desktop fine-pointer viewport"

                    await page.click('#shell-output-view')
                    await page.keyboard.type('echo LMCP_CANVAS_E2E_77')
                    await page.keyboard.press('Enter')
                    await page.wait_for_function("() => (document.querySelector('#shell-output-stream')?.textContent || '').includes('LMCP_CANVAS_E2E_77')", timeout=10000)

                    await page.keyboard.press('ArrowUp')
                    await page.wait_for_timeout(60)
                    recalled = await page.evaluate("() => document.querySelector('#shell-cmd-input')?.value || ''")
                    assert 'LMCP_CANVAS_E2E_77' in recalled, f"ArrowUp history recall expected command, got {recalled!r}"
                    await page.keyboard.press('Escape')
                    await page.wait_for_timeout(50)
                    assert (await page.evaluate("() => document.querySelector('#shell-cmd-input')?.value || ''") == '')

                    await page.keyboard.type('gi')
                    await page.keyboard.press('Tab')
                    await page.wait_for_function("() => (document.querySelector('#shell-cmd-input')?.value || '').startsWith('git')", timeout=12000)
                    await page.keyboard.press('Escape')

                    await page.keyboard.press('Control+l')
                    await page.wait_for_function("() => (document.querySelector('#shell-output-stream')?.textContent || '').trim() === ''", timeout=5000)

                    for vw, vh in ((375, 812), (812, 375)):
                        await page.set_viewport_size({"width": vw, "height": vh})
                        await page.wait_for_timeout(100)
                        await inspect_common(page, f"shell-mobile-{vw}x{vh}")
                        qk_info = await page.evaluate("""() => {
                            const bar = document.querySelector('#shell-quick-keys');
                            if (!bar) return null;
                            const st = getComputedStyle(bar);
                            const btns = Array.from(bar.querySelectorAll('.shell-quick-key')).map(b => {
                                const r = b.getBoundingClientRect();
                                return { text: b.textContent.trim(), h: r.height, fs: parseFloat(getComputedStyle(b).fontSize) };
                            });
                            return { display: st.display, btns };
                        }""")
                        assert qk_info and qk_info["display"] != "none", f"{vw}x{vh}: quick-keys should be visible"
                        assert len(qk_info["btns"]) >= 7, f"{vw}x{vh}: expected quick keys, got {qk_info['btns']}"
                        for b in qk_info["btns"]:
                            assert b["h"] >= 31.5, f"{vw}x{vh} quick-key {b['text']} height={b['h']} < 32"
                            assert b["fs"] >= 12.9, f"{vw}x{vh} quick-key {b['text']} font={b['fs']} < 13"
                        await page.click('.shell-quick-key[data-key="up"]')
                        await page.wait_for_timeout(50)
                        assert 'LMCP_CANVAS_E2E_77' in (await page.evaluate("() => document.querySelector('#shell-cmd-input')?.value || ''"))

                    await page.click('[data-action="shell-close"]')
                    await page.wait_for_timeout(120)
                finally:
                    await ctx.close()

        tasks = [
            task_auth_and_portal(),
            *(task_desktop_locale(l) for l in ("zh", "en", "ja")),
            task_modals_and_net(),
            *(task_responsive_locale(l) for l in ("zh", "en", "ja")),
            task_left_pane_and_terminal(),
        ]
        await asyncio.gather(*tasks)
        assert len(errors) == 0, f"Browser console/page errors: {errors}"
        await browser.close()
        print("PLAYWRIGHT_LAYOUT_GATE_OK")

asyncio.run(run_all())
`;

  const pyFile = path.join(tmpRoot, "layout_gate.py");
  writeFileSync(pyFile, pyScript, "utf8");
  const pyRes = await runPythonAsync(pyBin, [pyFile, origin, sessionUrl, cookiePair], 90000);
  if (String(pyRes.stdout || "").includes("NO_BROWSER")) {
    t.skip("Playwright Chromium/Edge/Chrome browser binary is unavailable in this environment");
    return;
  }
  assert.equal(pyRes.status, 0, `Playwright layout gate failed:\nSTDOUT:\n${pyRes.stdout}\nSTDERR:\n${pyRes.stderr}`);
  assert.ok(String(pyRes.stdout || "").includes("PLAYWRIGHT_LAYOUT_GATE_OK"));
});

test("Web & Mobile UI zero-layout-shift gate across tabs, scope strip, RTT probe, and modals", async (t) => {
  const pyBin = resolvePythonPlaywrightBin();
  if (!pyBin) {
    t.skip("Python playwright package is unavailable in this environment");
    return;
  }

  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-ui-shift-gate-"));
  const home = path.join(tmpRoot, "home");
  const repo = path.join(tmpRoot, "repo");
  const agSid = "eeee1111-2222-4333-8444-ffffffffffff";
  const agLogs = path.join(home, ".gemini", "antigravity", "brain", agSid, ".system_generated", "logs");
  mkdirSync(agLogs, { recursive: true });
  mkdirSync(repo, { recursive: true });
  writeFileSync(
    path.join(agLogs, "transcript.jsonl"),
    [
      JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: "Verify zero layout shift across tabs and modals" }),
      JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", content: "Zero shift layout gate active." }),
    ].join("\n") + "\n",
    "utf8"
  );

  const secret = "shift-gate-secret-2026";
  const config = createRuntimeConfig({
    cwd: repo,
    homeDir: home,
    env: {
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      LOCAL_CONTROL_ROOTS: repo,
      ALLOW_AGENTS: "1",
      ALLOW_WRITES: "1",
      ALLOW_SHELL: "1",
      MCP_SERVER_NAME: "ShiftGateHost",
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
          probe: () => ({ engine: "antigravity", installed: true, available: true, running: true, supportsPush: true, foregroundPush: true }),
        },
      ],
    ]),
  });
  const router = createUiRouter({ config, auth, audit, agentHub: hub, homeDir: home, dbPath: "" });
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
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
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  const origin = `http://127.0.0.1:${srv.address().port}`;
  const sessionUrl = `${origin}/remote/chat/${encodeURIComponent(config.state.deviceId)}/antigravity/session/${agSid}`;

  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: secret }),
  });
  assert.equal(loginRes.status, 200);
  const cookiePair = (loginRes.headers.get("set-cookie") || "").split(";", 1)[0];
  assert.ok(cookiePair.includes("="), "Missing session cookie");

  const pyScript = `
import sys
from playwright.sync_api import sync_playwright

origin = sys.argv[1]
session_url = sys.argv[2]
cookie_pair = sys.argv[3]
ck_name, ck_val = cookie_pair.split("=", 1)

def assert_box_same(a, b, label, keys=("width", "height", "x", "y"), tol=1.0):
    assert a is not None and b is not None, f"{label}: missing rect a={a} b={b}"
    for k in keys:
        diff = abs(float(a[k]) - float(b[k]))
        assert diff <= tol, f"{label}: {k} shifted {a[k]:.2f} -> {b[k]:.2f} (diff={diff:.2f} > {tol})"

def safe_box(loc, timeout=3000):
    for _ in range(6):
        loc.wait_for(state="visible", timeout=timeout)
        box = loc.bounding_box()
        if box is not None:
            return box
        loc.page.wait_for_timeout(30)
    return loc.bounding_box()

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

    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    ctx.add_cookies([{"name": ck_name, "value": ck_val, "url": origin + "/"}])
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

    # 1. Portal page language toggle zero shift
    page.goto(origin + "/", wait_until="networkidle")
    portal_lang_0 = page.locator('#js-lang-select').bounding_box()
    for plang in ("en", "ja", "zh", "zh-Hant", "es", "ko", "fr", "de", "pt"):
        page.select_option('#js-lang-select', plang)
        page.wait_for_timeout(40)
        portal_lang_cur = page.locator('#js-lang-select').bounding_box()
        assert_box_same(portal_lang_0, portal_lang_cur, f"portal-lang-btn-on-{plang}", ("width", "height"), tol=0.5)

    # 2. Web Desktop (1440x900) cockpit switches (right pane opens on blank launcher by default)
    page.evaluate("() => { localStorage.setItem('lmcp_ui_lang', 'zh'); localStorage.removeItem('lmcp_ui_right_tab'); localStorage.removeItem('lmcp_ui_right_w'); localStorage.setItem('lmcp_ui_right_open', '1'); }")
    page.goto(session_url, wait_until="networkidle")
    page.wait_for_selector('#wb-launcher-list [data-action="set-right-tab"][data-tab="files"]', timeout=10000)

    # 2.-1 Restrained 2-line left sidebar session rows must stay compact (<= 68px tall) with title & time aligned on row 1
    sidebar_row_geo = page.evaluate("""() => {
        const items = Array.from(document.querySelectorAll('#session-list-region .session-item:not(.room-list-item)'));
        if (!items.length) return null;
        const first = items[0];
        const rect = first.getBoundingClientRect();
        const titleRect = first.querySelector('.session-title')?.getBoundingClientRect();
        const timeRect = first.querySelector('.session-time')?.getBoundingClientRect();
        return {
            count: items.length,
            height: Math.round(rect.height),
            titleTop: titleRect ? Math.round(titleRect.top) : -1,
            timeTop: timeRect ? Math.round(timeRect.top) : -1,
        };
    }""")
    assert sidebar_row_geo and sidebar_row_geo["height"] <= 68, f"Restrained 2-line sidebar session item must stay compact (<=68px): {sidebar_row_geo}"
    assert abs(sidebar_row_geo["titleTop"] - sidebar_row_geo["timeTop"]) <= 4, f"Title and timestamp must share row 1 in restrained sidebar card: {sidebar_row_geo}"

    # 2.0 Blank right-pane launcher must anchor cleanly at top (never sunk to bottom) with zero shift on search/Escape,
    # and adapt to 2-column card grid when right pane is dragged wide (>= 520px).
    launcher_idle_geo = page.evaluate("""() => {
        const head = document.querySelector('#right-pane-region .right-pane-head').getBoundingClientRect();
        const search = document.querySelector('#right-pane-region .wb-launcher-search-wrap').getBoundingClientRect();
        const cards = Array.from(document.querySelectorAll('#wb-launcher-list .wb-launcher-row.is-panel-card')).map(el => el.getBoundingClientRect());
        return {
            headBottom: Math.round(head.bottom),
            search: { top: Math.round(search.top), left: Math.round(search.left), width: Math.round(search.width), bottom: Math.round(search.bottom) },
            cardCount: cards.length,
            firstCardTop: cards[0] ? Math.round(cards[0].top) : 0,
            secondCardTop: cards[1] ? Math.round(cards[1].top) : 0,
        };
    }""")
    assert launcher_idle_geo["cardCount"] == 4, f"Expected 4 launcher panel cards: {launcher_idle_geo}"
    assert 0 <= launcher_idle_geo["search"]["top"] - launcher_idle_geo["headBottom"] <= 36, f"Blank launcher must anchor near top of right pane (not sunk to bottom): {launcher_idle_geo}"
    assert launcher_idle_geo["secondCardTop"] > launcher_idle_geo["firstCardTop"] + 20, f"Default narrow right pane (<520px) should stack cards in 1 column: {launcher_idle_geo}"

    page.locator('#wb-launcher-search').fill("files")
    page.wait_for_timeout(60)
    launcher_search_geo = page.evaluate("""() => {
        const root = document.querySelector('#right-pane-region .wb-launcher');
        const search = document.querySelector('#right-pane-region .wb-launcher-search-wrap').getBoundingClientRect();
        return {
            isSearching: Boolean(root?.classList.contains('is-searching')),
            isBlank: Boolean(root?.classList.contains('is-blank-stage')),
            search: { top: Math.round(search.top), left: Math.round(search.left), width: Math.round(search.width) },
        };
    }""")
    assert launcher_search_geo["isSearching"] and not launcher_search_geo["isBlank"], f"Expected is-searching class when query non-empty: {launcher_search_geo}"
    assert_box_same(launcher_idle_geo["search"], launcher_search_geo["search"], "launcher-search-box-typing", ("top", "left", "width"), tol=2.0)

    page.locator('#wb-launcher-search').press("Escape")
    page.wait_for_timeout(60)
    launcher_esc_geo = page.evaluate("""() => {
        const root = document.querySelector('#right-pane-region .wb-launcher');
        const search = document.querySelector('#right-pane-region .wb-launcher-search-wrap').getBoundingClientRect();
        return {
            val: document.getElementById('wb-launcher-search')?.value || '',
            isSearching: Boolean(root?.classList.contains('is-searching')),
            isBlank: Boolean(root?.classList.contains('is-blank-stage')),
            search: { top: Math.round(search.top), left: Math.round(search.left), width: Math.round(search.width) },
        };
    }""")
    assert launcher_esc_geo["val"] == "" and launcher_esc_geo["isBlank"] and not launcher_esc_geo["isSearching"], f"Escape must clear query and restore is-blank-stage: {launcher_esc_geo}"
    assert_box_same(launcher_idle_geo["search"], launcher_esc_geo["search"], "launcher-search-box-after-escape", ("top", "left", "width"), tol=2.0)

    # Verify wide right pane (>=520px) keeps top alignment and lays out 4 panel cards in a 2x2 grid
    page.evaluate("() => { localStorage.setItem('lmcp_ui_right_w', '680'); }")
    page.reload(wait_until="networkidle")
    page.wait_for_selector('#wb-launcher-list .wb-launcher-row.is-panel-card', timeout=10000)
    launcher_wide_geo = page.evaluate("""() => {
        const head = document.querySelector('#right-pane-region .right-pane-head').getBoundingClientRect();
        const search = document.querySelector('#right-pane-region .wb-launcher-search-wrap').getBoundingClientRect();
        const cards = Array.from(document.querySelectorAll('#wb-launcher-list .wb-launcher-row.is-panel-card')).map(el => el.getBoundingClientRect());
        return {
            headBottom: Math.round(head.bottom),
            searchTop: Math.round(search.top),
            paneW: Math.round(document.getElementById('right-pane-region').getBoundingClientRect().width),
            cards: cards.map(r => ({ top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width) })),
        };
    }""")
    assert launcher_wide_geo["paneW"] >= 560, f"Expected wide right pane: {launcher_wide_geo}"
    assert 0 <= launcher_wide_geo["searchTop"] - launcher_wide_geo["headBottom"] <= 36, f"Wide right pane launcher must stay top-anchored: {launcher_wide_geo}"
    assert abs(launcher_wide_geo["cards"][0]["top"] - launcher_wide_geo["cards"][1]["top"]) <= 2 and launcher_wide_geo["cards"][1]["left"] > launcher_wide_geo["cards"][0]["left"] + 120, f"Wide right pane (>=520px) should render 2-column card grid: {launcher_wide_geo}"
    assert launcher_wide_geo["cards"][2]["top"] > launcher_wide_geo["cards"][0]["top"] + 20, f"Expected 2nd row for cards 3-4: {launcher_wide_geo}"
    page.evaluate("() => { localStorage.removeItem('lmcp_ui_right_w'); }")
    page.reload(wait_until="networkidle")
    page.wait_for_selector('#wb-launcher-list [data-action="set-right-tab"][data-tab="files"]', timeout=10000)

    page.click('#wb-launcher-list [data-action="set-right-tab"][data-tab="files"]')
    page.wait_for_selector('#right-pane-region .right-tab-btn', timeout=10000)

    # 2a. Right-pane tabs (open diff & shell via + Launcher, then switch files <-> diff <-> shell with zero width/height shift)
    for open_tab in ("diff", "shell"):
        page.click('#right-pane-region [data-action="open-right-launcher"]')
        page.wait_for_selector(f'#wb-launcher-list [data-action="set-right-tab"][data-tab="{open_tab}"]', timeout=5000)
        page.click(f'#wb-launcher-list [data-action="set-right-tab"][data-tab="{open_tab}"]')
        page.wait_for_timeout(40)
    page.click('#right-pane-region .right-tabs [data-action="set-right-tab"][data-tab="files"]')
    page.wait_for_timeout(40)
    right_0 = page.evaluate("""() => ({
        pane: document.getElementById('right-pane-region').getBoundingClientRect(),
        head: document.querySelector('#right-pane-region .right-pane-head').getBoundingClientRect(),
        tabs: Array.from(document.querySelectorAll('#right-pane-region .right-tab-btn')).map(b => b.getBoundingClientRect()),
    })""")
    for tab in ("diff", "shell", "files"):
        page.click(f'#right-pane-region .right-tabs [data-action="set-right-tab"][data-tab="{tab}"]')
        page.wait_for_timeout(60)
        right_cur = page.evaluate("""() => ({
            pane: document.getElementById('right-pane-region').getBoundingClientRect(),
            head: document.querySelector('#right-pane-region .right-pane-head').getBoundingClientRect(),
            tabs: Array.from(document.querySelectorAll('#right-pane-region .right-tab-btn')).map(b => b.getBoundingClientRect()),
        })""")
        assert_box_same(right_0["pane"], right_cur["pane"], f"web-right-pane-{tab}")
        assert_box_same(right_0["head"], right_cur["head"], f"web-right-head-{tab}")
        for idx in range(len(right_0["tabs"])):
            assert_box_same(right_0["tabs"][idx], right_cur["tabs"][idx], f"web-right-tab-{idx}-on-{tab}")

    # 2b. Desktop 4-tab Left Rail zero shift
    rail_0 = page.evaluate("""() => ({
        rail: document.getElementById('desktop-left-rail').getBoundingClientRect(),
        detail: document.getElementById('detail-pane-region').getBoundingClientRect(),
        tabs: Array.from(document.querySelectorAll('#desktop-left-rail .desktop-rail-tab')).map(b => b.getBoundingClientRect()),
    })""")
    assert len(rail_0["tabs"]) == 4, f"Expected 4 desktop left rail tabs, got {len(rail_0['tabs'])}"
    for mtab in ("connect", "contacts", "me", "messages"):
        page.click(f'#desktop-left-rail .desktop-rail-tab[data-mobile-tab="{mtab}"]')
        page.wait_for_timeout(60)
        rail_cur = page.evaluate("""() => ({
            rail: document.getElementById('desktop-left-rail').getBoundingClientRect(),
            detail: document.getElementById('detail-pane-region').getBoundingClientRect(),
            tabs: Array.from(document.querySelectorAll('#desktop-left-rail .desktop-rail-tab')).map(b => b.getBoundingClientRect()),
        })""")
        assert_box_same(rail_0["rail"], rail_cur["rail"], f"web-left-rail-{mtab}")
        assert_box_same(rail_0["detail"], rail_cur["detail"], f"web-detail-pane-{mtab}", ("x", "width"))
        for idx in range(len(rail_0["tabs"])):
            assert_box_same(rail_0["tabs"][idx], rail_cur["tabs"][idx], f"web-rail-tab-{idx}-on-{mtab}")

    # 2c. Room scope strip (all <-> groups <-> direct) zero #session-list-region Y shift
    scope_0 = page.evaluate("""() => ({
        strip: document.getElementById('room-scope-strip').getBoundingClientRect(),
        list: document.getElementById('session-list-region').getBoundingClientRect(),
        btns: Array.from(document.querySelectorAll('.room-scope-btn')).map(b => b.getBoundingClientRect()),
    })""")
    for sc in ("groups", "direct", "all"):
        page.click(f'.room-scope-btn[data-scope="{sc}"]')
        page.wait_for_timeout(50)
        scope_cur = page.evaluate("""() => ({
            strip: document.getElementById('room-scope-strip').getBoundingClientRect(),
            list: document.getElementById('session-list-region').getBoundingClientRect(),
            btns: Array.from(document.querySelectorAll('.room-scope-btn')).map(b => b.getBoundingClientRect()),
        })""")
        assert_box_same(scope_0["strip"], scope_cur["strip"], f"web-scope-strip-{sc}")
        assert_box_same(scope_0["list"], scope_cur["list"], f"web-session-list-{sc}", ("y", "width"))
        for idx in range(len(scope_0["btns"])):
            assert_box_same(scope_0["btns"][idx], scope_cur["btns"][idx], f"web-scope-btn-{idx}-on-{sc}")

    # 2d. RTT popover & Probe button locked width + zero timeline teardown + real hit-test visibility
    page.evaluate("() => { window.__tlBeforeRttShift = document.getElementById('timeline-region'); }")
    page.click('.desktop-only-rtt [data-action="toggle-rtt-popover"]')
    page.wait_for_selector('#rtt-popover .rtt-popover-probe-btn', timeout=3000)
    rtt_0 = page.evaluate("""() => {
        const pop = document.getElementById('rtt-popover');
        const btn = pop.querySelector('.rtt-popover-probe-btn');
        const br = btn.getBoundingClientRect();
        const hitBtn = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
        return {
            pop: pop.getBoundingClientRect(),
            btn: br,
            tlPreserved: document.getElementById('timeline-region') === window.__tlBeforeRttShift,
            hitBtnInside: Boolean(hitBtn && pop.contains(hitBtn)),
        };
    }""")
    assert rtt_0["tlPreserved"], "RTT popover open must not replace #timeline-region"
    assert rtt_0["hitBtnInside"], "RTT popover probe button must be unclipped and hit-testable"
    page.click('#rtt-popover .rtt-popover-probe-btn')
    page.wait_for_timeout(30)
    rtt_during = page.evaluate("""() => ({
        pop: document.getElementById('rtt-popover').getBoundingClientRect(),
        btn: document.querySelector('#rtt-popover .rtt-popover-probe-btn').getBoundingClientRect(),
        tlPreserved: document.getElementById('timeline-region') === window.__tlBeforeRttShift,
    })""")
    assert rtt_during["tlPreserved"], "RTT probe must not replace #timeline-region"
    assert_box_same(rtt_0["pop"], rtt_during["pop"], "web-rtt-popover-probe-during", ("width",))
    assert_box_same(rtt_0["btn"], rtt_during["btn"], "web-rtt-probe-btn-during", ("width", "height"))
    page.wait_for_timeout(220)
    page.click('.desktop-only-rtt [data-action="toggle-rtt-popover"]')
    assert page.evaluate("() => !document.getElementById('rtt-popover') && document.getElementById('timeline-region') === window.__tlBeforeRttShift"), "RTT popover close must not replace #timeline-region"

    # 2e. Inline draft session composer locked box across bottom engine/model combobox switches
    page.click('.topbar-actions [data-action="open-create"]')
    page.wait_for_selector('.draft-session-stage', timeout=5000)
    cm_0 = safe_box(page.locator('#composer-form'))
    if page.locator('[data-combo="draft-engine"]').count() > 0:
        page.click('[data-combo="draft-engine"]')
        page.wait_for_timeout(60)
        cm_1 = safe_box(page.locator('#composer-form'))
        assert_box_same(cm_0, cm_1, "web-draft-composer-engine-toggle")
        page.click('[data-combo="draft-engine"]')
        page.wait_for_timeout(40)
    if page.locator('[data-combo="composer-model"]').count() > 0:
        page.click('[data-combo="composer-model"]')
        page.wait_for_timeout(60)
        cm_2 = safe_box(page.locator('#composer-form'))
        assert_box_same(cm_0, cm_2, "web-draft-composer-model-toggle")
        page.click('[data-combo="composer-model"]')
        page.wait_for_timeout(40)
    page.click('.session-item[data-action="select-session"]')

    # 2f. Perms modal locked height & lang/theme segmented tabs zero jump (launched from Me settings panel)
    page.click('#desktop-left-rail .desktop-rail-tab[data-mobile-tab="me"]')
    page.wait_for_selector('.tg-settings-row[data-action="open-perms"]', timeout=5000)
    page.click('.tg-settings-row[data-action="open-perms"]')
    page.wait_for_selector('.perms-modal-card', timeout=5000)
    pm_0 = page.locator('.perms-modal-card').bounding_box()
    lseg_0 = page.locator('.lang-seg').first.bounding_box()
    tseg_0 = page.locator('.lang-seg').nth(1).bounding_box()
    for lcode in ("en", "ja", "zh", "zh-Hant", "es", "ko", "fr", "de", "pt"):
        page.select_option('.lang-select[data-action="set-lang-select"]', lcode)
        page.wait_for_timeout(50)
        pm_cur = page.locator('.perms-modal-card').bounding_box()
        lseg_cur = page.locator('.lang-seg').first.bounding_box()
        tseg_cur = page.locator('.lang-seg').nth(1).bounding_box()
        assert_box_same(pm_0, pm_cur, f"web-perms-modal-lang-{lcode}")
        assert_box_same(lseg_0, lseg_cur, f"web-perms-lang-seg-{lcode}", ("height",))
        assert_box_same(tseg_0, tseg_cur, f"web-perms-theme-seg-{lcode}", ("height",))
    page.select_option('.lang-select[data-action="set-lang-select"]', "zh")
    page.wait_for_timeout(50)
    pm_th_0 = page.locator('.perms-modal-card').bounding_box()
    tseg_th_0 = page.locator('.lang-seg').nth(1).bounding_box()
    for th in ("light", "dark"):
        th_btn = page.locator(f'.lang-seg-btn[data-theme="{th}"]')
        if th_btn.count() > 0:
            th_btn.click()
            page.wait_for_timeout(40)
            pm_th = page.locator('.perms-modal-card').bounding_box()
            tseg_th = page.locator('.lang-seg').nth(1).bounding_box()
            assert_box_same(pm_th_0, pm_th, f"web-perms-modal-theme-{th}")
            assert_box_same(tseg_th_0, tseg_th, f"web-perms-theme-seg-on-{th}")
    page.click('.modal-head [data-action="close-modals"]')

    # 2g. Quota modal locked height & Refresh button width (launched from Settings -> Session & Collab)
    page.wait_for_selector('.tg-settings-row[data-action="me-open-subview"][data-me-subview="policy"]', timeout=5000)
    page.click('.tg-settings-row[data-action="me-open-subview"][data-me-subview="policy"]')
    page.wait_for_selector('.tg-settings-row[data-action="open-quota"]', timeout=5000)
    page.click('.tg-settings-row[data-action="open-quota"]')
    page.wait_for_selector('.quota-modal-card .quota-refresh-btn', timeout=5000)
    qm_0 = safe_box(page.locator('.quota-modal-card'))
    qb_0 = safe_box(page.locator('.quota-refresh-btn'))
    page.click('.quota-refresh-btn')
    page.wait_for_timeout(30)
    qm_cur = safe_box(page.locator('.quota-modal-card'))
    qb_cur = safe_box(page.locator('.quota-refresh-btn'))
    assert_box_same(qm_0, qm_cur, "web-quota-modal-refresh")
    assert_box_same(qb_0, qb_cur, "web-quota-refresh-btn", ("width", "height"))
    page.wait_for_timeout(200)
    page.click('.modal-head [data-action="close-modals"]')
    page.click('#desktop-left-rail .desktop-rail-tab[data-mobile-tab="messages"]')
    page.wait_for_timeout(60)

    # 3. Mobile 375x812: 3-tab bottom nav zero shift, topbar menu Probe width locked, bottom-sheet modals zero shift
    page.set_viewport_size({"width": 375, "height": 812})
    page.wait_for_timeout(150)
    if page.evaluate("() => document.getElementById('cockpit-body')?.classList.contains('right-panel-open')"):
        page.click('#right-pane-region [data-action="toggle-right-panel"]')
        page.wait_for_timeout(200)
    if page.locator('#detail-header-region [data-action="back-list"]').is_visible():
        page.click('#detail-header-region [data-action="back-list"]')
        page.wait_for_timeout(100)

    mob_0 = page.evaluate("""() => ({
        nav: document.getElementById('mobile-bottom-nav').getBoundingClientRect(),
        tabs: Array.from(document.querySelectorAll('#mobile-bottom-nav .mobile-bottom-tab')).map(b => b.getBoundingClientRect()),
        shell: document.getElementById('cockpit-shell').getBoundingClientRect(),
    })""")
    assert len(mob_0["tabs"]) == 4, f"Expected 4 mobile bottom tabs, got {len(mob_0['tabs'])}"
    for mtab in ("connect", "contacts", "me", "messages"):
        page.click(f'#mobile-bottom-nav .mobile-bottom-tab[data-mobile-tab="{mtab}"]')
        page.wait_for_timeout(60)
        overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
        assert overflow <= 1, f"mobile 375x812 tab {mtab} overflow={overflow}"
        mob_cur = page.evaluate("""() => ({
            nav: document.getElementById('mobile-bottom-nav').getBoundingClientRect(),
            tabs: Array.from(document.querySelectorAll('#mobile-bottom-nav .mobile-bottom-tab')).map(b => b.getBoundingClientRect()),
            shell: document.getElementById('cockpit-shell').getBoundingClientRect(),
        })""")
        assert_box_same(mob_0["nav"], mob_cur["nav"], f"mobile-bottom-nav-{mtab}")
        assert_box_same(mob_0["shell"], mob_cur["shell"], f"mobile-shell-{mtab}")
        for idx in range(len(mob_0["tabs"])):
            assert_box_same(mob_0["tabs"][idx], mob_cur["tabs"][idx], f"mobile-bottom-tab-{idx}-on-{mtab}")

    # Mobile Me -> General -> Network Probe button fixed width + Me -> Perms bottom sheet zero shift
    page.click('#mobile-bottom-nav .mobile-bottom-tab[data-mobile-tab="me"]')
    page.wait_for_selector('[data-action="me-open-subview"][data-me-subview="general"]', timeout=3000)
    page.click('[data-action="me-open-subview"][data-me-subview="general"]')
    page.wait_for_selector('[data-action="me-open-subview"][data-me-subview="network"]', timeout=3000)
    page.click('[data-action="me-open-subview"][data-me-subview="network"]')
    page.wait_for_selector('[data-net-card="me-network"] [data-action="probe-link-rtt"]', timeout=3000)
    mprobe_0 = page.locator('[data-net-card="me-network"] [data-action="probe-link-rtt"]').bounding_box()
    page.click('[data-net-card="me-network"] [data-action="probe-link-rtt"]')
    page.wait_for_timeout(30)
    mprobe_1 = page.locator('[data-net-card="me-network"] [data-action="probe-link-rtt"]').bounding_box()
    assert_box_same(mprobe_0, mprobe_1, "mobile-me-network-probe-btn", ("width", "height"))

    # Mobile Perms Modal bottom sheet lang switch zero height/width jump
    page.click('[data-action="me-subview-back"]')
    page.wait_for_selector('[data-tab-panel="me"][data-me-subview="general"]', timeout=3000)
    page.click('[data-action="me-subview-back"]')
    page.wait_for_selector('[data-tab-panel="me"] [data-action="open-perms"]', timeout=3000)
    page.click('[data-tab-panel="me"] [data-action="open-perms"]')
    page.wait_for_selector('.perms-modal-card', timeout=5000)
    mpm_0 = page.locator('.perms-modal-card').bounding_box()
    for lcode in ("en", "ja", "zh", "zh-Hant", "es", "ko", "fr", "de", "pt"):
        page.select_option('.lang-select[data-action="set-lang-select"]', lcode)
        page.wait_for_timeout(50)
        mpm_cur = page.locator('.perms-modal-card').bounding_box()
        assert_box_same(mpm_0, mpm_cur, f"mobile-perms-modal-lang-{lcode}")
    page.click('.modal-head [data-action="close-modals"]')

    assert len(errors) == 0, f"Web/Mobile zero layout shift console/page errors: {errors}"
    browser.close()
    print("WEB_MOBILE_ZERO_LAYOUT_SHIFT_OK")
`;

  const pyFile = path.join(tmpRoot, "layout_gate.py");
  writeFileSync(pyFile, pyScript, "utf8");
  const pyRes = await runPythonAsync(pyBin, [pyFile, origin, sessionUrl, cookiePair], 90000);
  if (String(pyRes.stdout || "").includes("NO_BROWSER")) {
    t.skip("Playwright Chromium/Edge/Chrome browser binary is unavailable in this environment");
    return;
  }
  assert.equal(pyRes.status, 0, `Web/Mobile zero-layout-shift Playwright gate failed:\nSTDOUT:\n${pyRes.stdout}\nSTDERR:\n${pyRes.stderr}`);
  assert.ok(String(pyRes.stdout || "").includes("WEB_MOBILE_ZERO_LAYOUT_SHIFT_OK"));
});

test("Running send mode (steer vs queue) and queue-banner Steer Now UI pass Playwright E2E and narrow-screen layout gate", async (t) => {
  const pyBin = resolvePythonPlaywrightBin();
  if (!pyBin) {
    t.skip("Python playwright package is unavailable in this environment");
    return;
  }

  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-ui-steer-gate-"));
  const home = path.join(tmpRoot, "home");
  const repo = path.join(tmpRoot, "repo");
  const agSid = "ffff1111-2222-4333-8444-aaaaaaaaaaaa";
  const agLogs = path.join(home, ".gemini", "antigravity", "brain", agSid, ".system_generated", "logs");
  mkdirSync(agLogs, { recursive: true });
  mkdirSync(repo, { recursive: true });
  writeFileSync(
    path.join(agLogs, "transcript.jsonl"),
    [
      JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: "Run long build" }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        status: "RUNNING",
        content: "Executing read_file...",
        tool_calls: [{ id: "tc_run_1", name: "read_file", status: "RUNNING", args: { Path: "README.md" } }],
      }),
    ].join("\n") + "\n",
    "utf8"
  );

  const secret = "steer-gate-secret-2026";
  const steeredPrompts = [];
  const config = createRuntimeConfig({
    cwd: repo,
    homeDir: home,
    env: {
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      LOCAL_CONTROL_ROOTS: repo,
      ALLOW_AGENTS: "1",
      ALLOW_WRITES: "1",
      ALLOW_SHELL: "1",
      MCP_SERVER_NAME: "SteerGateHost",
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
            foregroundPush: true,
            queueSupported: true,
            steerSupported: true,
            transport: "agentapi",
          }),
          getLiveInteraction: async () => ({
            sessionId: agSid,
            trajectoryId: "traj-steer-gate",
            runStatus: "CASCADE_RUN_STATUS_RUNNING",
            running: true,
            waiting: false,
            stepIndex: -1,
            pendingPermission: null,
            pendingQuestion: null,
          }),
          getSessionStatus: async () => ({ status: "busy", busy: true, waiting: false }),
          steer: async ({ message }) => {
            steeredPrompts.push(message);
            return { delivered: true, steered: true, steerStrategy: "agentapi_inject", transport: "agentapi" };
          },
          pushMessage: async ({ message }) => ({ delivered: true, transport: "agentapi", message }),
        },
      ],
    ]),
  });
  const router = createUiRouter({ config, auth, audit, agentHub: hub, homeDir: home, dbPath: "" });
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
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
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  const origin = `http://127.0.0.1:${srv.address().port}`;
  const sessionUrl = `${origin}/remote/chat/${encodeURIComponent(config.state.deviceId)}/antigravity/session/${agSid}`;

  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: secret }),
  });
  assert.equal(loginRes.status, 200);
  const cookiePair = (loginRes.headers.get("set-cookie") || "").split(";", 1)[0];
  assert.ok(cookiePair.includes("="));

  const pyScript = `
import sys
from playwright.sync_api import sync_playwright

origin = sys.argv[1]
session_url = sys.argv[2]
cookie_pair = sys.argv[3]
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

    def inspect_layout(page, label):
        res = page.evaluate("""() => {
            const overflow = document.documentElement.scrollWidth - window.innerWidth;
            const smallFonts = [];
            for (const el of document.querySelectorAll('*')) {
                const st = getComputedStyle(el);
                if (st.display === 'none' || st.visibility === 'hidden') continue;
                const r = el.getBoundingClientRect();
                if (r.width <= 0 || r.height <= 0) continue;
                const hasDirectText = Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim().length > 0);
                if (hasDirectText) {
                    const fs = parseFloat(st.fontSize);
                    if (fs < 12.9) smallFonts.push([el.tagName, el.className, fs, el.textContent.trim().slice(0, 30)]);
                }
            }
            return { overflow, smallFonts };
        }""")
        assert res["overflow"] <= 1, f"{label}: overflow={res['overflow']}"
        assert len(res["smallFonts"]) == 0, f"{label}: sub-13px fonts={res['smallFonts'][:5]}"

    ctx = browser.new_context(viewport={"width": 390, "height": 844})
    ctx.add_cookies([{"name": ck_name, "value": ck_val, "url": origin + "/"}])
    ctx.add_init_script("try{localStorage.setItem('lmcp_ui_lang', 'zh');}catch{}")
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

    page.goto(session_url, wait_until="networkidle")
    page.wait_for_selector('#composer-input', timeout=10000)

    # 1. Default mode is steer -> live placeholder + mode hint + live send WITHOUT queue banner
    ph1 = page.get_attribute('#composer-input', 'placeholder') or ''
    assert '实时追加引导' in ph1, f"Expected steer placeholder, got {ph1!r}"
    page.fill('#composer-input', 'Live steer check')
    hint1 = page.locator('.composer-mode-hint').inner_text()
    assert '实时追加引导' in hint1, f"Expected steer mode hint, got {hint1!r}"
    page.click('.composer-send-btn')
    page.wait_for_function("() => Array.from(document.querySelectorAll('#timeline-region .turn-user')).some(el => el.textContent.includes('Live steer check'))", timeout=5000)
    assert page.locator('.queue-banner').count() == 0, "Steer send must NOT fall into queue banner"

    # 2. Switch runningSendMode to 'queue' via Mobile Settings -> Collab & Runtime (policy) subview
    page.click('#detail-header-region [data-action="back-list"]')
    page.wait_for_selector('#mobile-bottom-nav .mobile-bottom-tab[data-mobile-tab="me"]', timeout=5000)
    page.click('#mobile-bottom-nav .mobile-bottom-tab[data-mobile-tab="me"]')
    page.wait_for_selector('[data-tab-panel="me"] [data-action="me-open-subview"][data-me-subview="policy"]', timeout=5000)
    me_root = page.evaluate("""() => ({
        hasProfileCard: Boolean(document.querySelector('[data-tab-panel="me"] .tg-me-profile')),
        hasRootSeg: Boolean(document.querySelector('[data-tab-panel="me"] .me-send-mode-seg')),
        text: document.querySelector('[data-tab-panel="me"]')?.textContent || '',
    })""")
    assert not me_root["hasProfileCard"], f"Mobile Settings root must omit redundant .tg-me-profile card: {me_root}"
    assert not me_root["hasRootSeg"], f"Runtime segmented controls belong in policy subview, not Settings root: {me_root}"
    for jargon in ("POLICY_ACK", "POLICY.md", "远程空闲关闭"):
        assert jargon not in me_root["text"], f"Cryptic jargon {jargon!r} leaked into Mobile Settings root: {me_root['text']}"
    page.click('[data-tab-panel="me"] [data-action="me-open-subview"][data-me-subview="policy"]')
    page.wait_for_selector('.me-send-mode-seg [data-action="set-running-send-mode"][data-mode="queue"]', timeout=5000)
    for vw in (320, 390):
        page.set_viewport_size({"width": vw, "height": 844})
        page.wait_for_timeout(40)
        inspect_layout(page, f"me-tab-send-mode-{vw}")
        seg_geom = page.evaluate("""() => {
            const sendSeg = document.querySelector('.me-send-mode-seg');
            const idleSeg = document.querySelector('.me-idle-stop-seg');
            const sr = sendSeg?.getBoundingClientRect();
            const ir = idleSeg?.getBoundingClientRect();
            const sendBtns = Array.from(sendSeg?.querySelectorAll('.lang-seg-btn') || []).map(b => b.getBoundingClientRect().width);
            const idleBtns = Array.from(idleSeg?.querySelectorAll('.lang-seg-btn') || []).map(b => b.getBoundingClientRect().width);
            return {
                sendW: sr?.width || 0, sendH: sr?.height || 0,
                idleW: ir?.width || 0, idleH: ir?.height || 0,
                sendBtns, idleBtns,
            };
        }""")
        assert abs(seg_geom["sendW"] - seg_geom["idleW"]) <= 1.0, f"vw={vw}: segmented bars must have identical width: {seg_geom}"
        assert abs(seg_geom["sendH"] - 36) <= 1.0 and abs(seg_geom["idleH"] - 36) <= 1.0, f"vw={vw}: segmented bars must be 36px tall: {seg_geom}"
        assert len(seg_geom["sendBtns"]) == 2 and max(seg_geom["sendBtns"]) - min(seg_geom["sendBtns"]) <= 1.5, f"vw={vw}: 2-col cells unequal: {seg_geom}"
        assert len(seg_geom["idleBtns"]) == 4 and max(seg_geom["idleBtns"]) - min(seg_geom["idleBtns"]) <= 1.5, f"vw={vw}: 4-col cells unequal: {seg_geom}"
    page.click('.me-send-mode-seg [data-action="set-running-send-mode"][data-mode="queue"]')
    page.wait_for_timeout(120)

    # 3. Back to running Antigravity session: now placeholder shows queue, sending creates .queue-banner with BOTH Steer Now + Clear Queue
    page.set_viewport_size({"width": 390, "height": 844})
    page.goto(session_url, wait_until="networkidle")
    page.wait_for_selector('#composer-input', timeout=10000)
    ph2 = page.get_attribute('#composer-input', 'placeholder') or ''
    assert '自动发送' in ph2 or '排队' in ph2, f"Expected queue placeholder, got {ph2!r}"
    page.fill('#composer-input', 'Queued item to steer')
    page.click('.composer-send-btn')
    page.wait_for_selector('.queue-banner .queue-banner-steer', timeout=5000)
    assert page.locator('.queue-banner .queue-banner-clear').count() == 1

    # Check 3-locale narrow screen (320px, 390px) & desktop (1440px) layout on dual-button .queue-banner
    for lcode in ('zh', 'en', 'ja'):
        page.evaluate("(l) => localStorage.setItem('lmcp_ui_lang', l)", lcode)
        page.reload(wait_until="networkidle")
        page.wait_for_selector('.queue-banner .queue-banner-steer', timeout=10000)
        for vw, vh in ((320, 640), (390, 844), (1440, 900)):
            page.set_viewport_size({"width": vw, "height": vh})
            page.wait_for_timeout(40)
            inspect_layout(page, f"queue-banner-{lcode}-{vw}x{vh}")
            btns = page.evaluate("""() => {
                const grab = (sel) => {
                    const el = document.querySelector(sel);
                    if (!el) return null;
                    const r = el.getBoundingClientRect();
                    return { w: r.width, h: r.height, clipped: el.scrollWidth > el.clientWidth + 1 };
                };
                return {
                    steer: grab('.queue-banner .queue-banner-steer'),
                    clear: grab('.queue-banner .queue-banner-clear'),
                };
            }""")
            assert btns["steer"] and btns["clear"], f"{lcode} {vw}: missing queue banner buttons"
            assert not btns["steer"]["clipped"] and not btns["clear"]["clipped"], f"{lcode} {vw}: clipped {btns}"

    # 4. Click 'Steer Now' -> atomically pops queued item, steers live, removes .queue-banner
    page.click('.queue-banner .queue-banner-steer')
    page.wait_for_function("() => document.querySelectorAll('.queue-banner').length === 0", timeout=5000)
    page.wait_for_function("() => Array.from(document.querySelectorAll('#timeline-region .turn-user')).some(el => el.textContent.includes('Queued item to steer'))", timeout=5000)

    assert len(errors) == 0, f"Steer/queue gate browser errors: {errors}"
    browser.close()
    print("PLAYWRIGHT_STEER_QUEUE_GATE_OK")
`;

  const pyFile = path.join(tmpRoot, "layout_gate.py");
  writeFileSync(pyFile, pyScript, "utf8");
  const pyRes = await runPythonAsync(pyBin, [pyFile, origin, sessionUrl, cookiePair], 90000);
  if (String(pyRes.stdout || "").includes("NO_BROWSER")) {
    t.skip("Playwright Chromium/Edge/Chrome browser binary is unavailable in this environment");
    return;
  }
  assert.equal(pyRes.status, 0, `Playwright steer/queue gate failed:\nSTDOUT:\n${pyRes.stdout}\nSTDERR:\n${pyRes.stderr}`);
  assert.ok(String(pyRes.stdout || "").includes("PLAYWRIGHT_STEER_QUEUE_GATE_OK"));
  assert.ok(steeredPrompts.includes("Live steer check"), `Expected live steer call, got ${JSON.stringify(steeredPrompts)}`);
  assert.ok(steeredPrompts.includes("Queued item to steer"), `Expected queue-to-steer call, got ${JSON.stringify(steeredPrompts)}`);
});

