# API reference (v2)

Two JSON APIs. Every response has `ok: true|false`; errors carry `error` (a stable code) and an HTTP status.
Timestamps are ISO-8601 UTC. These APIs are what a future mobile app would use too; see "Mobile / push" at the end.

---

## 1. Dashboard API: `admin/api.php?action=…`

**Auth:** the PHP session cookie (log in at `admin/login.php`).
**CSRF:** every `POST` needs the `X-CSRF-Token` header (or a `_csrf` body field, used by `sendBeacon`).
**Access:** agents see only the projects they are assigned to. Admins see all projects.
**Errors:** `401 not_logged_in`, `403 forbidden`/`bad_csrf`, `400 unknown_action`, `405 method_not_allowed`, `404 not_found`, `409 deleted|conflict|not_in_trash`, `422` validation, `500 server_error` (details only in the server log).

| Action | Method | Params | Returns / notes |
|---|---|---|---|
| `heartbeat` | POST | `viewing` (open conversation id), `typing` (0/1), `since` (highest visitor message id this device already alerted on; omit on the first call) | `transfers[]` (handovers waiting for your answer), `transfer_updates[]` (your handovers answered in the last 2 min), `projects` (unread chats per project), `unread_chats`, `unread_msgs`, `latest_visitor_id`, `viewing` (echo of the id it answered for), `alerts[]` (the 20 most recent conversations with a visitor message after `since`: conversation_id, message_id, project, visitor, assigned_user_id, preview), `viewers` (other agents in `viewing`), `is_away`, `prefs`, `user`. It also refreshes presence and prunes stale viewers. Poll it every 5 s (15 s in a hidden tab). |
| `conversations` | GET | `project_id?`, `status` = `open`\|`mine`\|`unassigned`\|`closed`\|`all`\|`trash` (admins only: agents get 403), `q` (name/email/#id), `limit` (1–300) | `conversations[]` (with preview, unread, assignee, viewers, deleted_by) and `has_more` |
| `messages` | GET | `conversation_id`, plus one of: nothing (latest 50), `after_id`+`after_event` (incremental), `before_id` (older page) | `conversation` (incl. team, can_delete, `can_reply`, `transfer` (the pending handover, if any), `visitor` and `trust`: see *Visitor details* below), `messages[]`, `events[]` (activity log), `has_more_before`, `viewers`. Marks the conversation as read (only when the request carries the `X-CSRF-Token` header, i.e. from the dashboard itself). A deleted conversation returns 409 `deleted` to agents (admins can still read it). |
| `reply` | POST | `conversation_id`, `body` (≤2000), `client_id` (8–40 `[A-Za-z0-9_-]`, idempotency key), `last_seen_id`, `force` (0/1) | `message`, `duplicate`. **Only the assigned agent may reply**: anyone else (admins included) gets **423 `assigned_to_other`** (+`assigned_to`). An unassigned chat is open to its team and the first reply claims it; **409 `conflict`** with `replied_by[]` when a colleague replied after `last_seen_id` (resend with `force=1`). Re-sending the same `client_id` never creates a second message. |
| `assign` | POST | `conversation_id`, `user_id` (0 = unassign, or yourself), `expect` (the assignee you saw) | Direct changes only: take an unassigned chat, release your own (admins: any). Giving it to someone else answers 422 `use_transfer`. 409 `conflict` (+`assigned_to`) if `expect` is stale. |
| `transfer` | POST | `conversation_id`, `user_id`, `note?` | **Handover offer** by the owner (or an admin). The colleague gets a phone/desktop notification and a pop-up with Accept / Decline; the owner keeps the chat until it is accepted. 409 `transfer_pending` if one is already waiting. |
| `request_chat` | POST | `conversation_id`, `note?` | A team member asks the owner for the chat (409 `unassigned` / `already_yours`). The owner (or an admin) answers. |
| `transfer_answer` | POST | `id`, `accept` (1/0) | By the person asked (admins may also answer requests). Accepting moves the chat; 409 `stale` if it changed hands meanwhile, `not_pending` if already answered. The asker is notified of the outcome. |
| `transfer_cancel` | POST | `id` | Whoever asked, or an admin. |
| `take_over` | POST, admin | `conversation_id` | Take a colleague's chat at once (logged as `taken_over`). || `set_status` | POST | `conversation_id`, `status` = `open`\|`closed` | Logged as an activity event. |
| `leave` | POST | `conversation_id` | Ends presence ("left" is logged once). |
| `set_away` | POST | `away` (0/1) | |
| `set_prefs` | POST | `sound`, `volume` (0–100), `tone` (`chime`\|`soft`\|`pop`), `desktop`, `only_mine` | Saved per user and shared by all of that user's devices. |
| `delete_conversation` | POST, admin | `conversation_id` | Soft delete (moves to Trash), audited. Returns `retention_days`. |
| `restore_conversation` | POST, admin | `conversation_id` | Audited. |
| `purge_conversation` | POST, admin | `conversation_id`, `confirm=DELETE` | Permanent delete. The conversation must already be in Trash (otherwise 409). Audited. |
| `block` | POST | `conversation_id`, `ip=1` and/or `email=1`, `reason?` | Any agent on the conversation. A blocked IP gets `403 blocked` from every widget call (the chat box doesn't show); a blocked email can't send or identify. Returns `blocked[]` (what was newly blocked). Logged as a `blocked` event and in the audit log. |
| `unblock` | POST, admin | `kind` (`ip`\|`email`), `value`, `conversation_id?` | Also in Settings → Blocked visitors. |

**Activity event types:** `joined`, `left`, `replied`, `assigned`, `unassigned`, `closed`, `reopened`, `deleted`, `restored`, `blocked`, `unblocked`, `transfer_offered`, `transfer_requested`, `transferred`, `transfer_declined`, `transfer_cancelled`, `taken_over`, and `note` (a v1 system line moved here by the upgrade; text in `detail`). They are never sent to visitors.

---

## 2. Widget API: `api/widget.php?action=…` (public)

Every request carries `key` (the project's public key). The browser `Origin` must be in the project's allowed domains (if any are set). The visitor is identified by the `token` returned on their first send.

| Action | Params | Returns |
|---|---|---|
| `config` | — | `config` (appearance, texts, greeting settings, online status), `pass` (signed, needed to start a chat), `turnstile` (Cloudflare site key, or empty) |
| `send` | `body`, `client_id`, `token?`, `page_url`, `referrer`, `info?` (journey JSON), `hp` (trap field, must be empty). Starting a new chat also needs `pass` and, when Cloudflare is set up, `cf` (a fresh Turnstile token) | `token`, `message`. New chats: `403 bad_pass` (missing, forged, other website's or over a day old: fetch `config` again), `429 too_fast` + `retry_in` (pass younger than 3 s), `403 bot_check_failed`, `422 rejected` (trap field filled), `403 blocked`. Idempotent on `client_id`, including a retried *first* message before the token is known (same IP, within 15 min). `503 busy` if an identical retry is still being processed: retry with the same `client_id`. |
| `poll` | `token`, `after_id`, `seen` (1 = visitor is looking), `info?` | new `messages[]`, `agent_read_id` (for "Seen"), `typing` (anonymous), `has_more` |
| `history` | `token`, `before_id` | one older page of 50 |
| `identify` | `token`, `name`, `email` | |
| `track` | `token`, `info` | Updates the journey (sent with `navigator.sendBeacon` when the visitor leaves a page). |

Visitors never receive agent emails, internal events, other conversations or deleted conversations.

### Visitor details (`conversation.visitor`, `conversation.trust`)

The chat box records the visitor's journey in their own browser (`localStorage`): visits, where each visit came from (outside referrer, UTM tags, ad click ids), the pages read with **active** seconds on each (a background tab, or 2 minutes without a mouse/keyboard/scroll, stops the clock), earlier visits and device facts. A new visit starts after 30 minutes away, or on arriving from another website or a new campaign link. It reaches the server only once the visitor is in a chat (`send`, then `poll` at most every 15 s, `track` on leaving a page), at most 24 KB, cleaned and size-capped server side.

`visitor` = `info` (that journey: `visits`, `first`, `total_time`, `total_pages`, `session{start, ref, land, utm, pages[{u, t, at, s}]}`, `prev[]`, `device{sw, sh, vw, vh, dpr, lang, langs, tz, tzo, touch, platform, model, mobile}`), `ip` (country, cc, region, city, lat, lon, tz, org, org_type, asn, host, and `vpn`, `proxy`, `tor`, `datacenter`, `mobile`, `abuser`, `crawler`, `vpn_service` with an ipapi.is key, otherwise `null` plus a `hosting_guess`), `lookup` (`done`\|`pending`\|`private`\|`off`), `seen_at`, `online` (seen in the last 45 s), `disposable` (email domain on the bundled list of ~120,000 throwaway providers), `blocked{ip, email}`.

`trust` = `level` (`ok`\|`warn`\|`bad`) and `reasons[{good, text}]`, built from: the Cloudflare result, how fast a first-time visitor started typing, Tor / proxy / abuse / crawler (bad), VPN, data centre or a hosting-company provider, the device timezone not matching the IP's, a throwaway email (warn), and returning visits and pages read (good).

IP look-ups (`includes/visitor.php`) run after the visitor's response, only for public addresses, cached 7 days per IP (a failure is retried after an hour). Settings → Visitor security turns them off or adds the key.

---

## Mobile / push readiness

- All state lives on the server (read pointers `agent_read_id`/`visitor_read_id`, `last_visitor_message_id`, per-user `prefs_json`, presence rows). A native client needs no browser storage to be correct.
- Alerts come from a monotonic id (`last_visitor_message_id` > `since`), so any client (web, iOS, Android, push worker) can resume from its own high-water mark without repeating alerts. One heartbeat reports at most 20 conversations; if more than 20 conversations get a new message between two polls, the oldest of them are not alerted individually (the unread counts still include them).
- **Push notifications (Web Push) are built in** (`includes/push.php`, v2.2). Each browser or Home Screen app that turns them on is a row in `push_subscriptions`. When a visitor sends a message (`api/widget.php` `send`), the server pushes to every member of that project's team, after the visitor has had the response. It skips agents who have that conversation open on screen right now, and agents with `prefs.only_mine` when the chat is assigned to someone else. Away status does not stop pushes. Standard Web Push + VAPID + aes128gcm, so the same code reaches iPhone (Home Screen app, iOS 16.4+), Android, and desktop browsers. A native iOS/Android app could reuse the same recipient rules with APNs/FCM device tokens.
- Dashboard actions: `GET push_key` (the server's public key, created on first use), `POST push_subscribe` (`endpoint`, `p256dh`, `auth`; only Apple, Google, Mozilla and Microsoft push hosts are accepted), `POST push_unsubscribe` (`endpoint`), `POST push_test` (optional `endpoint`; answers `sent`, `failed`, `errors`). Logging out with a `push_endpoint` field removes that device. A push service answering 404/410 removes the device automatically.
- Session-cookie auth is web-only. A mobile app would need token auth (e.g. a `personal_access_tokens` table checked in `admin/api.php` before the session).

### `upload_image` (POST, admins only)
Multipart form with a file field `image` (PNG, JPEG, GIF or WebP, max 5 MB) and the `X-CSRF-Token` header.
Returns `{ok:true, url, width, height}`; the picture is redrawn at most 256 × 256 and served from `api/image.php?i=<token>`
(cached for a year). Errors: `403 forbidden`, `413 too_large`, `422 not_an_image`, `422 no_file`.

### Ownership on open
`messages` with `claim=1` (sent by the dashboard when a chat is opened) makes the caller the owner of an open, unassigned chat. Atomic; needs the `X-CSRF-Token` header. Logged as the `claimed` event.

### `bulk` (POST, admins only)
`op` = `trash` | `restore` | `purge`, `ids` = comma-separated conversation ids (max 500). `purge` also needs `confirm=DELETE` and only removes chats already in the Trash. Returns `{done, skipped, retention_days}`.

### `empty_trash` (POST, admins only)
`confirm=DELETE`. Permanently deletes every conversation in the Trash. Returns `{done}`.

### Export: `GET /admin/export.php`
`ids` (comma-separated, max 500), `format` = `txt` | `csv`, `tz` = IANA time zone (default UTC). Downloads a transcript (txt) or one row per message (csv, UTF-8 with BOM; cells that start with = + - @ are prefixed with ' so spreadsheets never run them as formulas). Only chats in your projects; trashed chats only for admins. Recorded in the audit log.
