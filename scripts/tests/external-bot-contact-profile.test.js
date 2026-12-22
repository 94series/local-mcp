import assert from "node:assert/strict";
import test from "node:test";
import {
  SIGNAL_POLL_CONTACT_PATH,
  attachExternalContactProfile,
  defaultContactSource,
  publicWakeTransports,
} from "../../src/bots/contact-profile.js";

test("public wake transports expose only safe addresses", () => {
  const transports = publicWakeTransports([
    { type: "webhook", url: "https://bot.example/wake", bearer: "secret-bearer" },
    { type: "email", address: "ata@example.test" },
    { type: "signal_poll" },
  ]);
  assert.deepEqual(transports, [
    { type: "webhook", address: "https://bot.example/wake" },
    { type: "email", address: "ata@example.test" },
    { type: "signal_poll", address: SIGNAL_POLL_CONTACT_PATH },
  ]);
  assert.equal(JSON.stringify(transports).includes("secret-bearer"), false);
  assert.equal(JSON.stringify(transports).includes("bearer"), false);
});

test("contact source defaults from the primary transport", () => {
  assert.equal(defaultContactSource({ source: "Grok Bot", transports: [{ type: "webhook", address: "https://bot.example/wake" }] }), "Grok Bot");
  assert.equal(defaultContactSource({ transports: [{ type: "webhook", address: "https://bot.example/wake" }] }), "bot.example");
  assert.equal(defaultContactSource({ transports: [{ type: "email", address: "ata@example.test" }] }), "example.test");
  assert.equal(defaultContactSource({ transports: [{ type: "signal_poll", address: SIGNAL_POLL_CONTACT_PATH }] }), "");
});

test("listed external bots keep derived source and public transports", () => {
  const listed = attachExternalContactProfile(
    { botId: "ata", name: "AtaGrok", runtimeKind: "external" },
    { transports: [{ type: "webhook", url: "https://hooks.example/wake", bearer: "hidden" }] },
  );
  assert.equal(listed.source, "hooks.example");
  assert.deepEqual(listed.contactTransports, [{ type: "webhook", address: "https://hooks.example/wake" }]);
  assert.equal(JSON.stringify(listed).includes("hidden"), false);
});
