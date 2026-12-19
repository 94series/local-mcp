#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { commitSingleSnapshotOnAssets } from "./update-wechat-group-qr.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(REPO_ROOT, "desktop", "renderer-dist");

const MIME_MAP = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(String(req.url || "/").split("?")[0]);
      const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
      const filePath = path.resolve(rootDir, rel);
      if (!filePath.startsWith(path.resolve(rootDir)) || !existsSync(filePath) || !statSync(filePath).isFile()) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME_MAP[ext] || "application/octet-stream" });
      createReadStream(filePath).pipe(res);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

function recordAllViaPythonPlaywright(baseUrl, outDir) {
  const pyScript = String.raw`
import io, json, math, os, sys, time
from PIL import Image, ImageDraw, ImageFilter
from playwright.sync_api import sync_playwright

base_url = sys.argv[1]
out_dir = sys.argv[2]
os.makedirs(out_dir, exist_ok=True)

MOCK_INIT = """
(() => {
  const lang = window.__DEMO_LANG || 'zh';
  const listeners = [];
  let suppressAutoCopyOnce = false;

  let state = {
    platform: 'win32',
    dataDir: 'C:\\\\Users\\\\demo\\\\AppData\\\\Roaming\\\\local-mcp',
    phase: 'idle',
    phaseDetail: '',
    errorMessage: '',
    connectedAt: null,
    activeProvider: 'cloudflare_quick',
    publicOrigin: '',
    connectorUrl: '',
    connectorUrlMasked: '',
    webUiUrl: '',
    webUiUrlMasked: '',
    allowedRoots: ['C:\\\\Projects\\\\workspace', 'C:\\\\Projects\\\\docs'],
    permissions: {
      ALLOW_WRITES: true,
      ALLOW_SHELL: true,
      ALLOW_SCREENSHOT: true,
      ALLOW_OPEN: true,
      ALLOW_GUI: true,
      ALLOW_AGENTS: true
    },
    communityPrompt: { shouldShow: false, totalToolCalls: 12 },
    updateInfo: { currentVersion: '0.2.11', hasUpdate: false },
    settings: {
      language: lang,
      theme: 'dark',
      connectionMode: 'tunnel',
      tunnelProvider: 'auto',
      cfAuthAuthorized: false,
      cfAuthZoneName: '',
      cfAuthPrefix: '',
      cfAuthHostname: '',
      defaultCfAuthPrefix: 'mcp-pc',
      frpServerAddr: 'frp.example.com',
      frpServerPort: 7000,
      frpProxyType: 'http',
      frpCustomDomain: 'mcp.example.com',
      frpPublicUrl: 'https://mcp.example.com',
      frpConfigured: false,
      frpBinaryReady: true,
      autoConnect: false,
      autoUpdate: true,
      launchAtStartup: false,
      silentStartup: false,
      lightweightModeOnClose: true,
      rotateKeyEachSession: false,
      onboardingDismissed: true,
      copySecurityAcked: true,
      trayLightweightNotified: true,
      customSecretKey: 'demo-secret-key-8f92a1c4',
      deviceName: 'Studio-PC',
      defaultDeviceName: 'Studio-PC',
      guideSourceMode: 'auto',
      pinnedSkills: ['localmcp-mesh']
    }
  };

  let skillsList = [
    { name: 'localmcp-mesh', description: 'Cross-session local AI agent orchestration', source: 'shared', exposed: true, pinned: true, path: '~/.agents/skills/localmcp-mesh' },
    { name: 'localmcp-calendar', description: 'Native calendar events and reminders', source: 'shared', exposed: true, pinned: false, path: '~/.agents/skills/localmcp-calendar' },
    { name: 'ui-frontend', description: 'Frontend design systems and motion craft', source: 'shared', exposed: true, pinned: false, path: '~/.agents/skills/ui-frontend' },
    { name: 'web-perf', description: 'Core Web Vitals and LCP optimization', source: 'shared', exposed: true, pinned: false, path: '~/.agents/skills/web-perf' }
  ];

  const buildLibrary = () => ({
    autoInjectMesh: true,
    activeDirectory: { id: 'agents', label: 'Agents', path: '~/.agents/skills' },
    directories: [
      { id: 'agents', label: 'Agents', path: '~/.agents/skills', skillCount: skillsList.length, skills: skillsList },
      { id: 'codex', label: 'Codex', path: '~/.codex/skills', skillCount: skillsList.length, skills: skillsList }
    ],
    catalogRows: [
      {
        id: 'agents',
        label: 'Agents',
        engine: 'codex',
        executable: 'codex',
        installedProgram: true,
        hasMesh: true,
        isPrimary: true,
        status: 'primary',
        skillDir: '~/.agents/skills',
        openTargetPath: '~/.agents/skills',
        skillCount: skillsList.length,
        sessionEnabled: true,
        dirSkills: skillsList
      }
    ],
    skills: skillsList,
    skillPacks: []
  });

  let guideData = {
    content: '- Keep responses concise and direct.\\n- Move deleted files to Recycle Bin.',
    preview: {
      instructions: '- Keep responses concise and direct.\\n- Move deleted files to Recycle Bin.',
      length: 420,
      totalChars: 420,
      guideSources: {
        mode: 'auto',
        activeFile: { id: 'codex', label: 'AGENTS.md', sharedLabels: ['AGENTS.md'], fileName: 'AGENTS.md', path: '~/.codex/AGENTS.md', charCount: 340 },
        files: [{ id: 'codex', label: 'AGENTS.md', sharedLabels: ['AGENTS.md'], fileName: 'AGENTS.md', path: '~/.codex/AGENTS.md', charCount: 340 }],
        missing: []
      }
    }
  };

  const emit = () => {
    const snap = JSON.parse(JSON.stringify(state));
    listeners.forEach((fn) => fn(snap));
  };

  window.mcpDesktop = {
    platform: 'win32',
    onState: (fn) => {
      listeners.push(fn);
      setTimeout(() => fn(JSON.parse(JSON.stringify(state))), 0);
      return () => {};
    },
    onAuditEvent: () => () => {},
    onLogLine: () => () => {},
    onUsage: () => () => {},
    invoke: async (channel, payload = {}) => {
      if (channel === 'getState') return JSON.parse(JSON.stringify(state));
      if (channel === 'startSession') {
        suppressAutoCopyOnce = true;
        state.phase = 'connected';
        state.connectedAt = new Date(Date.now() - 8000).toISOString();
        state.publicOrigin = 'https://7f9a.trycloudflare.com';
        state.connectorUrl = 'https://7f9a.trycloudflare.com/mcp?secret-key=demo-secret';
        state.connectorUrlMasked = 'https://7f9a.trycloudflare.com/mcp?secret-key=••••••••';
        state.webUiUrl = 'https://7f9a.trycloudflare.com/remote/chat';
        state.webUiUrlMasked = 'https://7f9a.trycloudflare.com/remote/chat';
        emit();
        return JSON.parse(JSON.stringify(state));
      }
      if (channel === 'copyConnectorUrl') {
        if (suppressAutoCopyOnce) {
          suppressAutoCopyOnce = false;
          throw new Error('suppress_auto_copy_toast');
        }
        return { ok: true };
      }
      if (channel === 'stopSession') {
        state.phase = 'idle';
        state.connectedAt = null;
        emit();
        return JSON.parse(JSON.stringify(state));
      }
      if (channel === 'updateDesktopSettings') {
        Object.assign(state.settings, payload || {});
        if (payload?.cfAuthPrefix !== undefined && state.settings.cfAuthZoneName) {
          const clean = String(payload.cfAuthPrefix || '').trim();
          state.settings.cfAuthHostname = clean ? (clean + '.' + state.settings.cfAuthZoneName) : '';
        }
        if (Array.isArray(payload?.pinnedSkills)) {
          const pset = new Set(payload.pinnedSkills);
          skillsList = skillsList.map((s) => ({ ...s, pinned: pset.has(s.name) }));
        }
        emit();
        return JSON.parse(JSON.stringify(state));
      }
      if (channel === 'getGuide') return JSON.parse(JSON.stringify(guideData));
      if (channel === 'previewGuide') return JSON.parse(JSON.stringify(guideData.preview));
      if (channel === 'setGuideSource') {
        return {
          state: JSON.parse(JSON.stringify(state)),
          preview: JSON.parse(JSON.stringify(guideData.preview))
        };
      }
      if (channel === 'saveGuide') {
        guideData.content = payload?.content || guideData.content;
        return JSON.parse(JSON.stringify(guideData));
      }
      if (channel === 'discoverLocalTools') return JSON.parse(JSON.stringify(buildLibrary()));
      if (channel === 'setSkillPinned' || channel === 'toggleSkillPinned') {
        const name = payload?.name || payload?.skillName;
        const pinned = Boolean(payload?.pinned);
        skillsList = skillsList.map((s) => (s.name === name ? { ...s, pinned } : s));
        state.settings.pinnedSkills = skillsList.filter((s) => s.pinned).map((s) => s.name);
        emit();
        return JSON.parse(JSON.stringify(buildLibrary()));
      }
      if (channel === 'setSkillExposed') {
        const name = payload?.name;
        const exposed = Boolean(payload?.exposed);
        skillsList = skillsList.map((s) => (s.name === name ? { ...s, exposed } : s));
        return JSON.parse(JSON.stringify(buildLibrary()));
      }
      return { ok: true };
    }
  };
})();
"""

STAGE_CSS_JS = """
(() => {
  const style = document.createElement('style');
  style.textContent = [
    'canvas { display: none !important; }',
    'main > footer { display: none !important; }',
    '* { caret-color: transparent !important; }',
    '[aria-live="polite"] > :not(:last-child) { display: none !important; }'
  ].join('\\n');
  document.head.appendChild(style);

  window.__hideCurrentToasts = () => {
    document.querySelectorAll('[data-toast-stack="true"] > *').forEach((n) => {
      n.style.display = 'none';
    });
  };

  window.__placeToastAt = (topPx, rightPx) => {
    const el = document.querySelector('[data-toast-stack="true"]') || document.querySelector('[aria-live="polite"]');
    if (!el) return;
    el.style.bottom = 'auto';
    el.style.left = 'auto';
    el.style.transform = 'none';
    el.style.width = 'auto';
    el.style.top = Math.round(topPx) + 'px';
    el.style.right = Math.round(rightPx) + 'px';
    el.style.alignItems = 'flex-end';
  };
})();
"""

VW, VH = 960, 680
SCALE = 2.0
OUT_W, OUT_H = 720, 540
FRAME_MS = 42  # ~24 FPS

def build_cursor_sprite(out_size=38):
    ss = 4
    W = out_size * ss
    poly = [
        (16, 12),
        (16, 108),
        (42, 84),
        (60, 124),
        (76, 117),
        (58, 77),
        (94, 74),
    ]
    shadow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.polygon([(x + 5, y + 9) for (x, y) in poly], fill=(0, 0, 0, 155))
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=7))

    fg = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    fd = ImageDraw.Draw(fg)
    fd.polygon(poly, fill=(250, 248, 243, 255))
    for i in range(len(poly)):
        p1 = poly[i]
        p2 = poly[(i + 1) % len(poly)]
        fd.line([p1, p2], fill=(20, 18, 16, 255), width=8)
        fd.ellipse([p1[0] - 4, p1[1] - 4, p1[0] + 4, p1[1] + 4], fill=(20, 18, 16, 255))
    inner_chk = ImageDraw.Draw(fg)
    inner_chk.polygon(
        [(20, 21), (20, 99), (43, 78), (61, 117), (70, 113), (52, 73), (84, 70)],
        fill=(250, 248, 243, 255),
    )

    comp = Image.alpha_composite(shadow, fg)
    sprite = comp.resize((out_size, out_size), Image.Resampling.LANCZOS)
    return sprite, (4, 3)

CURSOR_SPRITE, CURSOR_HOTSPOT = build_cursor_sprite(38)
CURSOR_PRESSED, CURSOR_PRESSED_HOTSPOT = (
    CURSOR_SPRITE.resize((33, 33), Image.Resampling.LANCZOS),
    (3, 3),
)

def ease5(u):
    u = max(0.0, min(1.0, u))
    return u * u * u * (u * (u * 6.0 - 15.0) + 10.0)

def ease3(u):
    u = max(0.0, min(1.0, u))
    return u * u * (3.0 - 2.0 * u)

def lerp(a, b, t):
    return a + (b - a) * t

def lerp_tuple(t0, t1, u):
    return tuple(lerp(a, b, u) for a, b in zip(t0, t1))

def capture_dom_rgba(page):
    raw = page.screenshot(type="png")
    return Image.open(io.BytesIO(raw)).convert("RGBA")

def render_camera_frame(base_rgba, cam, cur_pos, hdr_h, pressed=False, ripple=None):
    cx, cy, cw = cam
    cw = max(260.0, min(float(VW), float(cw)))
    ch = cw * 0.75
    x0 = cx - cw * 0.5
    y0 = cy - ch * 0.5
    if x0 < 0:
        x0 = 0.0
    if x0 + cw > VW:
        x0 = float(VW) - cw
    if y0 < hdr_h:
        y0 = float(hdr_h)
    if y0 + ch > VH:
        y0 = float(VH) - ch

    box_px = (
        int(round(x0 * SCALE)),
        int(round(y0 * SCALE)),
        int(round((x0 + cw) * SCALE)),
        int(round((y0 + ch) * SCALE)),
    )
    cropped = base_rgba.crop(box_px).resize((OUT_W, OUT_H), Image.Resampling.LANCZOS)

    # Project cursor CSS coordinates into 720x540 output space
    px = (cur_pos[0] - x0) / cw * OUT_W
    py = (cur_pos[1] - y0) / ch * OUT_H

    if ripple is not None:
        rad, alpha = ripple
        if alpha > 4 and rad > 1:
            ov = Image.new("RGBA", (OUT_W, OUT_H), (0, 0, 0, 0))
            od = ImageDraw.Draw(ov)
            od.ellipse(
                [px - rad, py - rad, px + rad, py + rad],
                outline=(223, 176, 83, int(alpha)),
                width=3,
            )
            fill_a = int(alpha * 0.18)
            if fill_a > 3:
                od.ellipse(
                    [px - rad * 0.65, py - rad * 0.65, px + rad * 0.65, py + rad * 0.65],
                    fill=(223, 176, 83, fill_a),
                )
            cropped = Image.alpha_composite(cropped, ov)

    spr = CURSOR_PRESSED if pressed else CURSOR_SPRITE
    hx, hy = CURSOR_PRESSED_HOTSPOT if pressed else CURSOR_HOTSPOT
    ix = int(round(px)) - hx
    iy = int(round(py)) - hy
    cur_layer = Image.new("RGBA", (OUT_W, OUT_H), (0, 0, 0, 0))
    cur_layer.paste(spr, (ix, iy), spr)
    out = Image.alpha_composite(cropped, cur_layer).convert("RGB")
    return out

def add_hold(frames, durs, img, cur, cam, hdr_h, count, ms=FRAME_MS):
    fr = render_camera_frame(img, cam, cur, hdr_h)
    for _ in range(count):
        frames.append(fr)
        durs.append(ms)

def add_glide(frames, durs, img, cur0, cur1, cam0, cam1, hdr_h, count):
    for i in range(count):
        u = (i + 1) / float(count)
        cur = lerp_tuple(cur0, cur1, ease5(u))
        cam = lerp_tuple(cam0, cam1, ease3(u))
        frames.append(render_camera_frame(img, cam, cur, hdr_h))
        durs.append(FRAME_MS)

def add_click(frames, durs, img_before, img_after, cur, cam0, cam1, hdr_h):
    # 3 press frames + 7 release ripple frames = 10 frames (~420ms @ 24fps)
    total = 10
    for i in range(total):
        u = (i + 1) / float(total)
        cam = lerp_tuple(cam0, cam1, ease3(u))
        is_pressed = i in (0, 1, 2)
        src = img_before if i < 2 else img_after
        rp_u = i / float(total - 1)
        rad = lerp(6.0, 34.0, ease3(rp_u))
        alpha = lerp(240.0, 0.0, rp_u * rp_u)
        frames.append(render_camera_frame(src, cam, cur, hdr_h, pressed=is_pressed, ripple=(rad, alpha)))
        durs.append(FRAME_MS)

def save_webp(path_out, frames, durations):
    frames[0].save(
        path_out,
        "WEBP",
        save_all=True,
        append_images=frames[1:],
        duration=durations,
        loop=0,
        quality=74,
        method=4,
    )
    kb = os.path.getsize(path_out) / 1024.0
    print(f"Saved {os.path.basename(path_out)}: {len(frames)} frames @24fps, {kb:.1f} KB")

LANG_PAIRS = [
    ("zh", "zh"),
    ("zh-Hant", "zh-hant"),
    ("en", "en"),
    ("ja", "ja"),
    ("es", "es"),
    ("ko", "ko"),
    ("fr", "fr"),
    ("de", "de"),
    ("pt", "pt"),
]

with sync_playwright() as p:
    browser = None
    for ch in ["msedge", "chrome"]:
        try:
            browser = p.chromium.launch(channel=ch, headless=True)
            break
        except Exception:
            pass
    if browser is None:
        browser = p.chromium.launch(headless=True)

    only_env = os.environ.get("TUTORIAL_LANGS", "").strip()
    active_pairs = (
        [pair for pair in LANG_PAIRS if pair[0] in set(only_env.split(",")) or pair[1] in set(only_env.split(","))]
        if only_env
        else LANG_PAIRS
    )

    only_steps_env = os.environ.get("TUTORIAL_STEPS", "").strip()
    active_steps = set(only_steps_env.split(",")) if only_steps_env else {"connect", "domain", "context"}

    for lang_code, lang in active_pairs:
        ctx = browser.new_context(viewport={"width": VW, "height": VH}, device_scale_factor=SCALE)
        page = ctx.new_page()
        page.add_init_script(f"window.__DEMO_LANG = '{lang_code}';\n" + MOCK_INIT)
        page.goto(base_url, wait_until="domcontentloaded")
        page.wait_for_selector(".hg-core-disc", timeout=10000)
        page.evaluate(STAGE_CSS_JS)
        time.sleep(0.25)

        hdr_box = page.locator("header").first.bounding_box()
        hdr_h = int(round(hdr_box["height"])) if hdr_box else 40

        # =====================================================================
        # 1) connect-{lang}.webp — Full stage Connect Ring -> Connected + Copy URL
        # =====================================================================
        disc = page.locator(".hg-core-disc").first
        dbox = disc.bounding_box()
        panel_box = page.locator("main .hg-panel").first.bounding_box()
        disc_cx = dbox["x"] + dbox["width"] * 0.5
        disc_cy = dbox["y"] + dbox["height"] * 0.5
        p_ring_start = (disc_cx - 64, disc_cy + 72)
        p_ring_click = (disc_cx + dbox["width"] * 0.18, disc_cy + dbox["height"] * 0.18)
        cam_full_connect = ((dbox["x"] + panel_box["x"] + panel_box["width"]) * 0.5, panel_box["y"] + panel_box["height"] * 0.5, 760.0)
        if "connect" in active_steps or "domain" in active_steps:
            s1_idle = capture_dom_rgba(page) if "connect" in active_steps else None
            disc.click()
            time.sleep(0.28)
            page.evaluate("window.__hideCurrentToasts();")
        if "connect" in active_steps:
            copy_btn = page.locator("main .hg-accent-btn").first
            cbox = copy_btn.bounding_box()
            p_copy_click = (cbox["x"] + cbox["width"] * 0.55, cbox["y"] + cbox["height"] * 0.55)
            cam_copy = (panel_box["x"] + panel_box["width"] * 0.5, panel_box["y"] + 150.0, 520.0)
            s1_connected = capture_dom_rgba(page)
            copy_btn.click()
            time.sleep(0.24)
            s1_copied = capture_dom_rgba(page)
            f1, d1 = [], []
            add_hold(f1, d1, s1_idle, p_ring_start, cam_full_connect, hdr_h, 6)
            add_glide(f1, d1, s1_idle, p_ring_start, p_ring_click, cam_full_connect, cam_full_connect, hdr_h, 11)
            add_click(f1, d1, s1_idle, s1_connected, p_ring_click, cam_full_connect, cam_full_connect, hdr_h)
            add_hold(f1, d1, s1_connected, p_ring_click, cam_full_connect, hdr_h, 9)
            add_glide(f1, d1, s1_connected, p_ring_click, p_copy_click, cam_full_connect, cam_copy, hdr_h, 13)
            add_click(f1, d1, s1_connected, s1_copied, p_copy_click, cam_copy, cam_copy, hdr_h)
            add_hold(f1, d1, s1_copied, p_copy_click, cam_copy, hdr_h, 16)
            d1[-1] = 520
            save_webp(os.path.join(out_dir, f"connect-{lang}.webp"), f1, d1)

        # =====================================================================
        # 2) domain-{lang}.webp — Temp URL Hint -> QuickGuide -> [ 02 // CLOUDFLARE ] -> Bind & Fixed URL
        # =====================================================================
        if "domain" in active_steps:
            page.evaluate("window.__hideCurrentToasts();")
            hint_btn = page.locator('[data-temp-domain-hint="true"]').first
            hbox = hint_btn.bounding_box()
            p_hint_start = (panel_box["x"] + panel_box["width"] * 0.45, hbox["y"] - 42)
            p_hint_click = (hbox["x"] + hbox["width"] * 0.78, hbox["y"] + hbox["height"] * 0.55)
            cam_hint = (panel_box["x"] + panel_box["width"] * 0.5, panel_box["y"] + 150.0, 520.0)
            s2_temp = capture_dom_rgba(page)

            # Click the new temp-domain hint -> opens QuickGuideModal directly on domain step!
            hint_btn.click()
            time.sleep(0.35)
            guide_dialog = page.locator('[role="dialog"]').first
            s2_modal = capture_dom_rgba(page)
            primary_btn = page.locator('[data-guide-action="primary"]').first
            primary_btn.click()
            time.sleep(0.36)

            # Simulate authorized Cloudflare domain so user sees the clean prefix binding + CLI hint + zero truncation
            page.evaluate("""
              const cf = document.querySelector('[data-settings-sec="cloudflare"]');
              if (cf) {
                let prev = cf.previousElementSibling;
                while (prev) { prev.style.display = 'none'; prev = prev.previousElementSibling; }
                let scroller = cf.parentElement;
                while (scroller && scroller !== document.body) {
                  const oy = getComputedStyle(scroller).overflowY;
                  if (oy === 'auto' || oy === 'scroll') { scroller.scrollTop = 0; break; }
                  scroller = scroller.parentElement;
                }
              }
              window.__hideCurrentToasts();
            """)
            time.sleep(0.18)

            # Set mock Cloudflare authorized state so the domain input shows .example.com
            page.evaluate("window.mcpDesktop.invoke('updateDesktopSettings', { cfAuthAuthorized: true, cfAuthZoneName: 'example.com', cfAuthPrefix: 'mcp', cfAuthHostname: 'mcp.example.com', tunnelProvider: 'cloudflare_auth' });")
            time.sleep(0.24)

            cf_card_box = page.locator('[data-settings-sec="cloudflare"]').first.bounding_box()
            frp_card_box = page.locator('[data-settings-sec="frp"]').first.bounding_box()
            cf_input = page.locator('[data-settings-sec="cloudflare"] input').first
            ibox = cf_input.bounding_box()
            cf_agent_btn = page.locator('[data-agent-config-btn="cloudflare"]').first
            abox = cf_agent_btn.bounding_box()

            dom_cw = min(float(VW) - 24.0, max(680.0, cf_card_box["width"] + 48.0))
            dom_ch = dom_cw * 0.75
            dom_cx = cf_card_box["x"] + cf_card_box["width"] * 0.5
            cam_cf = (dom_cx, cf_card_box["y"] - 24.0 + dom_ch * 0.5, dom_cw)
            p_cf_click = (ibox["x"] + ibox["width"] * 0.65, ibox["y"] + ibox["height"] * 0.55)
            p_agent_click = (abox["x"] + abox["width"] * 0.55, abox["y"] + abox["height"] * 0.55)

            toast_top_dom = frp_card_box["y"] + 84.0
            toast_right_dom = max(16.0, VW - (cf_card_box["x"] + cf_card_box["width"]))
            page.evaluate(f"window.__placeToastAt({toast_top_dom}, {toast_right_dom});")

            s2_cf_init = capture_dom_rgba(page)
            cf_input.click()
            cf_input.fill("mcp")
            page.evaluate("document.activeElement?.blur();")
            time.sleep(0.20)
            page.evaluate("window.__hideCurrentToasts();")
            s2_cf_bound = capture_dom_rgba(page)

            cf_agent_btn.click()
            time.sleep(0.22)
            s2_cf_copied = capture_dom_rgba(page)

            cam_modal = (VW * 0.5, VH * 0.5, float(VW))
            f2, d2 = [], []
            add_hold(f2, d2, s2_temp, p_hint_start, cam_hint, hdr_h, 7)
            add_glide(f2, d2, s2_temp, p_hint_start, p_hint_click, cam_hint, cam_hint, hdr_h, 10)
            add_click(f2, d2, s2_temp, s2_modal, p_hint_click, cam_hint, cam_modal, hdr_h)
            add_hold(f2, d2, s2_modal, (VW * 0.65, VH * 0.5), cam_modal, hdr_h, 14)
            add_click(f2, d2, s2_modal, s2_cf_init, (VW * 0.65, VH * 0.5), cam_modal, cam_cf, hdr_h)
            add_hold(f2, d2, s2_cf_init, p_cf_click, cam_cf, hdr_h, 7)
            add_glide(f2, d2, s2_cf_init, p_hint_click, p_cf_click, cam_cf, cam_cf, hdr_h, 9)
            add_click(f2, d2, s2_cf_init, s2_cf_bound, p_cf_click, cam_cf, cam_cf, hdr_h)
            add_hold(f2, d2, s2_cf_bound, p_cf_click, cam_cf, hdr_h, 9)
            add_glide(f2, d2, s2_cf_bound, p_cf_click, p_agent_click, cam_cf, cam_cf, hdr_h, 10)
            add_click(f2, d2, s2_cf_bound, s2_cf_copied, p_agent_click, cam_cf, cam_cf, hdr_h)
            add_hold(f2, d2, s2_cf_copied, p_agent_click, cam_cf, hdr_h, 15)
            d2[-1] = 560
            save_webp(os.path.join(out_dir, f"domain-{lang}.webp"), f2, d2)


        # =====================================================================
        # 3) context-{lang}.webp — AGENTS.md Badge -> Skills Library -> Pin Icon
        # =====================================================================
        if "context" not in active_steps:
            ctx.close()
            continue
        page.evaluate("window.__hideCurrentToasts();")
        page.locator('[data-quick-guide-trigger="true"]').first.click()
        time.sleep(0.28)
        page.locator('[role="dialog"] button.h-1').nth(2).click()
        time.sleep(0.22)
        guide_primary = page.locator('[data-guide-action="primary"]').first
        guide_primary.click()
        time.sleep(0.32)

        guide_panel_box = page.locator("main .hg-panel").first.bounding_box()
        p_guide_focus = (guide_panel_box["x"] + 156, guide_panel_box["y"] + 88)
        cam_guide = (guide_panel_box["x"] + 240.0, guide_panel_box["y"] + 84.0, 540.0)
        s3_guide = capture_dom_rgba(page)

        page.locator('[data-quick-guide-trigger="true"]').first.click()
        time.sleep(0.28)
        page.locator('[role="dialog"] button.h-1').nth(2).click()
        time.sleep(0.22)
        sec_btn = page.locator('[data-guide-action="primary"] + button').first
        p_snav_click = (VW * 0.72, VH * 0.56)
        cam_snav = (VW * 0.5, VH * 0.5, float(VW))
        sec_btn.click()
        time.sleep(0.32)
        page.evaluate("""
          document.querySelector('main section div.flex.flex-wrap.items-center.gap-1\\\\.5 button')?.click();
          const st = document.createElement('style');
          st.id = '__demo_compact_skills';
          st.textContent = [
            'main section > section { max-width: 520px !important; }',
            'main section > section .hg-panel { max-width: 520px !important; }',
            'main section > section .hg-panel > div > div:first-child { width: 176px !important; }',
            'main section > section .hg-panel > div > span { max-width: 120px !important; }'
          ].join('\\n');
          document.head.appendChild(st);
          window.__hideCurrentToasts();
        """)
        time.sleep(0.20)

        skills_card_box = page.locator("main section > section .hg-panel").first.bounding_box()
        pin_btn = page.locator('main button[aria-pressed="false"]').first
        pbox = pin_btn.bounding_box()
        p_pin_click = (pbox["x"] + pbox["width"] * 0.62, pbox["y"] + pbox["height"] * 0.68)
        pin_cw = min(float(VW) - 24.0, 560.0)
        pin_ch = pin_cw * 0.75
        cam_pin = (
            skills_card_box["x"] + skills_card_box["width"] * 0.5,
            skills_card_box["y"] - 24.0 + pin_ch * 0.5,
            pin_cw,
        )
        toast_top_ctx = skills_card_box["y"] + skills_card_box["height"] + 12.0
        toast_right_ctx = max(16.0, VW - (skills_card_box["x"] + skills_card_box["width"]))
        page.evaluate(f"window.__placeToastAt({toast_top_ctx}, {toast_right_ctx});")

        s3_skills = capture_dom_rgba(page)
        pin_btn.click()
        time.sleep(0.22)
        s3_pinned = capture_dom_rgba(page)

        f3, d3 = [], []
        add_hold(f3, d3, s3_guide, p_guide_focus, cam_guide, hdr_h, 11)
        add_glide(f3, d3, s3_guide, p_guide_focus, p_snav_click, cam_guide, cam_snav, hdr_h, 12)
        add_click(f3, d3, s3_guide, s3_skills, p_snav_click, cam_snav, cam_pin, hdr_h)
        add_glide(f3, d3, s3_skills, p_snav_click, p_pin_click, cam_pin, cam_pin, hdr_h, 14)
        add_click(f3, d3, s3_skills, s3_pinned, p_pin_click, cam_pin, cam_pin, hdr_h)
        add_hold(f3, d3, s3_pinned, p_pin_click, cam_pin, hdr_h, 16)
        d3[-1] = 480
        save_webp(os.path.join(out_dir, f"context-{lang}.webp"), f3, d3)

        ctx.close()
    browser.close()
`;

  const bin = process.platform === "win32" ? "python" : "python3";
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ["-c", pyScript, baseUrl, outDir], {
      stdio: "inherit",
      windowsHide: true,
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Python Playwright demo capture exited with code ${code}`));
    });
  });
}

async function purgeTutorialsCdn(files) {
  for (const file of files) {
    const url = `https://purge.jsdelivr.net/gh/ssesweb/local-mcp@assets/tutorials/${file}`;
    try {
      const res = await fetch(url);
      console.log(`[purge] ${res.status} ${url}`);
    } catch {}
  }
}

async function main() {
  const push = process.argv.includes("--push");
  const outIdx = process.argv.indexOf("--out-dir");
  const previewOutDir = outIdx >= 0 && process.argv[outIdx + 1] ? path.resolve(process.argv[outIdx + 1]) : "";
  if (!existsSync(path.join(DIST_DIR, "index.html"))) {
    execFileSync("npm", ["run", "desktop:ui"], { cwd: REPO_ROOT, stdio: "inherit", shell: true });
  }

  if (previewOutDir) {
    mkdirSync(previewOutDir, { recursive: true });
    const { server, port } = await startStaticServer(DIST_DIR);
    try {
      await recordAllViaPythonPlaywright(`http://127.0.0.1:${port}/`, previewOutDir);
      console.log(`[tutorials] Preview recorded to ${previewOutDir}`);
    } finally {
      server.close();
    }
    return;
  }

  execFileSync("git", ["-C", REPO_ROOT, "fetch", "origin", "assets"], { stdio: "inherit" });
  const wtDir = path.join(os.tmpdir(), `local-mcp-wt-tutorials-${process.pid}`);
  execFileSync("git", ["-C", REPO_ROOT, "worktree", "add", "-B", "assets", wtDir, "origin/assets"], {
    stdio: "inherit",
  });

  const { server, port } = await startStaticServer(DIST_DIR);
  try {
    const tutDir = path.join(wtDir, "tutorials");
    mkdirSync(tutDir, { recursive: true });
    await recordAllViaPythonPlaywright(`http://127.0.0.1:${port}/`, tutDir);

    const expectedFiles = [];
    const hashes = {};
    let totalBytes = 0;
    const allSlugs = ["zh", "zh-hant", "en", "ja", "es", "ko", "fr", "de", "pt"];
    for (const step of ["connect", "domain", "context"]) {
      for (const lang of allSlugs) {
        const fname = `${step}-${lang}.webp`;
        const fp = path.join(tutDir, fname);
        if (!existsSync(fp)) throw new Error(`Missing generated demo: ${fname}`);
        const buf = readFileSync(fp);
        totalBytes += buf.length;
        hashes[fname] = {
          bytes: buf.length,
          sha256: createHash("sha256").update(buf).digest("hex").slice(0, 16),
        };
        expectedFiles.push(fname);
      }
    }

    const manifest = {
      rev: "20261219v1",
      updatedAt: new Date().toISOString(),
      totalBytes,
      files: hashes,
    };
    writeFileSync(path.join(tutDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    console.log(`[tutorials] Generated ${expectedFiles.length} WebP demos (${(totalBytes / 1024).toFixed(1)} KB total)`);

    const msg = [
      "chore(assets): 更新 9 语快速上手交互动图与外部媒体单提交快照",
      "",
      `在 tutorials/ 目录下托管 ${expectedFiles.length} 支 9 语真实界面录制动图（共 ${(totalBytes / 1024).toFixed(1)} KB），并以无历史孤儿单提交保持 assets 分支精简。`,
    ].join("\n");
    commitSingleSnapshotOnAssets(wtDir, msg, push);

    if (push) {
      await purgeTutorialsCdn([...expectedFiles, "manifest.json"]);
    }
  } finally {
    server.close();
    try {
      execFileSync("git", ["-C", REPO_ROOT, "worktree", "remove", "--force", wtDir], { stdio: "ignore" });
    } catch {
      rmSync(wtDir, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
