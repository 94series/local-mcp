import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "/assets/markdown.js") {
      return {
        shortCircuit: true,
        url: new URL("../../src/ui/public/markdown.js", import.meta.url).href,
      };
    }
    return nextResolve(specifier, context);
  },
});

const {
  getWorkspaceMediaHeaderMeta,
  initWorkspaceMediaPreview,
  renderWorkspaceMediaBody,
} = await import("../../src/ui/public/media-preview.js");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");
const APP_JS = fs.readFileSync(path.join(ROOT, "src", "ui", "public", "app.js"), "utf8");

function makeFormatBytes() {
  return (bytes) => `${(Number(bytes || 0) / 1024).toFixed(1)} KB`;
}

function makeLargePngFile() {
  return {
    kind: "image",
    name: "font-harmony-dark.png",
    path: "/tmp/font-harmony-dark.png",
    mime: "image/png",
    size: 581.9 * 1024,
    willTranscodePreview: true,
    previewUrl: "/api/ui/workspace/file-raw?path=%2Ftmp%2Ffont-harmony-dark.png&mode=preview&w=1600&v=1",
    rawUrl: "/api/ui/workspace/file-raw?path=%2Ftmp%2Ffont-harmony-dark.png&mode=raw&v=1",
    downloadUrl: "/api/ui/workspace/file-raw?path=%2Ftmp%2Ffont-harmony-dark.png&mode=raw&download=1",
  };
}

test("local preferOriginal serves raw image directly without WebP preview or toggle button", () => {
  const file = makeLargePngFile();
  let updated = 0;

  initWorkspaceMediaPreview(file, {
    preferOriginal: true,
    onUpdate: () => {
      updated += 1;
    },
  });

  assert.equal(updated, 1);
  assert.equal(file.mediaState.mode, "raw");
  assert.equal(file.mediaState.preferOriginal, true);
  assert.equal(file.mediaState.loading, false);
  assert.equal(file.mediaState.cacheStatus, "DIRECT");

  const meta = getWorkspaceMediaHeaderMeta(file, { wb: {}, formatBytes: makeFormatBytes() });
  assert.equal(meta.compactBadge, "PNG · 581.9 KB");
  assert.equal(meta.fullSummary, "PNG · 581.9 KB");
  assert.equal(meta.canToggleRaw, false);

  const body = renderWorkspaceMediaBody(file, {
    wb: {},
    icons: { download: "" },
    formatBytes: makeFormatBytes(),
    hideBar: true,
  });
  assert.ok(body.includes("mode=raw&amp;v=1"), "renders raw image URL directly");
  assert.ok(!body.includes("mode=preview"), "must not request WebP preview URL when preferOriginal is true");
});

test("remote default keeps WebP preview channel and RAW toggle", () => {
  const file = makeLargePngFile();
  file.mediaState = {
    mode: "preview",
    preferOriginal: false,
    loading: false,
    error: "",
    previewBlobUrl: "blob:preview",
    rawBlobUrl: "",
    previewFormat: "webp",
    previewSize: 143 * 1024,
    originalSize: 581.9 * 1024,
    originalType: "image/png",
  };

  const meta = getWorkspaceMediaHeaderMeta(file, {
    wb: {
      filesPreviewWebpLabel: "WebP {previewSize} · Original {origFmt} {origSize}",
      filesViewOriginal: "View Original",
    },
    formatBytes: makeFormatBytes(),
  });
  assert.equal(meta.compactBadge, "WEBP · 143.0 KB");
  assert.equal(meta.canToggleRaw, true);
  assert.equal(meta.toggleLabel, "View Original");
});

test("app.js gates local original image preview behind local-only route helper", () => {
  const helperStart = APP_JS.indexOf("function shouldPreferOriginalImagePreview()");
  assert.ok(helperStart >= 0, "shouldPreferOriginalImagePreview helper exists");
  const helperBody = APP_JS.slice(helperStart, APP_JS.indexOf("function buildMarkdownLocalImageUrl("));
  assert.ok(helperBody.includes("isRemoteDeviceSelected()"));
  assert.ok(helperBody.includes("isMobileContainerEnv()"));
  assert.ok(helperBody.includes("liveP2p?.isActive?.()"));
  assert.ok(helperBody.includes("IS_DESKTOP_EMBED_SHELL"));
  assert.ok(helperBody.includes("resolveNetworkLinkRoute("));
  assert.ok(helperBody.includes('linkRoute === "local"'));

  assert.ok(APP_JS.includes("typeof shouldPreferOriginalImagePreview === \"function\" && shouldPreferOriginalImagePreview()"));
  assert.ok(APP_JS.includes('const modeQuery = shouldPreferOriginalImagePreview() ? "mode=raw" : "mode=preview&w=1600";'));
  assert.ok(APP_JS.includes("preferOriginal: shouldPreferOriginalImagePreview(),"));
});
