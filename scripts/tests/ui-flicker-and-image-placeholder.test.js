import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderMarkdown } from "../../src/ui/public/markdown.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");
const APP_JS = fs.readFileSync(path.join(ROOT, "src", "ui", "public", "app.js"), "utf8");
const MEDIA_PREVIEW_JS = fs.readFileSync(path.join(ROOT, "src", "ui", "public", "media-preview.js"), "utf8");
const STYLES_CSS = fs.readFileSync(path.join(ROOT, "src", "ui", "public", "styles.css"), "utf8");

test("markdown and media-preview images initialize in loading state to prevent broken-image flash", () => {
  const mdHtml = renderMarkdown("![diagram](https://example.com/a.png)");
  assert.ok(mdHtml.includes('<figure class="md-figure">'), "keeps standard md-figure markup");
  assert.ok(mdHtml.includes('data-img-state="loading"'), "md-img starts in loading state");

  assert.ok(MEDIA_PREVIEW_JS.includes('class="wb-image-checker" data-img-state="loading"'));
  assert.ok(MEDIA_PREVIEW_JS.includes('decoding="async" data-img-state="loading"'));
});

test("styles.css provides clean loading placeholder and hides native broken icon while loading", () => {
  assert.ok(STYLES_CSS.includes('.turn-user-att-img-btn[data-img-state="loading"]'));
  assert.ok(STYLES_CSS.includes('.turn-user-att-thumb[data-img-state="loading"]'));
  assert.ok(STYLES_CSS.includes('.md-img[data-img-state="loading"]'));
  assert.ok(STYLES_CSS.includes('.md-figure:has(> .md-img[data-img-state="loading"])::before'));
  assert.ok(STYLES_CSS.includes('.wb-image-checker[data-img-state="loading"]'));
  assert.ok(STYLES_CSS.includes("opacity: 0;"));
  assert.ok(STYLES_CSS.includes("color: transparent;"));
  assert.ok(
    !STYLES_CSS.includes("contain-intrinsic-size: auto 96px"),
    "must not apply content-visibility auto 96px placeholder height to chat turns (causes scroll flicker/jump)"
  );
});

test("app.js anchors lazy-loaded step/process/code toggles and disengages sticky-bottom on inspect", () => {
  assert.ok(APP_JS.includes("function disengageStickyBottomForUserInspect()"));
  assert.ok(APP_JS.includes("function captureTimelineElementAnchor("));
  assert.ok(APP_JS.includes("function restoreTimelineElementAnchor("));

  const fetchStepStart = APP_JS.indexOf("async function fetchStepDetail(");
  const fetchStepEnd = APP_JS.indexOf("function escapeAttrSelectorValue(");
  const fetchStepBody = APP_JS.slice(fetchStepStart, fetchStepEnd);
  assert.ok(fetchStepBody.includes("captureTimelineElementAnchor("));
  assert.ok(fetchStepBody.includes("restoreTimelineElementAnchor(preLoadAnchor)"));
  assert.ok(fetchStepBody.includes("restoreTimelineElementAnchor(preDoneAnchor)"));

  const toggleStepStart = APP_JS.indexOf('if (action === "toggle-step")');
  const toggleStepEnd = APP_JS.indexOf('if (action === "retry-step-detail")');
  const toggleStepBody = APP_JS.slice(toggleStepStart, toggleStepEnd);
  assert.ok(toggleStepBody.includes("disengageStickyBottomForUserInspect()"));
  assert.ok(toggleStepBody.includes("captureTimelineElementAnchor(actionEl)"));
  assert.ok(toggleStepBody.includes("restoreTimelineElementAnchor(anchor)"));
});

test("app.js avoids full-page render flicker on room open, back-list, and same-session detail hydration", () => {
  const roomStart = APP_JS.indexOf("async function selectRoomById(");
  const roomEnd = APP_JS.indexOf("function getRoomSkills(");
  const roomBody = APP_JS.slice(roomStart, roomEnd);
  assert.ok(!roomBody.includes("render()"), "selectRoomById must not wipe #app via render()");
  assert.ok(roomBody.includes("patchDetailPaneOnly()"), "selectRoomById patches detail pane in place");

  const backStart = APP_JS.indexOf('if (action === "back-list")');
  const backEnd = APP_JS.indexOf('if (action === "resume-active-session")');
  const backBody = APP_JS.slice(backStart, backEnd);
  assert.ok(backBody.includes("enterBackToListState({ useRender: false })"));

  const patchDetailStart = APP_JS.indexOf("function patchDetailPaneOnly(");
  const patchDetailEnd = APP_JS.indexOf("async function selectSessionById(");
  const patchDetailBody = APP_JS.slice(patchDetailStart, patchDetailEnd);
  assert.ok(patchDetailBody.includes("sameMountedSession"));
  assert.ok(patchDetailBody.includes("syncMobileVisibilityClasses()"));
});
