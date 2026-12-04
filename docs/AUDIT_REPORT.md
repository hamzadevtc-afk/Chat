# Live Chat v2: audit, redesign and QA final report

Branch `v2-audit`. Three audit-and-fix rounds:
- `docs/audit-round1.md`: my own audit and the rebuild.
- `docs/audit-round2.md`: two independent reviewers, one for the server side and one for the browser side.
- `docs/audit-round3.md`: an independent final QA plus an acceptance check.

This report separates what is **verified by automated tests**, what was **reviewed in code only**, what was **not tested**, and the **known limitations**. Passing tests mean these scenarios work; they do not mean the application has no bugs.

## 1. Automated test results (final run)

| Suite | Result | Runs |
|---|---|---|
| `tests/api.test.mjs`: 30 HTTP API tests against real PHP and MariaDB | **30 / 30 pass** | 3 consecutive runs, all green |
| `tests/e2e.test.mjs`: 10 browser tests in Chromium (Playwright) | **10 / 10 pass** | 3 consecutive runs, all green |

The test server runs 8 PHP workers, so the race tests are genuinely concurrent. Each race and regression test added in rounds 2–3 was checked **against the code before the fix and failed there**. The e2e suite fails on any browser console error and on any PHP warning or notice.

Run them yourself: see `tests/README.md`.

## 2. Requirement checklist

| Requirement | Status | How it's verified |
|---|---|---|
| Floating launcher with entrance animation; greeting bubble "Hi there! 👋 We're here to help. Our support team is available 24/7." | Done | e2e greeting test (exact text) and the responsive matrix (inside the viewport at 320–1920 px) |
| Greeting display rules: delay, once per session/day/week, close button, not for returning chatters, not while open, optional on phones | Done | e2e: delayed, closable, not shown again after reload, click opens the chat |
| All authorized agents notified in real time, no refresh | Done | e2e multi-agent: Sam (two tabs) and Kim are both alerted; Olly, who has no access to that project, gets nothing. |
| No duplicate alerts across tabs | Done | e2e: exactly one toast and one chime across both of Sam's tabs (Web Locks plus a shared high-water mark) |
| Live unread counts (badges, tab title) | Done | api heartbeat test plus e2e |
| Per-user preferences (sound, volume, tone, desktop, only-mine), synced across devices | Done | api prefs test (validated and stored per user) |
| Sound: on/off, volume, test, autoplay-block handling | Done, partly verified | A tone probe confirms the alert sound fires. **Audible output can't be verified headless.** The "Enable sound" bar behaviour was reviewed in code only. |
| Vibration only on touch devices | Done (code) | `COARSE` pointer check. No real phone was tested. |
| Agents see who joined, is viewing or typing | Done | api presence test; e2e "X is also viewing" and typing |
| Activity log (opened, left, replied, assigned, unassigned, closed, reopened, deleted, restored) with name and time, separate from messages, never shown to visitors | Done | api presence, close/reopen and v1-upgrade tests (old "Chat closed by …" lines moved out of the visitor thread) |
| Assignment and ownership; duplicate-reply prevention | Done | api tests: concurrent-reply conflict, owner warning, stale assignment refused, agents take or release only |
| Soft delete, confirmation, Undo, restore, audit | Done | e2e delete → dialog → Trash → Undo; api soft delete, restore and audit |
| Retention policy (7/30/90/365 days or forever) | Done | api retention-purge test |
| Permanent delete: admin only, in Trash first, "DELETE" typed | Done | api and e2e |
| Idempotent sends (visitor and agent), no duplicates on retry or race | Done | api idempotency, concurrent first-send and lost-response tests; e2e offline retry |
| Message order preserved under slow network, failures and the pre-chat form | Done | e2e: three order tests |
| Server is the source of truth (no reliance on localStorage) | Done | e2e: reload restores history from the server. Alerts still work with storage blocked (in-memory fallback; reviewed in code). |
| Indexes for the hot queries | Done | Migrations v2/v3. Query plans were **not** load-tested. |
| Responsive 320 / 375 / 414 / 768 / 1280 / 1920 px | Done | e2e matrix: widget closed and open, inbox, conversation and **every admin page**, with no horizontal scroll and 44 px touch targets on touch screens |
| RBAC, CSRF, secure endpoints | Done | api: login, CSRF, method, project isolation, Trash admin-only, admin-only delete and purge, POST-only logout, anti-framing headers, per-IP login throttling |
| XSS | Reviewed | Every untrusted value is rendered with `textContent` or `e()`. Two independent reviews found none. There is no dedicated fuzz test. |
| Lazy history loading | Done | api history paging test (50 per page). The dashboard loads older messages on scroll. |
| Network interruption | Done | e2e offline: message kept, retried automatically, stored once. Dashboard connection indicator. |
| Mobile-app readiness | Architecture only | `docs/API.md`: server-side state, monotonic alert ids. **Push (Web Push / APNs / FCM) and token auth are not built.** |

## 3. Not tested (manual checks recommended before going live)

1. **Real phones:** iOS Safari and Android Chrome (keyboard covering the input, safe areas, vibration). Only Chromium phone emulation was used.
2. **Older Safari or iOS below 14.5:** fallbacks were added for `inset` and `color-mix` but never run on those browsers.
3. **Firefox and Safari desktop:** only Chromium was tested.
4. **Audible sound and real desktop notifications:** headless Chromium can't play audio or show OS notifications. Click **Test** in the bell menu, and allow notifications once.
5. **Screen readers:** ARIA roles, live regions and focus were reviewed in code only. No VoiceOver or NVDA run.
6. **Load:** about 50 agents or more polling, or tens of thousands of conversations. Indexes exist, but nothing was benchmarked.
7. **Your hosting:** none of this ran on Hostinger or InfinityFree. On free hosts that inject an anti-bot JavaScript challenge, the widget's API calls can be blocked (the issue we saw earlier). Use real hosting (for example a `chat.transdontics.com` subdomain).

## 4. Known limitations

- Real-time uses polling (widget about 3 s while open; dashboard 5 s, 15 s in a background tab), not WebSockets. That's the right choice for shared hosting, but it adds a few seconds of latency and constant light load.
- If more than 20 conversations get a new visitor message between two dashboard polls, only the 20 newest raise an individual alert. Unread counts always include all of them.
- Presence is per conversation with a 40 s timeout. A closed laptop shows "viewing" for up to 40 s. Two tabs on the same conversation: closing one logs "left", and the other rejoins on its next heartbeat.
- If the migration fails, it is retried on every request with no back-off (round-2 L2). Watch `logs/` after uploading.
- A row deleted by someone else can reappear in the list for one refresh. The mobile full-screen widget has no focus trap.
- `release_orphaned_assignments` scans all assigned conversations when a user or project is saved. Fine at the expected scale.
- Changing a password doesn't sign out that user's other sessions.
- The widget is about 23 KB minified (about 9 KB gzip), up from about 16 KB in v1, because of the greeting, status, history and outbox features.
- `window.__lcw` is the widget's only global, kept on purpose to prevent double loading.

## 5. Upgrade notes

Upload the files and keep `config.php`. The first request migrates the database (v1 → v3). The migration is idempotent and was tested on a v1 database. `tests/` and `docs/` don't need to be uploaded. Embed codes change version automatically (`?v=2.0.0`). Websites that cache `widget.min.js` hard should be purged once.
