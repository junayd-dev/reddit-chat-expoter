// Reddit Chat Exporter - the popup. All Reddit text is inserted with textContent
// (never innerHTML), and nothing is ever sent anywhere except to Reddit.

import { DEFAULT_HOMESERVER, MatrixClient, AuthError, NetworkError } from "../lib/matrix.js";
import { collectRoomEvents, getJoinedMembers, describeOutcome, extractRoomId, MODES, LATEST_LIMIT } from "../lib/exporter.js";
import { buildConversation, toSillyTavernJsonl, toJson, toTxt, fileName, localStamp } from "../lib/formats.js";

const api = globalThis.browser ?? globalThis.chrome;
const $ = (s) => document.querySelector(s);

const REDDIT_CHAT_URL = "https://www.reddit.com/chat";
const ORIGINS = ["https://*.redditspace.com/*", "https://www.reddit.com/*", "https://reddit.com/*"];

const state = {
  token: null, capturedAt: null, host: null, diag: null, hasPerm: true,
  me: null, rooms: [], selectedId: null,
  running: false, abort: null, openedTab: false,
  conv: null, outcome: null,
};
const client = new MatrixClient({ getToken: () => state.token });

// ------------------------------------------------------------------ utils ----

function ago(ts) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}
function showBanner(kind, title, message) {
  const el = $("#banner");
  el.className = `banner ${kind}`;
  el.replaceChildren();
  const b = document.createElement("b"); b.textContent = title; el.append(b);
  if (message) el.append(" " + message);
  el.hidden = false;
}
const clearBanner = () => { $("#banner").hidden = true; };

function explain(err) {
  if (err instanceof AuthError) return ["Reddit chat session not available.", "Open or refresh the Reddit Chat tab (F5), wait for your chats to load, then try again."];
  if (err instanceof NetworkError) return ["No connection to Reddit.", err.message];
  return ["Reddit refused the request.", err && err.message ? err.message : String(err)];
}

// ------------------------------------------------------------- connection ----

function diagLine() {
  const d = state.diag;
  const seen = d ? (d.seen || 0) + (d.pageSeen || 0) : 0;
  return seen ? `Saw ${seen} chat request(s) from Reddit, ${(d.withAuth || 0) + (d.pageWithAuth || 0)} with a login header.` : "No requests from Reddit's chat seen yet.";
}
function diagDetails() {
  const d = state.diag || {};
  const hosts = Object.entries(d.hosts || {}).sort((a, b) => b[1] - a[1]).map(([h, n]) => `${h} (${n})`).join(", ");
  const v = api.runtime.getManifest ? api.runtime.getManifest().version : "?";
  return [
    `Reddit Chat Exporter ${v}`, `Browser: ${navigator.userAgent}`,
    `Site access granted: ${state.hasPerm}`, `Session detected: ${!!state.token}`,
    `Chat server: ${state.host || "(none yet)"}`,
    `Requests seen by browser monitor: ${d.seen || 0} (login header: ${d.withAuth || 0})`,
    `Requests seen inside Reddit page: ${d.pageSeen || 0} (login header: ${d.pageWithAuth || 0})`,
    `Reddit hosts contacted: ${hosts || "(none)"}`,
  ].join("\n");
}
function renderConnection() {
  $("#dot").className = state.token ? "dot on" : "dot";
  $("#conn-text").textContent = state.token
    ? `Reddit chat session detected${state.capturedAt ? " " + ago(state.capturedAt) : ""}.`
    : "Not connected. Open Reddit Chat so this extension can see your session.";
  $("#diag").textContent = state.token ? "" : diagLine();
  $("#diag-pre").textContent = diagDetails();
  $("#perm-box").hidden = state.hasPerm;
}
async function checkPermission() {
  try { state.hasPerm = await api.permissions.contains({ origins: ORIGINS }); } catch (_) { state.hasPerm = true; }
  renderConnection();
  return state.hasPerm;
}
async function grantPermission() {
  try { await api.permissions.request({ origins: ORIGINS }); } catch (err) { showBanner("error", "Could not ask for permission.", err.message); }
  if (await checkPermission()) showBanner("ok", "Access allowed.", "Now open Reddit Chat, press F5 on it, and load your conversations.");
}
async function initToken() {
  try {
    const s = await api.storage.session.get(["token", "capturedAt", "host", "diag"]);
    state.token = s.token || null; state.capturedAt = s.capturedAt || null; state.host = s.host || null; state.diag = s.diag || null;
  } catch (_) { /* ignore */ }
  await checkPermission();
  api.storage.onChanged.addListener((c, area) => {
    if (area !== "session") return;
    if (c.token) state.token = c.token.newValue || null;
    if (c.capturedAt) state.capturedAt = c.capturedAt.newValue || null;
    if (c.host) state.host = c.host.newValue || null;
    if (c.diag) state.diag = c.diag.newValue || null;
    renderConnection();
  });
  setInterval(renderConnection, 20000);
}
const syncClient = () => { client.baseUrl = (state.host || DEFAULT_HOMESERVER).replace(/\/+$/, ""); };
async function waitForToken(ms) {
  const end = Date.now() + ms;
  while (!state.token && Date.now() < end) await new Promise((r) => setTimeout(r, 400));
  return !!state.token;
}

// ----------------------------------------------------------- conversations ----

function renderRooms() {
  const sel = $("#chat");
  sel.replaceChildren();
  const joined = state.rooms.filter((r) => r.kind === "joined");
  if (!joined.length) {
    const o = document.createElement("option"); o.textContent = "No conversations found"; sel.append(o);
    sel.disabled = true; state.selectedId = null;
  } else {
    const first = document.createElement("option"); first.value = ""; first.textContent = "Choose a conversation…"; sel.append(first);
    for (const r of joined) {
      const o = document.createElement("option");
      o.value = r.roomId; o.textContent = r.name;
      sel.append(o);
    }
    sel.disabled = false;
    sel.value = state.selectedId || "";
  }
  updateButtons();
}
function updateButtons() {
  const ready = !!state.selectedId && !state.running;
  $("#btn-latest").disabled = !ready;
  $("#btn-entire").disabled = !ready;
  for (const id of ["#btn-load", "#btn-detect", "#chat"]) if (id !== "#chat") $(id).disabled = state.running;
}

async function loadConversations() {
  if (state.running) return false;
  clearBanner();
  const btn = $("#btn-load"); btn.disabled = true; btn.textContent = "Loading…";
  try {
    if (!(await checkPermission())) { showBanner("error", "Permission needed.", "Press Allow access first."); return false; }
    if (!state.token) {
      if (!state.openedTab) { state.openedTab = true; await api.tabs.create({ url: REDDIT_CHAT_URL, active: false }); }
      showBanner("warn", "Waiting for Reddit Chat…", "Opened it in a background tab. Log in there if asked. Waiting up to 40 seconds.");
      if (!(await waitForToken(40000))) {
        showBanner("error", "No Reddit chat session detected.", "Make sure you are logged in, in a normal (not private) window, your chat list has loaded, then press F5 on that tab and try again. See Troubleshooting below.");
        return false;
      }
      clearBanner();
    }
    syncClient();
    const { me, rooms } = await client.listRooms();
    state.me = me; state.rooms = rooms;
    renderRooms();
    return true;
  } catch (err) {
    const [t, m] = explain(err); showBanner("error", t, m);
    return false;
  } finally {
    btn.disabled = false; btn.textContent = "Load conversations";
    updateButtons();
  }
}

async function detectCurrent() {
  clearBanner();
  if (!state.rooms.length && !(await loadConversations())) return;
  let tabs = [];
  try { tabs = await api.tabs.query({ url: ["https://www.reddit.com/*", "https://reddit.com/*"] }); } catch (_) { /* no access */ }
  tabs.sort((a, b) => (b.active - a.active) || ((b.lastAccessed || 0) - (a.lastAccessed || 0)));
  const known = new Set(state.rooms.map((r) => r.roomId));
  for (const tab of tabs) {
    const id = extractRoomId(tab.url);
    if (id && known.has(id)) {
      state.selectedId = id; $("#chat").value = id; updateButtons();
      const room = state.rooms.find((r) => r.roomId === id);
      $("#detect-msg").textContent = `Detected: ${room.name}`;
      return;
    }
  }
  $("#detect-msg").textContent = "Could not tell which chat is open in your Reddit tab. Please choose it from the list.";
}

// ----------------------------------------------------------------- export ----

function userNames() {
  return { userName: $("#name-user").value.trim(), characterName: $("#name-char").value.trim() };
}

async function startExport(mode) {
  if (state.running || !state.selectedId) return;
  const room = state.rooms.find((r) => r.roomId === state.selectedId);
  clearBanner();
  syncClient();
  state.running = true; state.abort = new AbortController();
  state.conv = null; state.outcome = null;
  $("#result").hidden = true;
  $("#btn-stop").hidden = false; $("#progress-wrap").hidden = false;
  const bar = $("#bar");
  if (mode === MODES.LATEST) { bar.max = LATEST_LIMIT; bar.value = 0; } else { bar.removeAttribute("value"); bar.removeAttribute("max"); }
  $("#progress-text").textContent = "Starting…";
  updateButtons();

  try {
    const members = await getJoinedMembers(client, room.roomId, { signal: state.abort.signal });
    const outcome = await collectRoomEvents({
      client, roomId: room.roomId, mode, signal: state.abort.signal,
      onProgress: ({ count, oldestTs }) => {
        if (mode === MODES.LATEST) bar.value = Math.min(count, LATEST_LIMIT);
        $("#progress-text").textContent = `${count} message${count === 1 ? "" : "s"} collected` + (oldestTs ? ` · back to ${localStamp(oldestTs).slice(0, 10)}` : "");
      },
    });
    const completeness = describeOutcome(outcome, outcome.events.length, mode);
    state.outcome = outcome;
    state.conv = buildConversation({ events: outcome.events, me: state.me, members, roomId: room.roomId, roomName: room.name, completeness });
    showResult();
  } catch (err) {
    // names lookup failed or was interrupted before anything was collected
    if (err && err.name === "AbortedError") showBanner("warn", "Stopped.", "Nothing was collected.");
    else { const [t, m] = explain(err); showBanner("error", t, m); }
  } finally {
    state.running = false; state.abort = null;
    $("#btn-stop").hidden = true; $("#progress-wrap").hidden = true;
    updateButtons();
  }
}

function showResult() {
  const c = state.conv;
  $("#result").hidden = false;
  const st = $("#status");
  st.textContent = c.completenessNote;
  st.className = `status ${c.complete ? "ok" : "warn"}`;
  $("#stats").textContent = c.messages.length
    ? `${c.messages.length} messages · ${c.participants.length} participant(s) · ${localStamp(c.firstTs)} to ${localStamp(c.lastTs)}`
    : "No messages were found.";
  $("#name-user").placeholder = c.myName;
  $("#name-char").placeholder = c.otherName;
  renderPreview();
  const none = c.messages.length === 0;
  for (const id of ["#dl-jsonl", "#dl-json", "#dl-txt"]) $(id).disabled = none;
}

function renderPreview() {
  const ol = $("#preview"); ol.replaceChildren();
  const msgs = state.conv.messages;
  const { userName, characterName } = userNames();
  const show = msgs.length <= 300 ? msgs.map((m, i) => ({ m, i })) : [...msgs.slice(0, 150).map((m, i) => ({ m, i })), null, ...msgs.slice(-150).map((m, i) => ({ m, i: msgs.length - 150 + i }))];
  for (const item of show) {
    const li = document.createElement("li");
    if (!item) { li.className = "gap"; li.textContent = `… ${msgs.length - 300} more messages …`; ol.append(li); continue; }
    const { m } = item;
    li.className = m.isMe ? "me" : "";
    const who = document.createElement("span"); who.className = "who";
    who.textContent = m.isMe ? (userName || state.conv.myName) : (m.senderId === state.conv.mainOtherId ? (characterName || state.conv.otherName) : m.senderName);
    const when = document.createElement("span"); when.className = "when"; when.textContent = m.timestamp ? localStamp(m.timestamp) : "";
    const text = document.createElement("div"); text.textContent = m.text.length > 400 ? m.text.slice(0, 400) + "…" : m.text;
    li.append(who, when, text); ol.append(li);
  }
}

function download(kind) {
  if (!state.conv) return;
  const names = userNames();
  const map = {
    jsonl: [toSillyTavernJsonl(state.conv, names), "application/jsonl", "jsonl"],
    json: [toJson(state.conv, names), "application/json", "json"],
    txt: [toTxt(state.conv, names), "text/plain", "txt"],
  };
  const [text, mime, ext] = map[kind];
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url; a.download = fileName(state.conv, ext);
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  showBanner("ok", "Download started.", `Saved as ${a.download}. If nothing appears, check your Downloads folder, or use "Open in a tab" and try again.`);
}

// ------------------------------------------------------------------- init ----

function bind() {
  if (new URLSearchParams(location.search).has("tab")) { document.body.classList.add("tabbed"); $("#popout").hidden = true; }
  $("#popout").addEventListener("click", async (e) => { e.preventDefault(); await api.tabs.create({ url: api.runtime.getURL("popup/popup.html?tab=1") }); window.close(); });
  $("#btn-open").addEventListener("click", () => api.tabs.create({ url: REDDIT_CHAT_URL }));
  $("#btn-grant").addEventListener("click", grantPermission);
  $("#btn-load").addEventListener("click", loadConversations);
  $("#btn-detect").addEventListener("click", detectCurrent);
  $("#chat").addEventListener("change", (e) => { state.selectedId = e.target.value || null; $("#detect-msg").textContent = ""; updateButtons(); });
  $("#btn-latest").addEventListener("click", () => startExport(MODES.LATEST));
  $("#btn-entire").addEventListener("click", () => startExport(MODES.ENTIRE));
  $("#btn-stop").addEventListener("click", () => { if (state.abort) state.abort.abort(); });
  $("#dl-jsonl").addEventListener("click", () => download("jsonl"));
  $("#dl-json").addEventListener("click", () => download("json"));
  $("#dl-txt").addEventListener("click", () => download("txt"));
  $("#name-user").addEventListener("input", () => state.conv && renderPreview());
  $("#name-char").addEventListener("input", () => state.conv && renderPreview());
  $("#btn-copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(diagDetails()); showBanner("ok", "Copied.", ""); } catch (_) { showBanner("warn", "Could not copy.", "Select the text and press Ctrl+C."); }
  });
  window.addEventListener("beforeunload", (e) => { if (state.running) { e.preventDefault(); e.returnValue = ""; } });
}

bind();
initToken();
updateButtons();
