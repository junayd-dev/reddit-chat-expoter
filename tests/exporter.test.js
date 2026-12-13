import test from "node:test";
import assert from "node:assert/strict";
import { makeFakeServer } from "./fake-matrix.js";
import { MatrixClient } from "../lib/matrix.js";
import { collectRoomEvents, getJoinedMembers, describeOutcome, extractRoomId, MODES } from "../lib/exporter.js";
import { buildConversation, toSillyTavernJsonl, toJson, toTxt, stDate, fileName } from "../lib/formats.js";

const ME = "@t2_me:reddit.com";
const THEM = "@t2_them:reddit.com";
const ROOM = "!room:reddit.com";
const noSleep = async () => {};
const DAY = 86_400_000;
const T0 = Date.UTC(2025, 0, 10, 12, 0, 0);

let n = 0;
const msg = (sender, body, ts, extra = {}) => ({ event_id: `$m${++n}`, sender, type: "m.room.message", origin_server_ts: ts, content: { msgtype: "m.text", body }, ...extra });

// newest-first, like a real server
function history(list) { return [...list].sort((a, b) => b.origin_server_ts - a.origin_server_ts); }

async function setup(events, opts = {}) {
  const fake = makeFakeServer({ me: ME, rooms: { [ROOM]: { events, members: [[ME, "Me"], [THEM, "Alice"]] } }, ...opts });
  const base = await fake.start();
  const tokenRef = { t: "good" };
  const client = new MatrixClient({ getToken: () => tokenRef.t, baseUrl: base, sleep: noSleep });
  return { fake, client, tokenRef, stop: () => fake.stop() };
}

async function exportAll(client, mode = MODES.ENTIRE, extra = {}) {
  const members = await getJoinedMembers(client, ROOM); // names first, like the real interface
  const outcome = await collectRoomEvents({ client, roomId: ROOM, mode, ...extra });
  const completeness = describeOutcome(outcome, outcome.events.length, mode);
  const conv = buildConversation({ events: outcome.events, me: ME, members, roomId: ROOM, roomName: "Alice", completeness });
  return { outcome, conv, completeness };
}

test("exports both participants, correct senders, chronological, across several days", async () => {
  const evs = history([
    msg(THEM, "Hi there", T0),
    msg(ME, "Hello!", T0 + 60_000),
    msg(THEM, "How was your day?", T0 + DAY),
    msg(ME, "Great, thanks", T0 + DAY + 1000),
    msg(THEM, "Good morning", T0 + 3 * DAY),
  ]);
  const { client, stop } = await setup(evs);
  const { conv, outcome } = await exportAll(client);
  assert.equal(outcome.complete, true);
  assert.deepEqual(conv.messages.map((m) => m.text), ["Hi there", "Hello!", "How was your day?", "Great, thanks", "Good morning"]);
  assert.deepEqual(conv.messages.map((m) => m.isMe), [false, true, false, true, false]);
  assert.equal(conv.messages[0].senderName, "Alice");
  assert.equal(conv.myName, "Me");
  assert.equal(conv.otherName, "Alice");
  assert.ok(conv.lastTs - conv.firstTs >= 3 * DAY);
  await stop();
});

test("pages through a long conversation without duplicates or gaps", async () => {
  const list = [];
  for (let i = 0; i < 1234; i++) list.push(msg(i % 2 ? ME : THEM, `message ${i}`, T0 + i * 1000));
  const { client, stop } = await setup(history(list));
  const progress = [];
  const { conv, outcome } = await exportAll(client, MODES.ENTIRE, { onProgress: (p) => progress.push(p.count) });
  assert.equal(conv.messages.length, 1234);
  assert.equal(new Set(conv.messages.map((m) => m.id)).size, 1234);
  assert.equal(conv.messages[0].text, "message 0");
  assert.equal(conv.messages[1233].text, "message 1233");
  assert.equal(outcome.complete, true);
  assert.ok(progress.length >= 12 && progress[progress.length - 1] === 1234, "progress reported");
  await stop();
});

test("duplicate events returned by the server are collapsed", async () => {
  const a = msg(ME, "same", T0);
  const { client, stop } = await setup([a, { ...a }, msg(THEM, "other", T0 + 1)].sort((x, y) => y.origin_server_ts - x.origin_server_ts));
  const { conv } = await exportAll(client);
  assert.equal(conv.messages.filter((m) => m.text === "same").length, 1);
  await stop();
});

test("keeps emoji, line breaks, quotes and non-Latin text exactly", async () => {
  const tricky = "Line one\nLine two 😀👍🏽\n\"quoted\" \\ backslash\nहिन्दी  日本語  العربية\n\ttabbed";
  const { client, stop } = await setup(history([msg(ME, tricky, T0), msg(THEM, "ok 🙂", T0 + 1)]));
  const { conv } = await exportAll(client);
  assert.equal(conv.messages[0].text, tricky);
  const jsonl = toSillyTavernJsonl(conv, {});
  const lines = jsonl.trim().split("\n");
  assert.equal(JSON.parse(lines[1]).mes, tricky, "survives the JSONL round trip");
  assert.equal(lines.length, 3, "newlines inside messages never break a JSONL record");
  assert.equal(JSON.parse(toJson(conv)).messages[0].text, tricky);
  await stop();
});

test("deleted messages are skipped, edits are applied, media gets a placeholder", async () => {
  const orig = msg(ME, "typo here", T0);
  const edit = msg(ME, "* fixed text", T0 + 5, { content: { msgtype: "m.text", body: "* fixed text", "m.new_content": { msgtype: "m.text", body: "fixed text" }, "m.relates_to": { rel_type: "m.replace", event_id: orig.event_id } } });
  const gone = msg(THEM, "", T0 + 10, { content: {}, unsigned: { redacted_because: { type: "m.room.redaction" } } });
  const img = msg(THEM, "cat.png", T0 + 20, { content: { msgtype: "m.image", body: "cat.png" } });
  const { client, stop } = await setup(history([orig, edit, gone, img]));
  const { conv } = await exportAll(client);
  assert.deepEqual(conv.messages.map((m) => m.text), ["fixed text", "[Image] cat.png"]);
  assert.equal(conv.messages[0].edited, true);
  await stop();
});

test("missing timestamps do not crash any format", async () => {
  const noTs = { event_id: "$x1", sender: THEM, type: "m.room.message", content: { msgtype: "m.text", body: "no time" } };
  const { client, stop } = await setup([noTs]);
  const { conv } = await exportAll(client);
  assert.equal(conv.messages.length, 1);
  assert.doesNotThrow(() => { toSillyTavernJsonl(conv); toJson(conv); toTxt(conv); });
  assert.equal(JSON.parse(toJson(conv)).messages[0].timestamp, null);
  await stop();
});

test("latest-messages mode stops early and says it is not the whole chat", async () => {
  const list = []; for (let i = 0; i < 700; i++) list.push(msg(i % 2 ? ME : THEM, `m${i}`, T0 + i));
  const { client, stop } = await setup(history(list));
  const { conv, outcome, completeness } = await exportAll(client, MODES.LATEST);
  assert.equal(outcome.reason, "limit");
  assert.ok(conv.messages.length >= 200 && conv.messages.length < 700);
  assert.equal(completeness.complete, false);
  assert.equal(conv.messages[conv.messages.length - 1].text, "m699", "newest message is included");
  await stop();
});

test("a stop request returns what was collected and reports INCOMPLETE", async () => {
  const list = []; for (let i = 0; i < 1000; i++) list.push(msg(ME, `m${i}`, T0 + i));
  const { client, stop } = await setup(history(list));
  const ac = new AbortController();
  const { conv, outcome, completeness } = await exportAll(client, MODES.ENTIRE, { signal: ac.signal, onProgress: (p) => { if (p.pages === 3) ac.abort(); } });
  assert.equal(outcome.reason, "stopped");
  assert.equal(completeness.complete, false);
  assert.ok(conv.messages.length >= 300 && conv.messages.length < 1000);
  assert.match(toTxt(conv), /Incomplete/);
  assert.equal(JSON.parse(toJson(conv)).conversation.complete, false);
  await stop();
});

test("expired session mid-export keeps partial data and says why", async () => {
  const list = []; for (let i = 0; i < 600; i++) list.push(msg(ME, `m${i}`, T0 + i));
  const { fake, client, stop } = await setup(history(list));
  const { conv, outcome } = await exportAll(client, MODES.ENTIRE, { onProgress: (p) => { if (p.pages === 2) fake.cfg.validTokens.clear(); } });
  assert.equal(outcome.reason, "auth");
  assert.ok(conv.messages.length >= 100);
  assert.match(conv.completenessNote, /session expired/);
  await stop();
});

test("rate limits are waited out and the export still completes", async () => {
  // the fake limits redactions only, so emulate by wrapping fetch
  const list = []; for (let i = 0; i < 350; i++) list.push(msg(ME, `m${i}`, T0 + i));
  const { fake, client, stop } = await setup(history(list));
  const realFetch = client.fetchImpl; let calls = 0;
  client.fetchImpl = async (url, init) => {
    if (/messages/.test(url) && ++calls === 2) return new Response(JSON.stringify({ errcode: "M_LIMIT_EXCEEDED", retry_after_ms: 5 }), { status: 429 });
    return realFetch(url, init);
  };
  const { conv, outcome } = await exportAll(client);
  assert.equal(outcome.complete, true);
  assert.equal(conv.messages.length, 350);
  await stop();
});

test("export is read-only: only GET requests are ever made", async () => {
  const { fake, client, stop } = await setup(history([msg(ME, "a", T0), msg(THEM, "b", T0 + 1)]));
  const methods = []; const realFetch = client.fetchImpl;
  client.fetchImpl = (u, i) => { methods.push(i.method); return realFetch(u, i); };
  await exportAll(client);
  assert.ok(methods.length > 0 && methods.every((m) => m === "GET"), `methods: ${methods}`);
  assert.equal(fake.cfg.log.redacts.length + fake.cfg.log.leaves.length, 0);
  await stop();
});

test("SillyTavern JSONL has the real structure", async () => {
  const { client, stop } = await setup(history([msg(THEM, "Hello", T0), msg(ME, "Hi!", T0 + 1000), msg(THEM, "Bye", T0 + 2000)]));
  const { conv } = await exportAll(client);
  const out = toSillyTavernJsonl(conv, { userName: "Sam", characterName: "Alice (RP)" });
  assert.ok(out.endsWith("\n"));
  const rows = out.trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(Object.keys(rows[0]).sort(), ["character_name", "chat_metadata", "create_date", "user_name"]);
  assert.equal(rows[0].user_name, "Sam");
  assert.equal(rows[0].character_name, "Alice (RP)");
  assert.match(rows[0].create_date, /^\d{4}-\d\d-\d\d@\d\dh\d\dm\d\ds\d{3}ms$/);
  assert.deepEqual(rows.slice(1).map((r) => [r.name, r.is_user, r.mes]), [["Alice (RP)", false, "Hello"], ["Sam", true, "Hi!"], ["Alice (RP)", false, "Bye"]]);
  for (const r of rows.slice(1)) {
    assert.equal(typeof r.send_date, "string"); assert.equal(r.is_system, false); assert.deepEqual(r.extra, {});
  }
  assert.equal(rows[1].send_date, stDate(T0));
  await stop();
});

test("group chats keep each other participant's own name", async () => {
  const bob = "@t2_bob:reddit.com";
  const fake = makeFakeServer({ me: ME, rooms: { [ROOM]: { events: history([msg(THEM, "a", T0), msg(bob, "b", T0 + 1), msg(THEM, "c", T0 + 2), msg(ME, "d", T0 + 3)]), members: [[ME, "Me"], [THEM, "Alice"], [bob, "Bob"]] } } });
  const base = await fake.start();
  const client = new MatrixClient({ getToken: () => "good", baseUrl: base, sleep: noSleep });
  const { conv } = await exportAll(client);
  const rows = toSillyTavernJsonl(conv, { characterName: "Alice" }).trim().split("\n").slice(1).map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => r.name), ["Alice", "Bob", "Alice", "Me"]);
  await fake.stop();
});

test("JSON and TXT are clean and readable", async () => {
  const { client, stop } = await setup(history([msg(THEM, "first\nsecond line", T0), msg(ME, "reply", T0 + 60000)]));
  const { conv } = await exportAll(client);
  const j = JSON.parse(toJson(conv));
  assert.equal(j.conversation.messageCount, 2);
  assert.equal(j.conversation.complete, true);
  assert.deepEqual(j.messages.map((m) => m.sender.isMe), [false, true]);
  const t = toTxt(conv);
  assert.match(t, /Alice: first\n {4}second line/);
  assert.match(t, /Me: reply/);
  assert.match(fileName(conv, "txt"), /^reddit-chat_Alice_\d{4}-\d\d-\d\d\.txt$/);
  await stop();
});

test("room id detection from a Reddit address", () => {
  assert.equal(extractRoomId("https://www.reddit.com/chat/room/!AbC123:reddit.com"), "!AbC123:reddit.com");
  assert.equal(extractRoomId("https://www.reddit.com/chat/room/%21AbC123%3Areddit.com"), "!AbC123:reddit.com");
  assert.equal(extractRoomId("https://www.reddit.com/r/firefox/"), null);
  assert.equal(extractRoomId(null), null);
});
