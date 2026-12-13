# Reddit Chat Exporter

A browser extension that exports **your own** Reddit chat conversations to:

* **SillyTavern JSONL**: a chat file you can import into SillyTavern
* **JSON**: clean, structured data
* **TXT**: a readable transcript

Firefox is the main target; Chrome is supported from the same code. Everything runs locally. Nothing is uploaded anywhere.

> **Status:** tested against a simulated Reddit chat server (20 automated tests plus a click-through of the real popup), not against a live Reddit account. A companion extension that uses the same connection method (Reddit Chat Sweeper) has been confirmed working on live Reddit. **Please export one short chat first and check the result.** Reddit's chat interface is unofficial and can change.

---

## How it works (and how it differs from "scrolling the page")

The original brief was to read messages from Reddit's web page by scrolling. This extension does **not** do that, on purpose:

* Reddit Chat is a standard **Matrix** chat service. The extension asks Reddit's chat server for your conversation history (read-only `GET` requests) using the same logged-in session your Reddit tab already uses.
* That returns **exact** senders, **exact** timestamps and the **complete** history, with no page scrolling, no virtualized lists to chase, and no CSS selectors that break whenever Reddit redesigns its page.
* It never sends, edits or deletes anything. This is enforced by a test: every request the exporter makes must be a `GET`.

**"Export loaded messages" vs "Export entire chat":** because nothing depends on what is visible on screen, the two modes are:

* **Export latest messages:** the most recent ~200 messages (quick).
* **Export entire accessible chat:** everything Reddit's server returns, oldest included.

The result always states whether it is **Complete** (reached the beginning of the conversation) or **Incomplete**, and why (stopped, session expired, rate limit, network). That statement is also written into the JSON and TXT files.

---

## Install in Firefox (Windows, about 2 minutes)

Needs **Firefox 140 or newer**.

1. Download the Firefox package and **Extract All** it. Open the folder until you see `manifest.json`.
2. In Firefox, open `about:debugging` → **This Firefox** → **Load Temporary Add-on…**
3. Select `manifest.json`.
4. Click the puzzle-piece icon in the toolbar and pin **Reddit Chat Exporter**.

Firefox removes temporary add-ons when it closes; repeat steps 2 to 3 after a restart. Use a normal window, not a private one.

### Packaging for Firefox (for publishing)

1. Set your own add-on ID in `manifest.json` (`browser_specific_settings.gecko.id`). It is permanent once published.
2. Run `node scripts/build.mjs`, then zip the **contents** of `dist/firefox` (so `manifest.json` is at the top of the zip).
3. Upload that zip at addons.mozilla.org (Developer Hub) for signing.

## Install in Chrome

1. Run `node scripts/build.mjs`, or download the Chrome package. (It uses `manifest.chrome.json`, saved as `manifest.json`.)
2. Open `chrome://extensions`, switch on **Developer mode**, click **Load unpacked**, and choose the `dist/chrome` folder.

**Compatibility differences**

| | Firefox | Chrome |
|---|---|---|
| Manifest | `manifest.json` (event page, Firefox settings) | `manifest.chrome.json` (service worker) |
| Minimum version | 140 | 111 |
| Icons | PNG | PNG (Chrome does not accept SVG icons) |
| Status | Primary target | Same code; **not tested in a real Chrome here** |

---

## Use it

1. Log in to Reddit in this browser.
2. Click the extension's toolbar button.
3. If you see **Allow access**, press it. (Browsers ask for site access separately. Without it the extension cannot see your session.)
4. Press **Open Reddit Chat**, wait for your chats to appear, press **F5** on that tab. The green dot appears.
5. Press **Detect current chat** (picks the chat open in your Reddit tab) or **Load conversations** and choose one from the list.
6. Optional: set the two names. They are used in the exported files. Leave blank to use the detected names.
7. Press **Export latest messages** or **Export entire accessible chat**. **Stop export** ends it at any time and keeps what was collected (marked Incomplete).
8. Read the result line, open **Preview conversation** if you like, then **Download JSONL / JSON / TXT**.

Popups close when you click elsewhere, which would interrupt a long export. For big chats press **Open in a tab** first.

## Importing into SillyTavern

1. In SillyTavern, open the character the chat belongs to.
2. Open the chat menu (the ☰ options menu → **Manage chat files**) and choose **Import chat**.
3. Pick the downloaded `.jsonl` file.

What the JSONL contains (the same structure SillyTavern's own importers write):

* Line 1: `user_name`, `character_name`, `create_date`, `chat_metadata`.
* Then one line per message: `name`, `is_user`, `is_system`, `send_date`, `mes`, `extra`.
* Messages are in chronological order. `is_user` is `true` for your messages. In a group chat, each other participant keeps their own name.
* Line breaks, emoji and non-Latin text are preserved exactly.

I could not run SillyTavern here, so the import itself is untested. If your SillyTavern version rejects the file, tell me the version and the message it shows.

## What gets exported

* Text messages (edits are applied; deleted messages are skipped).
* Images, videos, audio and files appear as placeholders like `[Image] cat.png`. Their content is not downloaded.
* Reactions are not exported.
* Messages in threads are included in time order.

## Limitations

* Only conversations you are in, and only what Reddit's server still returns. Very old history may not be available. The "Complete" line means "reached the beginning of what Reddit returns".
* Chat requests you never accepted have no history to export, so they are not listed.
* Uses Reddit's **unofficial** chat interface, which Reddit can change at any time.
* Reddit rate-limits requests. The extension waits automatically; very large chats take a few minutes.

## Privacy and permissions

* Everything is processed locally. The only server contacted is Reddit's chat server.
* No analytics, accounts or third-party servers. Message text is never stored; it exists in memory only until you close the popup, and in the files you choose to download.
* The extension never asks for your password and never reads your cookies. It does notice the **session token that Reddit's own page sends to its chat server** so it can read your chats the way your browser tab does. That token is kept in memory only (`storage.session`), never written to disk, never logged, and only ever sent back to Reddit. See "Troubleshooting" for a manual alternative.
* It never sends, edits or deletes messages.

| Permission | Why |
|---|---|
| `https://*.redditspace.com/*` | Read your conversations from Reddit's chat server. |
| `https://www.reddit.com/*`, `https://reddit.com/*` | Lets a tiny script on Reddit pages report the chat session, and lets "Detect current chat" read the address of your Reddit tab. |
| `webRequest` | Read-only second way of noticing the chat session, plus host-name counters for troubleshooting. Cannot block or change anything. |
| `storage` | Holds the session in memory only. |

## Troubleshooting

**"No Reddit chat session detected"**
1. Press **Allow access** if shown.
2. Use a normal window (not private), logged in, on `https://www.reddit.com/chat`, chats visible, then press **F5** on it.
3. Open **Troubleshooting** in the popup: it shows what was seen. Use **Copy details** if you need to ask for help.
4. Pause ad or tracker blockers on reddit.com and retry.

**"Reddit says your chat session has expired"** Press F5 on the Reddit Chat tab and export again.

**"Could not tell which chat is open"** Reddit's chat address may not contain the conversation. Choose the chat from the list instead.

**Download does nothing** Use **Open in a tab** and download again, and check your browser's download settings.

**The names look wrong** Type the names you want in the two name boxes before downloading. They apply to all three formats.

## For developers

```
manifest.json          Firefox (event page)
manifest.chrome.json   Chrome (service worker)
background.js          Notices the chat session; keeps troubleshooting counters
content/page-hook.js   Runs inside the Reddit page; reports chat requests
content/content.js     Relays those reports to the background script
lib/matrix.js          Small Matrix client: retries, rate limits, auth handling
lib/exporter.js        Read-only history collection, completeness reporting
lib/formats.js         Conversation builder and the JSONL / JSON / TXT writers
popup/                 The interface
scripts/build.mjs      Builds dist/firefox and dist/chrome
tests/                 Automated tests with a pretend Reddit chat server
```

Run the tests (Node 20+, nothing to install): `npm test`

MIT licence. Independent project, not affiliated with Reddit or SillyTavern. Use only on your own account and respect other people's privacy when sharing exports.
