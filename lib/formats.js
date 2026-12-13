// Turns raw chat events into a clean conversation, then into the export formats.
// Pure functions: no browser APIs, so they are easy to test.

export const EXPORTER = { name: "Reddit Chat Exporter", version: "1.0.0" };

const pad = (n, w = 2) => String(n).padStart(w, "0");

function shortId(userId) { return String(userId).replace(/^@/, "").split(":")[0]; }

export function localStamp(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** SillyTavern's own "humanized ISO" date style, as used by its chat importers. */
export function stDate(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}@${pad(d.getHours())}h${pad(d.getMinutes())}m${pad(d.getSeconds())}s${pad(d.getMilliseconds(), 3)}ms`;
}

function textOf(content) {
  if (!content || typeof content !== "object") return "";
  const body = typeof content.body === "string" ? content.body : "";
  switch (content.msgtype) {
    case "m.image": return `[Image]${body ? " " + body : ""}`;
    case "m.video": return `[Video]${body ? " " + body : ""}`;
    case "m.audio": return `[Audio]${body ? " " + body : ""}`;
    case "m.file": return `[File]${body ? " " + body : ""}`;
    default: return body;
  }
}

/**
 * @param {object} p
 * @param {object[]} p.events      raw events in any order
 * @param {string}   p.me          my Matrix user id
 * @param {Object<string,string>} p.members  user id -> display name
 * @param {string}   p.roomId
 * @param {string}   p.roomName
 * @param {{complete:boolean,text:string}} p.completeness
 */
export function buildConversation({ events, me, members = {}, roomId, roomName, completeness }) {
  // 1) apply edits: the newest edit of each message wins
  const edits = new Map();
  for (const ev of events) {
    const rel = ev.content && ev.content["m.relates_to"];
    if (rel && rel.rel_type === "m.replace" && rel.event_id && ev.content["m.new_content"]) {
      const prev = edits.get(rel.event_id);
      if (!prev || (ev.origin_server_ts || 0) >= prev.ts) edits.set(rel.event_id, { ts: ev.origin_server_ts || 0, content: ev.content["m.new_content"] });
    }
  }

  // 2) normal messages, skipping deleted ones and the edit events themselves
  const rows = [];
  events.forEach((ev, index) => {
    if (ev.unsigned && ev.unsigned.redacted_because) return;
    const rel = ev.content && ev.content["m.relates_to"];
    if (rel && rel.rel_type === "m.replace") return;
    if (!ev.content || Object.keys(ev.content).length === 0) return;
    const edit = edits.get(ev.event_id);
    const content = edit ? edit.content : ev.content;
    let text = ev.type === "m.sticker" ? `[Sticker]${ev.content.body ? " " + ev.content.body : ""}` : textOf(content);
    if (content.msgtype === "m.emote") text = `* ${members[ev.sender] || shortId(ev.sender)} ${text}`;
    if (!text || !text.trim()) return;
    rows.push({ ev, index, text, edited: !!edit });
  });

  // 3) chronological order (events arrive newest-first, so a larger index = older)
  rows.sort((a, b) => ((a.ev.origin_server_ts || 0) - (b.ev.origin_server_ts || 0)) || (b.index - a.index));

  const nameOf = (id) => members[id] || shortId(id);
  const messages = rows.map(({ ev, text, edited }) => ({
    id: ev.event_id,
    timestamp: ev.origin_server_ts || null,
    senderId: ev.sender,
    senderName: nameOf(ev.sender),
    isMe: ev.sender === me,
    text,
    edited,
    inThread: !!(ev.content["m.relates_to"] && ev.content["m.relates_to"].rel_type === "m.thread"),
  }));

  const ids = new Map();
  for (const m of messages) ids.set(m.senderId, { id: m.senderId, name: m.senderName, isMe: m.isMe });
  if (!ids.has(me)) ids.set(me, { id: me, name: nameOf(me), isMe: true });
  const participants = [...ids.values()];

  // the "main other person" is whoever else wrote the most
  const counts = new Map();
  for (const m of messages) if (!m.isMe) counts.set(m.senderId, (counts.get(m.senderId) || 0) + 1);
  const mainOther = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];

  return {
    roomId, roomName: roomName || "Conversation", me, participants, messages,
    mainOtherId: mainOther ? mainOther[0] : null,
    myName: nameOf(me),
    otherName: mainOther ? nameOf(mainOther[0]) : (roomName || "Character"),
    firstTs: messages.length ? messages[0].timestamp : null,
    lastTs: messages.length ? messages[messages.length - 1].timestamp : null,
    complete: !!(completeness && completeness.complete),
    completenessNote: (completeness && completeness.text) || "",
  };
}

// ---------------------------------------------------------------- exports ----

export function toSillyTavernJsonl(conv, { userName, characterName } = {}) {
  const user = (userName || conv.myName || "User").trim() || "User";
  const character = (characterName || conv.otherName || "Character").trim() || "Character";
  const created = conv.firstTs || Date.now();
  const lines = [{
    user_name: user,
    character_name: character,
    create_date: stDate(created),
    chat_metadata: {},
  }];
  for (const m of conv.messages) {
    const name = m.isMe ? user : (m.senderId === conv.mainOtherId ? character : m.senderName);
    lines.push({
      name,
      is_user: m.isMe,
      is_system: false,
      send_date: stDate(m.timestamp || created),
      mes: m.text,
      extra: {},
    });
  }
  return lines.map((o) => JSON.stringify(o)).join("\n") + "\n";
}

export function toJson(conv, { userName, characterName } = {}) {
  const user = (userName || conv.myName || "User").trim();
  const character = (characterName || conv.otherName || "Character").trim();
  return JSON.stringify({
    exportedBy: EXPORTER,
    exportedAt: new Date().toISOString(),
    source: "reddit-chat",
    conversation: {
      id: conv.roomId,
      name: conv.roomName,
      participants: conv.participants.map((p) => ({ id: p.id, name: p.isMe ? user : (p.id === conv.mainOtherId ? character : p.name), isMe: p.isMe })),
      messageCount: conv.messages.length,
      firstMessageAt: conv.firstTs ? new Date(conv.firstTs).toISOString() : null,
      lastMessageAt: conv.lastTs ? new Date(conv.lastTs).toISOString() : null,
      complete: conv.complete,
      completenessNote: conv.completenessNote,
    },
    messages: conv.messages.map((m) => ({
      id: m.id,
      timestamp: m.timestamp ? new Date(m.timestamp).toISOString() : null,
      sender: { id: m.senderId, name: m.isMe ? user : (m.senderId === conv.mainOtherId ? character : m.senderName), isMe: m.isMe },
      text: m.text,
      edited: m.edited,
      inThread: m.inThread,
    })),
  }, null, 2) + "\n";
}

export function toTxt(conv, { userName, characterName } = {}) {
  const user = (userName || conv.myName || "User").trim();
  const character = (characterName || conv.otherName || "Character").trim();
  const head = [
    `Reddit chat: ${conv.roomName}`,
    `Messages: ${conv.messages.length}`,
    conv.firstTs ? `From ${localStamp(conv.firstTs)} to ${localStamp(conv.lastTs)}` : "No timestamps available",
    `Status: ${conv.completenessNote}`,
    `Exported ${localStamp(Date.now())} with ${EXPORTER.name}`,
    "",
    "=".repeat(60),
    "",
  ];
  const body = conv.messages.map((m) => {
    const name = m.isMe ? user : (m.senderId === conv.mainOtherId ? character : m.senderName);
    const stamp = m.timestamp ? `[${localStamp(m.timestamp)}] ` : "";
    const [first, ...rest] = m.text.split(/\r?\n/);
    return [`${stamp}${name}: ${first}`, ...rest.map((l) => "    " + l)].join("\n");
  });
  return head.join("\n") + body.join("\n") + "\n";
}

export function safeFileName(text) {
  return String(text || "chat").normalize("NFKD").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 40) || "chat";
}

export function fileName(conv, ext) {
  const d = new Date();
  return `reddit-chat_${safeFileName(conv.roomName)}_${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.${ext}`;
}
