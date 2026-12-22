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
  assert.ok(
    roomBody.includes("patchDetailPaneOnly()") || /async function selectRoomById\([^)]*\)\s*\{\s*return;\s*\}/.test(roomBody),
    "selectRoomById patches detail pane in place or stays a preview-hidden no-op"
  );

  const backStart = APP_JS.indexOf('if (action === "back-list")');
  const backEnd = APP_JS.indexOf('if (action === "toggle-process")');
  const backBody = APP_JS.slice(backStart, backEnd);
  assert.ok(backBody.includes("enterBackToListState({ useRender: false })"));

  const patchDetailStart = APP_JS.indexOf("function patchDetailPaneOnly(");
  const patchDetailEnd = APP_JS.indexOf("async function selectSessionById(");
  const patchDetailBody = APP_JS.slice(patchDetailStart, patchDetailEnd);
  assert.ok(patchDetailBody.includes("sameMountedSession"));
  assert.ok(patchDetailBody.includes("syncMobileVisibilityClasses()"));
  assert.ok(patchDetailBody.includes("patchRoomTimelineInPlace("), "room timeline updates incrementally in place");
});

test("streaming markdown caches highlights, exposes inner HTML helper, and keeps prefix rendering consistent", async () => {
  const { renderMarkdown, renderMarkdownInnerHtml } = await import("../../src/ui/public/markdown.js");
  const sample = "Intro paragraph.\n\n```js\nconst alpha = 1;\n```\n\nTail paragraph.";
  const full = renderMarkdown(sample, { copyCodeLabel: "Copy" });
  const inner = renderMarkdownInnerHtml(sample, { copyCodeLabel: "Copy" });
  assert.equal(full, `<div class="md-prose">${inner}</div>`);

  const prefix = "Intro paragraph.\n\n```js\nconst alpha = 1;\n```\n\n";
  const tail = "Tail paragraph.";
  const joined = `<div class="md-prose">${renderMarkdownInnerHtml(prefix, { copyCodeLabel: "Copy" })}${renderMarkdownInnerHtml(tail, { copyCodeLabel: "Copy" })}</div>`;
  assert.equal(joined, full);

  const mdSrc = fs.readFileSync(path.join(ROOT, "src", "ui", "public", "markdown.js"), "utf8");
  assert.ok(mdSrc.includes("function highlightCodeCached("), "caches repeated syntax highlights during streaming");
});

test("streaming caret CSS targets inline text and code body instead of wrapping whole block containers", () => {
  assert.ok(
    !STYLES_CSS.includes(".turn-assistant.is-streaming .md-prose > :last-child::after"),
    "must not hang streaming caret below tables/lists/code cards"
  );
  assert.ok(STYLES_CSS.includes(".turn-assistant.is-streaming .md-prose > p:last-child::after"));
  assert.ok(STYLES_CSS.includes(".turn-assistant.is-streaming .md-prose > .md-code-card:last-child .md-pre code::after"));
});

test("app.js preserves loaded images and code cards during streaming, throttles delta patches, and hashes step signatures", () => {
  assert.ok(APP_JS.includes("function splitStreamingMarkdownPrefix("));
  assert.ok(APP_JS.includes("function preserveHydratedImageStates("));
  assert.ok(APP_JS.includes("function patchCodeCardInPlace("));
  assert.ok(APP_JS.includes("function patchRoomTimelineInPlace("));
  assert.ok(APP_JS.includes("STREAM_DELTA_MIN_INTERVAL_MS"));
  assert.ok(APP_JS.includes("preSplitText: split.text"));
  const pgSigStart = APP_JS.indexOf("function computeProcessGroupSig(");
  const pgSigEnd = APP_JS.indexOf("function patchProcessGroupInPlace(");
  const pgSigBody = APP_JS.slice(pgSigStart, pgSigEnd);
  assert.ok(pgSigBody.includes("hashTextFnv1a(st?.text || \"\")"), "process group signature hashes text content, not only length");
  assert.ok(pgSigBody.includes("hashTextFnv1a(st?.outputPreview || \"\")"), "process group signature includes outputPreview hash");
  assert.ok(!pgSigBody.includes("st?.text?.length"), "must not rely solely on step text length");
});

test("session-stream computeSessionDeltaSignature tracks step variant/name and group metadata changes", async () => {
  const { computeSessionDeltaSignature } = await import("../../src/ui/session-stream.js");
  const base = {
    id: "codex:s1",
    version: "1",
    status: "running",
    timeline: [
      {
        seq: 1,
        kind: "process_group",
        active: true,
        settled: false,
        count: 1,
        thinkingCount: 0,
        durationMs: 100,
        latestSummary: { variant: "read", text: "file.js" },
        steps: [{ stepId: "st1", stepKind: "tool", variant: "read", name: "read_file", status: "running", summary: "file.js" }],
      },
    ],
  };
  const variantChanged = structuredClone(base);
  variantChanged.timeline[0].steps[0].variant = "write";
  assert.notEqual(computeSessionDeltaSignature(base), computeSessionDeltaSignature(variantChanged));

  const nameChanged = structuredClone(base);
  nameChanged.timeline[0].steps[0].name = "edit_file";
  assert.notEqual(computeSessionDeltaSignature(base), computeSessionDeltaSignature(nameChanged));

  const metaChanged = structuredClone(base);
  metaChanged.timeline[0].unrecoveredError = true;
  assert.notEqual(computeSessionDeltaSignature(base), computeSessionDeltaSignature(metaChanged));

  const stageChanged = structuredClone(base);
  stageChanged.timeline[0].isStageReply = true;
  assert.notEqual(computeSessionDeltaSignature(base), computeSessionDeltaSignature(stageChanged));
});

test("cold-boot timeline (<1s) with untouched __lastUserInteractMs does not block auto-scroll-to-bottom", () => {
  const fnMatch = APP_JS.match(/function isTimelineUserRecentlyInteracted\([\s\S]*?\n\}/);
  assert.ok(fnMatch, "expected isTimelineUserRecentlyInteracted helper in app.js");
  const isRecentlyInteracted = new Function(
    "nowPerfMs",
    `${fnMatch[0]}; return isTimelineUserRecentlyInteracted;`
  )(() => 320);

  // Untouched timeline at performance.now() === 320ms (< 1000ms) must NOT be treated as recently interacted
  assert.equal(isRecentlyInteracted({}, 1000, 320), false);
  assert.equal(isRecentlyInteracted({ __lastUserInteractMs: 0, __isUserTouching: false }, 1000, 320), false);
  // Real interaction (>0) within window or active touch must still block auto-scroll
  assert.equal(isRecentlyInteracted({ __lastUserInteractMs: 250, __isUserTouching: false }, 1000, 320), true);
  assert.equal(isRecentlyInteracted({ __lastUserInteractMs: 100, __isUserTouching: false }, 1000, 1200), false);
  assert.equal(isRecentlyInteracted({ __lastUserInteractMs: 0, __isUserTouching: true }, 1000, 320), true);

  assert.ok(
    !APP_JS.includes("nowPerfMs() - Number(tl.__lastUserInteractMs || 0) < 1000") &&
      !APP_JS.includes("nowPerfMs() - Number(liveTl.__lastUserInteractMs || 0) < 1000") &&
      !APP_JS.includes("now - Number(tl.__lastUserInteractMs || 0) < 1500"),
    "all three timeline interaction windows must guard lastInteract > 0 via isTimelineUserRecentlyInteracted"
  );
  assert.ok(APP_JS.includes("isTimelineUserRecentlyInteracted(tl, 1000)"));
  assert.ok(APP_JS.includes("isTimelineUserRecentlyInteracted(liveTl, 1000)"));
  assert.ok(APP_JS.includes("isTimelineUserRecentlyInteracted(tl, 1500, now)"));
  assert.ok(APP_JS.includes("scheduleStickyBottomSettle({ persist: false, smooth: false, settleDelayMs: 180, force: true })"));
});
