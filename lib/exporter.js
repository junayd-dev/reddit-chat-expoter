// Read-only collection of a conversation's history. Nothing here sends,
// edits or deletes anything: it only uses GET requests.

import { AbortedError, AuthError, NetworkError, RateLimitError, MatrixError } from "./matrix.js";

const enc = encodeURIComponent;

export const MODES = { LATEST: "latest", ENTIRE: "entire" };
export const LATEST_LIMIT = 200;
const MAX_PAGES = 5000;

/** Pull the Matrix room id out of a Reddit chat web address, if it contains one. */
export function extractRoomId(url) {
  if (!url) return null;
  let text = String(url);
  try { text = decodeURIComponent(text); } catch (_) { /* keep raw */ }
  const m = /(![A-Za-z0-9._~=-]+:[A-Za-z0-9.-]+)/.exec(text);
  return m ? m[1] : null;
}

/** user id -> display name for everyone currently in the room. */
export async function getJoinedMembers(client, roomId, { signal } = {}) {
  try {
    const data = await client.request("GET", `/_matrix/client/v3/rooms/${enc(roomId)}/joined_members`, { signal });
    const out = {};
    for (const [id, m] of Object.entries((data && data.joined) || {})) {
      if (m && m.display_name) out[id] = m.display_name;
    }
    return out;
  } catch (err) {
    if (err instanceof AuthError || err instanceof AbortedError || err instanceof RateLimitError || err instanceof NetworkError) throw err;
    return {}; // names are a nicety; fall back to user ids
  }
}

/**
 * Page backwards through a conversation (newest to oldest).
 * Never throws for network/auth/rate problems: it returns what it got so far
 * and says honestly why it stopped.
 *
 * @returns {{events:object[], complete:boolean, reason:string, detail:string}}
 *   reason: "start" | "limit" | "stopped" | "auth" | "rate" | "network" | "error" | "too-long"
 */
export async function collectRoomEvents({
  client, roomId, mode = MODES.ENTIRE, signal, onProgress = () => {}, pageSize = 100, latestLimit = LATEST_LIMIT,
}) {
  const events = [];
  const seen = new Set();
  let from;
  let triedToken = false;
  let pages = 0;
  const filter = JSON.stringify({ types: ["m.room.message", "m.sticker"] });

  const finish = (complete, reason, detail = "") => ({ events, complete, reason, detail });

  try {
    for (; pages < MAX_PAGES; pages++) {
      const query = { dir: "b", limit: String(pageSize), filter };
      if (from) query.from = from;
      let data;
      try {
        data = await client.request("GET", `/_matrix/client/v3/rooms/${enc(roomId)}/messages`, { query, signal });
      } catch (err) {
        if (!from && !triedToken && err instanceof MatrixError && err.status === 400) {
          triedToken = true;
          from = await client._freshSyncToken(signal);
          pages--;
          continue;
        }
        throw err;
      }

      const chunk = Array.isArray(data.chunk) ? data.chunk : [];
      for (const ev of chunk) {
        if (!ev || typeof ev.event_id !== "string" || seen.has(ev.event_id)) continue;
        if (ev.type !== "m.room.message" && ev.type !== "m.sticker") continue;
        seen.add(ev.event_id);
        events.push(ev);
      }
      const oldest = events.reduce((min, e) => Math.min(min, e.origin_server_ts || min), Infinity);
      onProgress({ count: events.length, pages: pages + 1, oldestTs: Number.isFinite(oldest) ? oldest : null });

      if (!data.end || data.end === from) return finish(true, "start");
      if (mode === MODES.LATEST && events.length >= latestLimit) return finish(false, "limit");
      from = data.end;
    }
    return finish(false, "too-long", "Stopped after an unusually large number of pages.");
  } catch (err) {
    if (err instanceof AbortedError) return finish(false, "stopped");
    if (err instanceof AuthError) return finish(false, "auth");
    if (err instanceof RateLimitError) return finish(false, "rate");
    if (err instanceof NetworkError) return finish(false, "network");
    return finish(false, "error", err && err.message ? err.message : String(err));
  }
}

/** Plain-English completeness statement for the interface and the exported files. */
export function describeOutcome(outcome, count, mode) {
  const n = `${count} message${count === 1 ? "" : "s"}`;
  switch (outcome.reason) {
    case "start":
      return { complete: true, text: `Complete. Reached the beginning of the conversation that Reddit returns (${n}).` };
    case "limit":
      return { complete: false, text: `Latest messages only (${n}). Older messages exist and were not requested.` };
    case "stopped":
      return { complete: false, text: `Incomplete. You stopped the export after ${n}.` };
    case "auth":
      return { complete: false, text: `Incomplete. Your Reddit chat session expired after ${n}. Refresh the Reddit Chat tab (F5) and export again.` };
    case "rate":
      return { complete: false, text: `Incomplete. Reddit kept asking us to slow down (${n} so far). Wait a few minutes and export again.` };
    case "network":
      return { complete: false, text: `Incomplete. The connection to Reddit was lost after ${n}.` };
    case "too-long":
      return { complete: false, text: `Incomplete. ${outcome.detail} (${n}).` };
    default:
      return { complete: false, text: `Incomplete. Reddit returned an error after ${n}: ${outcome.detail || "unknown error"}` };
  }
}
