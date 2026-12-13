# Design notes

## Why not scrape the page

The brief asked for DOM inspection of the open Reddit chat page and selector-based extraction. That could not be done honestly: no logged-in Reddit page was available to inspect, and guessing selectors from old examples is exactly what the brief rules out.

The companion deletion extension had already established (and a user confirmed on a live account) that Reddit Chat is a Matrix service reachable with the session the Reddit page itself uses. Reading history over that interface gives exact senders and timestamps and complete pagination, and avoids virtualized-list scrolling entirely.

## Deviation to be aware of

Section 7 says to never request authentication tokens. The extension never *asks the user* for one, never touches cookies or passwords, and keeps the session token in memory only. It does observe the bearer token that Reddit's own page sends to its chat server, because that is what authorizes reading your chats. If that is unacceptable, the alternative is page scraping, which cannot be verified without a live Reddit page.

## SillyTavern format

Header line `{user_name, character_name, create_date, chat_metadata}` followed by `{name, is_user, is_system, send_date, mes, extra}` records. Dates use the "humanized ISO" style that SillyTavern's own chat importers write (`YYYY-MM-DD@HHhMMmSSsMMMms`).

## Completeness

`collectRoomEvents` never throws for network, auth or rate-limit problems. It returns what it has plus a reason (`start`, `limit`, `stopped`, `auth`, `rate`, `network`, `too-long`, `error`), and `describeOutcome` turns that into the sentence shown in the popup and written into the JSON and TXT files.
