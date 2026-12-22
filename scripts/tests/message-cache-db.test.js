import assert from "node:assert/strict";
import test from "node:test";

import {
  clearMsgCacheForScope,
  compactRoomDetailForIdb,
  compactSessionDetailForIdb,
  computeRoomDetailFingerprint,
  deleteCachedSessionDetail,
  getCachedRoomDetail,
  getCachedSessionDetail,
  getMsgCacheStats,
  MSG_CACHE_MAX_AGE_MS,
  MSG_CACHE_MAX_SESSIONS,
  MSG_CACHE_MAX_TOOL_CHARS,
  MSG_CACHE_MAX_TURNS,
  putCachedRoomDetail,
  putCachedSessionDetail,
  trimMsgCacheIfNeeded,
} from "../../src/ui/public/message-cache-db.js";

function createFakeIndexedDB() {
  const stores = new Map();

  function makeReq(run) {
    const req = { onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null, result: undefined };
    queueMicrotask(() => {
      try {
        req.result = run();
        req.onsuccess?.({ target: req });
      } catch (err) {
        req.error = err;
        req.onerror?.({ target: req });
      }
    });
    return req;
  }

  function ensureStore(name, keyPath) {
    if (!stores.has(name)) {
      stores.set(name, { keyPath, data: new Map(), indexes: new Map() });
    }
    return stores.get(name);
  }

  const db = {
    objectStoreNames: {
      contains: (name) => stores.has(name),
    },
    createObjectStore(name, opts = {}) {
      const store = ensureStore(name, opts.keyPath || "id");
      return {
        createIndex(idxName, idxKeyPath) {
          store.indexes.set(idxName, idxKeyPath);
        },
      };
    },
    transaction(name) {
      const st = stores.get(name);
      return {
        objectStore() {
          return {
            get(key) {
              return makeReq(() => {
                const v = st.data.get(key);
                return v ? structuredClone(v) : undefined;
              });
            },
            put(value) {
              return makeReq(() => {
                const key = value[st.keyPath];
                st.data.set(key, structuredClone(value));
                return key;
              });
            },
            delete(key) {
              return makeReq(() => {
                st.data.delete(key);
                return undefined;
              });
            },
            getAll() {
              return makeReq(() => Array.from(st.data.values()).map((v) => structuredClone(v)));
            },
            index(idxName) {
              const idxKey = st.indexes.get(idxName);
              return {
                getAllKeys(matchValue) {
                  return makeReq(() =>
                    Array.from(st.data.values())
                      .filter((v) => v[idxKey] === matchValue)
                      .map((v) => v[st.keyPath])
                  );
                },
              };
            },
          };
        },
      };
    },
    close() {},
  };

  return {
    open() {
      const req = { onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null, result: db };
      queueMicrotask(() => {
        if (stores.size === 0) {
          req.onupgradeneeded?.({ target: req });
        }
        req.onsuccess?.({ target: req });
      });
      return req;
    },
  };
}

test("compactSessionDetailForIdb preserves version when lossless and strips secret keys", () => {
  const compacted = compactSessionDetailForIdb({
    id: "codex:s-1",
    version: "v-100",
    secretKey: "should-not-persist",
    authToken: "secret-tok",
    peerToken: "peer-tok",
    timeline: [
      { seq: 1, kind: "user", text: "hello" },
      { seq: 2, kind: "assistant", text: "world" },
      { seq: 3, kind: "user", text: "temp", _optimistic: true },
    ],
  });
  assert.equal(compacted.version, "v-100");
  assert.equal(compacted._idbHydrated, true);
  assert.equal(compacted._snapshotHydrated, false);
  assert.equal(compacted.timeline.length, 2);
  assert.equal("secretKey" in compacted, false);
  assert.equal("authToken" in compacted, false);
  assert.equal("peerToken" in compacted, false);
});

test("text cache is uncapped by default while still stripping large base64 and bounding tool outputs", () => {
  assert.equal(Number.isFinite(MSG_CACHE_MAX_SESSIONS), false);
  assert.equal(Number.isFinite(MSG_CACHE_MAX_TURNS), false);
  assert.equal(MSG_CACHE_MAX_AGE_MS, 0);

  const manyTurns = Array.from({ length: 220 }, (_, i) => ({
    seq: i + 1,
    kind: "assistant",
    text: `turn-${i + 1}`,
  }));
  const keptAll = compactSessionDetailForIdb({
    id: "codex:s-many",
    version: "v-many",
    timeline: manyTurns,
  });
  assert.equal(keptAll.timeline.length, 220);
  assert.equal(keptAll.version, "v-many");

  const bigBase64 = `data:image/png;base64,${"A".repeat(400)}`;
  const stripped = compactSessionDetailForIdb({
    id: "codex:s-b64",
    version: "v-b64",
    timeline: [{ seq: 1, kind: "assistant", text: bigBase64 }],
  });
  assert.equal(stripped.timeline[0].text, "");
  assert.equal(stripped.version, "");

  const longToolOutput = "x".repeat(MSG_CACHE_MAX_TOOL_CHARS + 50);
  const clipped = compactSessionDetailForIdb({
    id: "codex:s-tool",
    version: "v-tool",
    timeline: [{ seq: 1, kind: "assistant", text: "ok", tools: [{ name: "run", output: longToolOutput }] }],
  });
  assert.equal(clipped.version, "");
  assert.ok(clipped.timeline[0].tools[0].output.includes("[truncated]"));
});

test("IndexedDB CRUD isolates device scopes, deletes cleanly, and computes room fingerprints", async () => {
  const fakeIdb = createFakeIndexedDB();
  const opts = { indexedDB: fakeIdb };

  const ok = await putCachedSessionDetail(
    "dev:host-1",
    "codex:a",
    { id: "codex:a", version: "v1", timeline: [{ seq: 1, kind: "user", text: "hi host" }] },
    opts
  );
  assert.equal(ok, true);

  const hit = await getCachedSessionDetail("dev:host-1", "codex:a", opts);
  assert.equal(hit?.version, "v1");
  assert.equal(hit?.timeline?.[0]?.text, "hi host");

  // Scope isolation check.
  const crossDevice = await getCachedSessionDetail("dev:peer-2", "codex:a", opts);
  assert.equal(crossDevice, null);

  await putCachedRoomDetail(
    "dev:host-1",
    "room-1",
    {
      room: { id: "room-1", title: "Core", updatedAt: 10, token: "nope" },
      members: [{ id: "m1", peerToken: "nope" }],
      messages: [{ id: "msg-1", text: "yo", createdAt: 10 }],
    },
    opts
  );
  const roomHit = await getCachedRoomDetail("dev:host-1", "room-1", opts);
  assert.equal(roomHit?.room?.title, "Core");
  assert.equal("token" in roomHit.room, false);
  assert.equal("peerToken" in roomHit.members[0], false);
  const fp1 = computeRoomDetailFingerprint(roomHit);
  const fp2 = computeRoomDetailFingerprint(
    compactRoomDetailForIdb({
      ...roomHit,
      messages: [...roomHit.messages, { id: "msg-2", text: "next", createdAt: 20 }],
    })
  );
  assert.notEqual(fp1, fp2);

  await deleteCachedSessionDetail("dev:host-1", "codex:a", opts);
  assert.equal(await getCachedSessionDetail("dev:host-1", "codex:a", opts), null);

  await clearMsgCacheForScope("dev:host-1", opts);
  assert.equal(await getCachedRoomDetail("dev:host-1", "room-1", opts), null);
});

test("trimMsgCacheIfNeeded evicts oldest accessed records under count and byte budgets", async () => {
  const fakeIdb = createFakeIndexedDB();
  const opts = { indexedDB: fakeIdb };

  for (let i = 1; i <= 5; i += 1) {
    await putCachedSessionDetail(
      "dev:host-1",
      `codex:s-${i}`,
      { id: `codex:s-${i}`, version: `v${i}`, timeline: [{ seq: 1, kind: "assistant", text: "z".repeat(400) }] },
      opts
    );
    await new Promise((r) => setTimeout(r, 5));
  }
  const before = await getMsgCacheStats(opts);
  assert.equal(before.sessionCount, 5);

  const res = await trimMsgCacheIfNeeded({
    indexedDB: fakeIdb,
    maxSessions: 3,
    softCapBytes: 1024 * 1024,
    hardCapBytes: 2 * 1024 * 1024,
  });
  assert.equal(res.evicted, 2);

  const after = await getMsgCacheStats(opts);
  assert.equal(after.sessionCount, 3);
  assert.equal(await getCachedSessionDetail("dev:host-1", "codex:s-1", opts), null);
  assert.ok(await getCachedSessionDetail("dev:host-1", "codex:s-5", opts));
});
