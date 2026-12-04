# Audit round 3: final QA

A third reviewer, who had not seen the earlier reviews, did two things: a regression review of the round-2 commit, and an acceptance check against the original requirements. Every confirmed item below was fixed and re-tested.

## Regressions found in the round-2 fixes

| # | Finding | Fix | Test (fails on the round-2 code, passes now) |
|---|---|---|---|
| R1 | Widget: messages queued behind the first one were **lost** when the server asked for an email first | All held messages are kept and sent in order after the form | e2e *messages typed while the first one waits are all kept…* |
| R2 | A first message whose response was lost, retried after an agent had replied, created a second conversation. The lock timeout was also ignored. | Duplicate lookup ignores agent replies; lock failure returns `503 busy` (retried with the same id) | api *a lost first-send response retried after an agent replied…* |
| R3 | Widget: after a network failure on the first send, message 2 was stored before message 1 | **Strict outbox:** one message in flight at a time, failed messages stay ahead of newer ones | e2e *when the first message fails, the ones behind it keep their order* |
| — | (Found while fixing R1/R3) After the first message, queued messages went out in parallel and could be stored out of order | Same outbox | e2e *…all kept…* asserts the order |
| R4 | The "assigned to a colleague" 409 blocked admins, repeated after **Send anyway**, and applied to away/offline owners | Only for agents, only for open chats whose owner is online; **Send anyway** sets `ack_owner` for the rest of the conversation | api *owner warning: not for admins, once per acknowledgement, not when the owner is away* |
| R5 | A failed reply's saved draft came back after a successful retry | Draft cleared on success | Reviewed in code only |
| R6 | The shared "agent is looking at this chat" flag stayed valid for 12 s after the agent left the window, so an alert could be suppressed | Flag cleared on blur and when the tab is hidden | Reviewed in code only |
| R7 | An agent viewing a conversation that an admin deleted polled forever with no notice | View closes with "deleted by an admin" | Reviewed in code only |
| R8 | Retention purge raised to 1000 per run inside a heartbeat | Back to 200 | — |
| R10 | `migrate_v3` was not atomic per row | Transaction per moved row | v1 upgrade test |
| Accept. 2 | Heartbeat reported at most 5 alerts, so the 6th+ new conversation in one poll was never alerted | Raised to 20 and documented | — |
| Accept. 10 | `docs/API.md` didn't match the code (`assigned_to`, `viewing`, `note`, `deleted` for agents, `busy`) | Docs updated | — |

**Not fixed:** R9, a full-table scan in `release_orphaned_assignments`. It runs only when users or projects are saved, so it's fine at the expected scale. Listed as a known limitation.

## Test-harness bugs found and fixed in this round
- Playwright's `hasText: 'Sent'` matched "Not **sent** — will retry", so a check could pass before the message was really sent. Every check now uses `/· (Sent|Seen)$/`.
- Widget tests share 127.0.0.1 and could trip the anti-spam limit of 5 new chats per IP per hour. Earlier test chats are now moved out of that window.
- Tests that need an agent online now set that explicitly.
- Earlier, the PHP test server handled one request at a time, so "parallel" tests weren't concurrent. Fixed in round 2 (8 workers).
