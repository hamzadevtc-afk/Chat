# Round 1 audit: findings on the original code (v1.0.0, commit 9925f8d)

Each item was found by reading the code and, where noted, reproduced against a local
MariaDB 10.11 + PHP 8.3 install. Severity: H = data loss, security or broken feature,
M = wrong or unreliable behaviour, L = polish.

## Persistence and data integrity
| # | Sev | Finding | Where |
|---|---|---|---|
| P1 | H | "Delete conversation" is a hard `DELETE` (cascades every message). One mis-click destroys history with no undo or audit trail. | admin/api.php `delete_conversation` |
| P2 | H | No idempotency on sends. If a visitor's or agent's request times out after the server committed, "tap to retry" / resend stores the message twice. | api/widget.php `action_send`, admin/api.php `reply`, widget.js `doSend` |
| P3 | M | Agent reply is two statements outside a transaction (insert message, update conversation). A failure between them leaves counters wrong. | admin/api.php `reply` |
| P4 | M | History is capped (200 in the widget, 500 in the dashboard) with no way to load older messages. | `load_messages`, `messages` |
| P5 | M | Closing/reopening a chat inserts a *system message* carrying the agent's real name. It is shown to the visitor, even when the project hides agent names ("brand" / "none" mode). Activity is mixed into the message thread. | admin/api.php `set_status` |
| P6 | L | Project save uses a transaction with no rollback on error. | admin/project.php |

## Notifications and real-time
| # | Sev | Finding | Where |
|---|---|---|---|
| N1 | H | Every open dashboard tab chimes and shows its own browser notification: duplicates for one message. | admin.js `heartbeat` |
| N2 | H | Alerts fire only when the *total* unread count goes up between two heartbeats. If another agent reads a chat in the same 5 s window as a new message arrives, the count does not rise and nobody is alerted. | admin.js `heartbeat` |
| N3 | M | `new Audio('assets/notify.mp3')` requests a file that does not ship: a 404 in the console/network log on every alert before falling back. | admin.js `chime` |
| N4 | M | Mute is per browser (localStorage), no volume, no per-user preference, no test button, no handling of browsers that block autoplay (sound silently fails until the first click). | admin.js |
| N5 | M | The notification says "N unread conversations" with no visitor, project or text, and clicking it does nothing. | admin.js `notify` |
| N6 | M | Agents cannot see who else is looking at or typing in a conversation; two agents can answer the same visitor at once. No assignment control (only implicit assign on first reply). | dashboard |

## Security
| # | Sev | Finding | Where |
|---|---|---|---|
| S1 | M | Dashboard pages send no anti-framing header: clickjacking of buttons such as delete/regenerate key is possible. | includes/layout.php, .htaccess |
| S2 | M | Login lockout counts failures per *email + IP* only; one IP can try unlimited passwords across many emails (password spraying). | includes/auth.php |
| S3 | L | Logout is a GET link, so any page can log an agent out (`<img src=…/logout.php>`). | includes/layout.php |
| S4 | L | Changing your password does not end your other sessions. (Documented as a limitation; see report.) | admin/account.php |

## UI / UX
| # | Sev | Finding | Where |
|---|---|---|---|
| U1 | H | On screens under 860 px the topbar hides every `.btn`, which includes **Log out**: there is no way to log out on a phone. | admin.css `.topbar-right .btn {display:none}` |
| U2 | M | The inbox list is rebuilt from scratch every 5 s: keyboard focus on a row is lost and hover state flickers. It also re-requests every loaded page (pages 1..N) each time. | admin.js `loadList` |
| U3 | M | Visitor details panel is hidden below 1180 px with no way to open it. | admin.css |
| U4 | M | Browser `confirm()` dialogs; emoji icons (☰ 🔔 🔕) render differently on every OS; no empty/error states for failed loads; toasts are not announced to screen readers. | admin.js, layout.php |
| U5 | L | No message status for agents (did the visitor see my reply?) or for visitors (has an agent seen my message?). | both |

## Widget
| # | Sev | Finding | Where |
|---|---|---|---|
| W1 | M | No proactive greeting near the launcher; no open/close animation; no typing indicator; no offline banner (failed polls just back off silently). | widget.js |
| W2 | L | `prefers-reduced-motion` not considered (nothing animated yet). | widget.js |

## Performance
| # | Sev | Finding | Where |
|---|---|---|---|
| F1 | M | Inbox list polling cost grows with pages loaded (see U2). | admin.js |
| F2 | L | Every tab runs its own 5 s heartbeat. Acceptable for a small team; noted. | admin.js |

Verified as already correct (kept as-is): prepared statements everywhere, `textContent`
rendering + safe linkify, CSRF on all POSTs, `not_found` for both missing and forbidden
conversations, domain allow-list incl. suffix spoofing, rate limits, session cookie flags,
Shadow DOM isolation, visibility-aware widget polling with backoff.
