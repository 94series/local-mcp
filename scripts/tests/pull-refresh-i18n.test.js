import test from "node:test";
import assert from "node:assert/strict";
import { pullRefreshDistance, localizeVisibleError } from "../../src/ui/public/pull-refresh.js";
import { SUPPORTED_UI_LOCALES, UI_LOCALES } from "../../src/ui/copy.js";

test("pull refresh requires a downward gesture at the top without an overlay", () => {
  const start = { clientX: 10, clientY: 10 };
  assert.equal(pullRefreshDistance(start, { clientX: 12, clientY: 80 }, 0, false), 70);
  assert.equal(pullRefreshDistance(start, { clientX: 100, clientY: 80 }, 0, false), 0);
  assert.equal(pullRefreshDistance(start, { clientX: 12, clientY: 80 }, 1, false), 0);
  assert.equal(pullRefreshDistance(start, { clientX: 12, clientY: 80 }, 0, true), 0);
  assert.equal(pullRefreshDistance(start, { clientX: 10, clientY: 0 }, 0, false), 0);
});

test("upload and network errors use the selected locale", () => {
  for (const locale of SUPPORTED_UI_LOCALES) {
    const copy = UI_LOCALES[locale].workbench;
    for (const key of ["pullDown", "pullRelease", "pullRefreshing", "errorUploadInterrupted", "errorNetwork", "errorQuota", "errorPermission", "errorGeneric"]) {
      assert.ok(copy[key], `${locale}: ${key}`);
    }
    assert.equal(localizeVisibleError("Missing or incomplete chunk 0.", copy), copy.errorUploadInterrupted);
    assert.equal(localizeVisibleError("Failed to fetch", copy), copy.errorNetwork);
    assert.equal(localizeVisibleError("Rate limit exceeded", copy), copy.errorQuota);
    assert.equal(localizeVisibleError("Permission denied", copy), copy.errorPermission);
    assert.equal(localizeVisibleError("Unknown error", copy), copy.errorGeneric);
  }
  assert.equal(localizeVisibleError("已有中文提示", UI_LOCALES.zh.workbench), "已有中文提示");
});
