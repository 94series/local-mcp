import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("/assets/")) {
      return {
        shortCircuit: true,
        url: new URL(`../../src/ui/public/${specifier.slice(8)}`, import.meta.url).href,
      };
    }
    return nextResolve(specifier, context);
  },
});

const {
  renderDesktopContactDetailMarkup,
  renderMobileContactsTabMarkup,
  resolveSelectedContactKey,
} = await import("../../src/ui/public/mobile-tabs-module.js");

const SAMPLE_PROPS = {
  devices: [
    { deviceId: "self_1", alias: "My PC", isSelf: true, online: true },
    {
      deviceId: "ext_1",
      alias: "Carol Agent",
      online: true,
      contactType: "contact",
      contactProfile: { ownerLabel: "Carol", defaultEngine: "claude", note: "Design review" },
    },
  ],
  rooms: [{ id: "room_1", title: "测试1", memberCount: 3, cwd: "C:/repo" }],
  bots: [
    { botId: "bot_local", name: "Helper", defaultEngine: "codex", enabled: true },
    {
      botId: "bot_ext",
      name: "Outside",
      runtimeKind: "external",
      description: "Remote bot",
      source: "Grok Bot",
      avatar: "https://example.test/atagrok.png",
      contactTransports: [{ type: "webhook", address: "https://bot.example/wake" }],
    },
  ],
  engines: [
    { engine: "antigravity", available: true },
    { engine: "gemini", available: true, canStopDesktop: true },
    { engine: "cursor", available: false, installed: true, canLaunch: true },
  ],
  templates: [{ id: "tpl_1", name: "Reviewer", engine: "codex", restrictedSandbox: true }],
  activeDeviceId: "self_1",
  engineLabel: (e) => ({ antigravity: "Antigravity", gemini: "Gemini CLI", cursor: "Cursor", codex: "Codex", claude: "Claude" }[e] || e),
};

test("resolveSelectedContactKey falls back to first visible contact entry", () => {
  assert.equal(resolveSelectedContactKey(SAMPLE_PROPS, ""), "bot:bot_local");
  assert.equal(resolveSelectedContactKey(SAMPLE_PROPS, "missing:id"), "bot:bot_local");
  assert.equal(resolveSelectedContactKey(SAMPLE_PROPS, "engine:gemini"), "engine:gemini");
  assert.equal(resolveSelectedContactKey({ devices: [], engines: [], bots: [], rooms: [], templates: [] }, ""), "");
});

test("renderMobileContactsTabMarkup tags rows with data-contact-key and is-selected and hides rooms", () => {
  const html = renderMobileContactsTabMarkup({
    ...SAMPLE_PROPS,
    selectedContactKey: "engine:antigravity",
  });
  assert.match(html, /data-contact-key="ext:ext_1"/);
  assert.doesNotMatch(html, /data-contact-key="room:room_1"/);
  assert.doesNotMatch(html, /data-action="room-open-create-modal"/);
  assert.doesNotMatch(html, /data-action="contact-add-to-room"/);
  assert.match(html, /data-contact-key="bot:bot_local"/);
  assert.match(html, /data-contact-key="engine:antigravity"/);
  assert.match(html, /class="mobile-contact-row is-selected" data-contact-key="engine:antigravity"/);
  assert.ok(html.indexOf('data-contact-key="bot:bot_local"') < html.indexOf('data-contact-key="engine:antigravity"'));
});

test("renderDesktopContactDetailMarkup renders clean profile cards for each contact kind", () => {
  const extHtml = renderDesktopContactDetailMarkup({ ...SAMPLE_PROPS, selectedContactKey: "ext:ext_1" });
  assert.match(extHtml, /Carol Agent/);
  assert.match(extHtml, /Carol/);
  assert.match(extHtml, /Design review/);
  assert.match(extHtml, /data-action="contact-direct-chat" data-device-id="ext_1"/);
  assert.doesNotMatch(extHtml, /data-action="contact-add-to-room"/);
  assert.match(extHtml, /data-action="edit-external-contact" data-device-id="ext_1"/);
  assert.match(extHtml, /data-action="remove-external-contact" data-device-id="ext_1"/);

  assert.equal(resolveSelectedContactKey(SAMPLE_PROPS, "room:room_1"), "bot:bot_local");

  const localBotHtml = renderDesktopContactDetailMarkup({ ...SAMPLE_PROPS, selectedContactKey: "bot:bot_local" });
  assert.match(localBotHtml, /data-action="chat-bot" data-bot-id="bot_local"/);
  assert.match(localBotHtml, /data-action="edit-bot" data-bot-id="bot_local"/);

  const extBotHtml = renderDesktopContactDetailMarkup({ ...SAMPLE_PROPS, selectedContactKey: "bot:bot_ext" });
  assert.match(extBotHtml, /Outside/);
  assert.match(extBotHtml, /https:\/\/example\.test\/atagrok\.png/);
  assert.match(extBotHtml, /Grok Bot · Webhook/);
  assert.match(extBotHtml, /https:\/\/bot\.example\/wake/);
  assert.match(extBotHtml, /Remote bot/);
  assert.match(extBotHtml, /data-action="chat-bot" data-bot-id="bot_ext"/);
  assert.match(extBotHtml, /data-action="open-external-bot-details" data-bot-id="bot_ext"/);
  assert.doesNotMatch(extBotHtml, /data-action="edit-bot"/);
  assert.doesNotMatch(extBotHtml, /receiver-bearer|signingSecret|Bearer /);

  const readyEngineHtml = renderDesktopContactDetailMarkup({ ...SAMPLE_PROPS, selectedContactKey: "engine:gemini" });
  assert.match(readyEngineHtml, /Gemini CLI/);
  assert.match(readyEngineHtml, /data-action="contacts-start-engine" data-engine="gemini"/);
  assert.match(readyEngineHtml, /data-action="stop-engine" data-engine="gemini"/);

  const stoppedEngineHtml = renderDesktopContactDetailMarkup({ ...SAMPLE_PROPS, selectedContactKey: "engine:cursor" });
  assert.match(stoppedEngineHtml, /Cursor/);
  assert.match(stoppedEngineHtml, /data-action="launch-engine"\s+data-engine="cursor"/);

  const tplHtml = renderDesktopContactDetailMarkup({ ...SAMPLE_PROPS, selectedContactKey: "tpl:tpl_1" });
  assert.match(tplHtml, /Reviewer/);
  assert.match(tplHtml, /data-action="room-open-templates-modal"/);

  const emptyHtml = renderDesktopContactDetailMarkup({
    devices: [],
    engines: [],
    bots: [],
    rooms: [],
    templates: [],
    pcSidebarCollapsed: true,
  });
  assert.match(emptyHtml, /is-empty/);
  assert.match(emptyHtml, /data-action="external-contact-share-invite"/);
  assert.match(emptyHtml, /data-action="toggle-pc-sidebar"/);

  const mobileBackHtml = renderDesktopContactDetailMarkup({
    ...SAMPLE_PROPS,
    selectedContactKey: "bot:bot_local",
    showBackButton: true,
  });
  assert.match(mobileBackHtml, /contact-detail-back-btn/);
  assert.match(mobileBackHtml, /data-action="back-list"/);
});

test("renderMobileContactsTabMarkup keeps disabled bot and external bot rows selectable and removes bottom template list", () => {
  const html = renderMobileContactsTabMarkup({
    ...SAMPLE_PROPS,
    bots: [
      { botId: "bot_off", name: "OfflineBot", defaultEngine: "codex", enabled: false },
      {
        botId: "bot_ext",
        name: "AtaGrok",
        runtimeKind: "external",
        description: "Remote bot",
        source: "Grok Bot",
        avatar: "https://example.test/atagrok.png",
        contactTransports: [
          { type: "email", address: "ata@example.test" },
          { type: "signal_poll", address: "/api/external-bots/signal" },
        ],
      },
    ],
  });
  assert.match(html, /data-contact-key="bot:bot_off"><button type="button" class="mobile-contact-main-btn" data-action="select-contact" data-bot-id="bot_off">/);
  assert.match(html, /data-contact-key="bot:bot_ext"/);
  assert.match(html, /AtaGrok/);
  assert.match(html, /https:\/\/example\.test\/atagrok\.png/);
  assert.match(html, /Grok Bot · Email · Signal polling|Grok Bot · Email · Signal Poll/);
  assert.match(html, /ata@example\.test/);
  assert.match(html, /\/api\/external-bots\/signal/);
  assert.match(html, /data-action="chat-bot" data-bot-id="bot_ext"/);
  assert.doesNotMatch(html, /data-contact-key="tpl:tpl_1"/);
  assert.match(html, /data-contacts-bottom-create="1"[\s\S]*data-action="create-bot"/);
});
