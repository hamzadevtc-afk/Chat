# Audit round 2: independent re-audit

Two reviewers who had not seen the round-1 work or its conclusions were given only the code and the requirements: one reviewed the server side, the other the browser side. Each finding was checked against the code before being fixed. "Test" names the automated test that now covers it.

## Server side

| # | Finding | Verdict | Fix | Test |
|---|---|---|---|---|
| H1 | Agents could list the Trash and read deleted threads through the API. The UI only hid the tab. | Confirmed | `status=trash` and reading deleted conversations are now admin-only on the server | api: *Trash is admin-only through the API too* |
| H2 | v1 stored "Chat closed by &lt;agent name&gt;" as visible `system` messages. Upgraded installs still showed them to visitors. | Confirmed | Schema v3 moves them into the internal activity log. The widget query only returns visitor and agent rows. | api: *v1 database upgrades…* (now with a system line) |
| M1 | Deleted agents, and agents removed from a project, stayed assigned. Their chats were locked for everyone else. | Confirmed | `release_orphaned_assignments()` runs after a user is deleted or saved and after a project is saved, and logs "unassigned" | api: *removing an agent from a project releases…* |
| M2 | Concurrent retries of a first message (no token yet) could create two conversations | Confirmed | Named lock per project and client id | api: *concurrent retries of a first message…*. The test server now runs 8 workers, because the earlier "parallel" tests were not actually concurrent. The test fails without the fix. |
| M3 | The duplicate-key fallback could return another conversation's token | Confirmed | Lookup is scoped to the visitor's own conversation, or to the same IP, created in the last 15 minutes with that single message | covered by the idempotency tests |
| M4 | An agent could reply over a colleague's assignment without any warning | Confirmed (design gap) | 409 `conflict` with `assigned_to`. The dashboard shows "X is handling this conversation", and **Send anyway** sends with `force=1`. | api: *replying over a colleague's assignment needs force…* |
| M5 | The heartbeat's unread and alert queries had no supporting index | Confirmed | Schema v3 adds `idx_alert` and `idx_unread` | — |
| L1 | Retention purge could audit purges that never happened, race a restore, and run twice at once | Confirmed | Atomic hourly claim, age re-checked in the DELETE, audit row only when a row was actually deleted | — |
| L2 | A failing migration is retried on every request | Confirmed | **Not fixed.** Listed as a known limitation. | — |
| L3 | A visitor message could land in a conversation deleted a moment earlier | Plausible | Row lock in `send`. If the conversation was just trashed, a fresh conversation is started. | — |
| L4 | A retried reply after the conversation was deleted reported failure, although the reply had been stored | Confirmed | The duplicate check by `client_id` runs before the deleted check | api: same test as M4 |
| L5 | Two admins adding the same email at once got a 500 error | Confirmed | Rollback and the message "email already used" | — |

## Browser side

| # | Finding | Verdict | Fix | Test |
|---|---|---|---|---|
| H1 | The dashboard skipped a visitor message stored just before the agent's reply. `lastId` jumped past it. | Reproduced | The reply response no longer moves `lastId`; the incremental load brings both messages, in order | e2e: *a visitor message stored just before the agent replies is not skipped*. Fails on the old code. |
| H2 | Widget: a second message sent before the first returned created a second conversation | Reproduced | Later sends wait for the first token, then go out in order | e2e: *…stays in the same conversation, in order*. Fails on the old code. |
| H3 | With localStorage blocked, alerts never fired | Reproduced by the reviewer | In-memory fallback for the alert high-water mark | Reviewed in code only |
| H4 | Widget: a failed *first* message was never retried unless the browser fired an `online` event | Confirmed | Backoff retry timer (2 s doubling up to 60 s) | e2e offline test still passes |
| M1 | Alert claimed by a background tab with sound locked, or a beep while the agent was reading that chat in another tab | Confirmed | Background tabs wait one visible-tab poll before claiming. The conversation the agent is focused on is shared across tabs, so no alert fires for it. | e2e multi-agent test |
| M2 | A failed reply's text was lost when switching conversation or reloading | Confirmed | Failed text is saved back into the draft | — |
| M3 | The inbox was always 45 px short, and fell back from `dvh` to `vh` | Reproduced | `:not([hidden])` selector plus `dvh` | e2e screenshots |
| M4 | users.php overflowed at 320 px | Reproduced | Table wrapper plus `minmax(0,1fr)` grid column. The responsive test now checks **every** admin page. | e2e responsive matrix |
| M5 | Widget polling backoff was reset by error responses | Confirmed | Only `ok` responses count as "back online" | — |
| M6 | Older iOS: no `inset`, no `color-mix` | Plausible | Long-hand offsets, plain colour fallbacks, `CSS.supports` check | Not tested (no old iOS device available) |
| M7 | Unstyled launcher could flash before the config loaded | Plausible | Host stays hidden until the config is applied | — |
| M8 | Screen readers re-announced the list every 5 s | Plausible | `aria-live` removed from the list. Toasts still announce new messages. | — |
| L1 | Viewers from a previous conversation's heartbeat were shown on the new one | Confirmed | Heartbeat echoes `viewing`; the client compares it before showing viewers | — |
| L3 | Enter in "type DELETE" pressed Cancel | Confirmed | Enter confirms once the text matches | — |
| L4 | Older Safari could ask for notification permission twice | Plausible | Callback and promise forms handled once | — |
| L5 | Prefs flickered while saving; an expired session silently stopped alerts | Confirmed | No overwrite while saving. A persistent "session ended, Reload" toast appears. | — |
| L2 | A just-deleted row could briefly reappear from an in-flight list request | Plausible | **Not fixed** (cosmetic; the next refresh removes it) | — |
| L6 | No focus trap on the mobile full-screen panel | Confirmed | **Not fixed.** Known limitation. | — |
| L7 | `window.__lcw` global (guards against loading the widget twice) | Confirmed | **Kept on purpose** | — |
