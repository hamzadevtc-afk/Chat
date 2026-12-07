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
| `heartbeat` | POST | `viewing` (open conversation id), `typing` (0/1), `since` (highest visitor message id this device already alerted on; omit on the first call) | `projects` (unread chats per project), `unread_chats`, `unread_msgs`, `latest_visitor_id`, `viewing` (echo of the id it answered for), `alerts[]` (the 20 most recent conversations with a visitor message after `since`: conversation_id, message_id, project, visitor, assigned_user_id, preview), `viewers` (other agents in `viewing`), `is_away`, `prefs`, `user`. It also refreshes presence and prunes stale viewers. Poll it every 5 s (15 s in a hidden tab). |
| `conversations` | GET | `project_id?`, `status` = `open`\|`mine`\|`unassigned`\|`closed`\|`all`\|`trash` (admins only: agents get 403), `q` (name/email/#id), `limit` (1–300) | `conversations[]` (with preview, unread, assignee, viewers, deleted_by) and `has_more` |
| `messages` | GET | `conversation_id`, plus one of: nothing (latest 50), `after_id`+`after_event` (incremental), `before_id` (older page) | `conversation` (incl. team, can_delete), `messages[]`, `events[]` (activity log), `has_more_before`, `viewers`. Marks the conversation as read. A deleted conversation returns 409 `deleted` to agents (admins can still read it). |
| `reply` | POST | `conversation_id`, `body` (≤2000), `client_id` (8–40 `[A-Za-z0-9_-]`, idempotency key), `last_seen_id`, `force` (0/1), `ack_owner` (0/1) | `message`, `duplicate`. **409 `conflict`** in two cases: (a) `replied_by[]` is set when another agent replied after `last_seen_id`; (b) `assigned_to` is set when the open conversation belongs to a colleague who is online right now (never for admins, closed chats, or an away/offline owner). Resend with `force=1` to post anyway; `ack_owner=1` skips only (b) for the rest of your replies. Re-sending the same `client_id` never creates a second message, and returns the stored copy even if the conversation was closed or deleted since. |
| `assign` | POST | `conversation_id`, `user_id` (0 = unassign), `expect` (the assignee you saw) | 409 `conflict` (+`assigned_to`) if `expect` is stale. Agents may only take an unassigned chat or release their own. 422 `invalid_user` if the user is not on the project team. |
| `set_status` | POST | `conversation_id`, `status` = `open`\|`closed` | Logged as an activity event. |
| `leave` | POST | `conversation_id` | Ends presence ("left" is logged once). |
| `set_away` | POST | `away` (0/1) | |
| `set_prefs` | POST | `sound`, `volume` (0–100), `tone` (`chime`\|`soft`\|`pop`), `desktop`, `only_mine` | Saved per user and shared by all of that user's devices. |
| `delete_conversation` | POST, admin | `conversation_id` | Soft delete (moves to Trash), audited. Returns `retention_days`. |
| `restore_conversation` | POST, admin | `conversation_id` | Audited. |
| `purge_conversation` | POST, admin | `conversation_id`, `confirm=DELETE` | Permanent delete. The conversation must already be in Trash (otherwise 409). Audited. |

**Activity event types:** `joined`, `left`, `replied`, `assigned`, `unassigned`, `closed`, `reopened`, `deleted`, `restored`, and `note` (a v1 system line moved here by the upgrade; text in `detail`). They are never sent to visitors.

---

## 2. Widget API: `api/widget.php?action=…` (public)

Every request carries `key` (the project's public key). The browser `Origin` must be in the project's allowed domains (if any are set). The visitor is identified by the `token` returned on their first send.

| Action | Params | Returns |
|---|---|---|
| `config` | — | appearance, texts, greeting settings, online status |
| `send` | `body`, `client_id`, `token?`, `page_url`, `referrer` | `token`, `message`. Idempotent on `client_id`, including a retried *first* message before the token is known (same IP, within 15 min). `503 busy` if an identical retry is still being processed: retry with the same `client_id`. |
| `poll` | `token`, `after_id`, `seen` (1 = visitor is looking) | new `messages[]`, `agent_read_id` (for "Seen"), `typing` (anonymous), `has_more` |
| `history` | `token`, `before_id` | one older page of 50 |
| `identify` | `token`, `name`, `email` | |

Visitors never receive agent emails, internal events, other conversations or deleted conversations.

---

## Mobile / push readiness

- All state lives on the server (read pointers `agent_read_id`/`visitor_read_id`, `last_visitor_message_id`, per-user `prefs_json`, presence rows). A native client needs no browser storage to be correct.
- Alerts come from a monotonic id (`last_visitor_message_id` > `since`), so any client (web, iOS, Android, push worker) can resume from its own high-water mark without repeating alerts. One heartbeat reports at most 20 conversations; if more than 20 conversations get a new message between two polls, the oldest of them are not alerted individually (the unread counts still include them).
- **Push notifications (Web Push) are built in** (`includes/push.php`, v2.2). Each browser or Home Screen app that turns them on is a row in `push_subscriptions`. When a visitor sends a message (`api/widget.php` `send`), the server pushes to every member of that project's team, after the visitor has had the response. It skips agents who have that conversation open on screen right now, and agents with `prefs.only_mine` when the chat is assigned to someone else. Away status does not stop pushes. Standard Web Push + VAPID + aes128gcm, so the same code reaches iPhone (Home Screen app, iOS 16.4+), Android, and desktop browsers. A native iOS/Android app could reuse the same recipient rules with APNs/FCM device tokens.
- Dashboard actions: `GET push_key` (the server's public key, created on first use), `POST push_subscribe` (`endpoint`, `p256dh`, `auth`; only Apple, Google, Mozilla and Microsoft push hosts are accepted), `POST push_unsubscribe` (`endpoint`), `POST push_test` (optional `endpoint`; answers `sent`, `failed`, `errors`). Logging out with a `push_endpoint` field removes that device. A push service answering 404/410 removes the device automatically.
- Session-cookie auth is web-only. A mobile app would need token auth (e.g. a `personal_access_tokens` table checked in `admin/api.php` before the session).
