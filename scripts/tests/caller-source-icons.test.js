import assert from "node:assert/strict";
import test from "node:test";

import { SUPPORTED_UI_LOCALES, getUiCopy } from "../../src/ui/copy.js";
import { ENGINE_ICON_COUNT, getEngineIconSpec, resolveEngineIconId } from "../../src/ui/public/engine-icons.js";
import {
  RECOMMENDED_ACCESS_CLIENTS,
  getCallerIconRenderSpec,
  getCustomCallerIconSpec,
  parseCallerSource,
  renderCallerIconMarkup,
} from "../../src/ui/public/caller-source.js";

test("caller-source parses production caller prefixes and preserves raw title", () => {
  const logsCopy = { callerUnknown: "未知", callerLocal: "本地" };

  const gemini = parseCallerSource("Gemini lmcp_sid_9ab12f", logsCopy);
  assert.equal(gemini.key, "gemini");
  assert.equal(gemini.label, "Gemini");
  assert.equal(gemini.iconKind, "engine");
  assert.equal(gemini.engineId, "gemini");
  assert.equal(gemini.title, "Gemini lmcp_sid_9ab12f");
  assert.equal(gemini.isUnknown, false);

  const codex = parseCallerSource("codex:01a28ec2-a479-7762-af68-d073fe8a979e", logsCopy);
  assert.equal(codex.key, "codex");
  assert.equal(codex.label, "Codex");
  assert.equal(codex.iconKind, "engine");
  assert.equal(codex.title, "codex:01a28ec2-a479-7762-af68-d073fe8a979e");

  const mesh = parseCallerSource("localmcp-mesh/peer-4060", logsCopy);
  assert.equal(mesh.key, "mesh");
  assert.equal(mesh.label, "Mesh");
  assert.equal(mesh.iconKind, "custom");
  assert.equal(mesh.customId, "mesh");
  assert.equal(mesh.title, "localmcp-mesh/peer-4060");

  const cursor = parseCallerSource("Cursor Desktop", logsCopy);
  assert.equal(cursor.key, "cursor");
  assert.equal(cursor.label, "Cursor");
  assert.equal(cursor.iconKind, "engine");

  const muse = parseCallerSource("muse-custom-connector/v2", logsCopy);
  assert.equal(muse.key, "muse");
  assert.equal(muse.label, "Muse");
  assert.equal(muse.iconKind, "custom");
  assert.equal(muse.customId, "muse");

  const ag = parseCallerSource("ag:d68b01cf-5397-49f2-8874-0dd601f1ac0e", logsCopy);
  assert.equal(ag.key, "antigravity");
  assert.equal(ag.label, "Antigravity");
  assert.equal(ag.iconKind, "engine");
  assert.equal(ag.title, "ag:d68b01cf-5397-49f2-8874-0dd601f1ac0e");

  const antigravity = parseCallerSource("antigravity-acp", logsCopy);
  assert.equal(antigravity.key, "antigravity");
  assert.equal(antigravity.label, "Antigravity");

  const bot = parseCallerSource("localmcp-bot/feishu", logsCopy);
  assert.equal(bot.key, "bot");
  assert.equal(bot.label, "Bot");
  assert.equal(bot.iconKind, "custom");
  assert.equal(bot.customId, "bot");

  const loopback = parseCallerSource("loopback:127.0.0.1", logsCopy);
  assert.equal(loopback.key, "local");
  assert.equal(loopback.label, "本地");
  assert.equal(loopback.iconKind, "custom");
  assert.equal(loopback.customId, "local");

  const empty = parseCallerSource("", logsCopy);
  assert.equal(empty.key, "unknown");
  assert.equal(empty.label, "未知");
  assert.equal(empty.isUnknown, true);
  assert.equal(empty.isMuted, true);
  assert.equal(empty.customId, "unknown");

  const whitespace = parseCallerSource("   ", { callerUnknown: "Unknown" });
  assert.equal(whitespace.key, "unknown");
  assert.equal(whitespace.label, "Unknown");
  assert.equal(whitespace.isMuted, true);

  const customNamed = parseCallerSource("super-custom-tool-name-long", logsCopy);
  assert.equal(customNamed.key, "client");
  assert.equal(customNamed.customId, "client");
  assert.equal(customNamed.title, "super-custom-tool-name-long");
  assert.ok(customNamed.label.length <= 12);
});

test("caller-source reuses offline engine icons and provides clean offline fallback SVGs", () => {
  assert.ok(ENGINE_ICON_COUNT >= 70);
  for (const customId of ["muse", "mesh", "bot", "local", "client", "unknown"]) {
    const spec = getCustomCallerIconSpec(customId);
    assert.equal(spec.id, customId);
    assert.equal(spec.viewBox, "0 0 16 16");
    assert.ok(spec.body.length > 0);
    assert.doesNotMatch(spec.body, /https?:|cdn|<image/i);
  }

  const museSpec = getCustomCallerIconSpec("muse");
  assert.match(museSpec.body, /<circle cx="8" cy="8" r="7\.85" fill="#fff"\/>/);
  assert.match(museSpec.body, /fill="#016CEB"/);
  assert.doesNotMatch(museSpec.body, /cx="12\.6" cy="3\.1"/);
  assert.equal(resolveEngineIconId("muse"), "muse");
  assert.equal(resolveEngineIconId("muse-custom-connector"), "muse");
  assert.equal(getEngineIconSpec("muse").body, museSpec.body);

  for (const client of RECOMMENDED_ACCESS_CLIENTS) {
    const info = parseCallerSource(client.id);
    const renderSpec = getCallerIconRenderSpec(info);
    assert.ok(renderSpec.kind === "sprite" || renderSpec.kind === "inline");
    const markup = renderCallerIconMarkup(info, { size: 12 });
    assert.match(markup, /<svg /);
    assert.doesNotMatch(markup, /https?:|cdn|<img/i);
  }

  const unknownMarkup = renderCallerIconMarkup("", { size: 13 });
  assert.match(unknownMarkup, /is-muted/);
  assert.match(unknownMarkup, /data-caller-icon="unknown"/);
});

test("all 9 supported locales define callerUnknown and callerLocal under desktop.logs", () => {
  assert.equal(SUPPORTED_UI_LOCALES.length, 9);
  for (const locale of SUPPORTED_UI_LOCALES) {
    const copy = getUiCopy(locale);
    assert.ok(copy?.desktop?.logs?.callerUnknown, `missing callerUnknown for ${locale}`);
    assert.ok(copy?.desktop?.logs?.callerLocal, `missing callerLocal for ${locale}`);
  }
});
