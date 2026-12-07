<?php
/**
 * Chat handovers.
 *
 *  - Only the agent a chat is assigned to can reply to it (admins first take it over).
 *  - offer:   the owner (or an admin) hands the chat to a colleague. The colleague is notified
 *             and must accept; until then the owner keeps the chat.
 *  - request: a colleague asks the owner for the chat. The owner (or an admin) approves or declines.
 *
 * One pending handover per conversation. A pending one that is a day old counts as expired.
 */
declare(strict_types=1);

const TRANSFER_TTL_HOURS = 24;

/** The pending handover of a conversation, or null. */
function transfer_pending(int $convId, bool $lock = false): ?array
{
    $t = q('SELECT * FROM chat_transfers WHERE conversation_id = ? AND status = \'pending\'
            AND created_at >= (UTC_TIMESTAMP() - INTERVAL ' . TRANSFER_TTL_HOURS . ' HOUR)
            ORDER BY id DESC LIMIT 1' . ($lock ? ' FOR UPDATE' : ''), [$convId])->fetch();
    return $t ?: null;
}

/** Close every pending handover of a conversation (the owner changed some other way). */
function transfer_expire_all(int $convId): void
{
    q("UPDATE chat_transfers SET status = 'expired', decided_at = UTC_TIMESTAMP() WHERE conversation_id = ? AND status = 'pending'", [$convId]);
}

function transfer_out(?array $t, array $u): ?array
{
    if (!$t) {
        return null;
    }
    $names = transfer_names($t);
    $me = (int)$u['id'];
    return [
        'id'           => (int)$t['id'],
        'kind'         => $t['kind'],
        'from_id'      => $t['from_user_id'] !== null ? (int)$t['from_user_id'] : null,
        'from'         => $names['from'],
        'to_id'        => (int)$t['to_user_id'],
        'to'           => $names['to'],
        'by'           => $names['by'],
        'by_me'        => (int)$t['created_by'] === $me,
        'for_me'       => (int)$t['decider_id'] === $me,
        // Admins may answer a colleague's request on the owner's behalf.
        'can_answer'   => (int)$t['decider_id'] === $me || ($t['kind'] === 'request' && is_admin($u)),
        'can_cancel'   => (int)$t['created_by'] === $me || is_admin($u),
        'note'         => $t['note'],
        'status'       => $t['status'],
        'created_at'   => iso($t['created_at']),
    ];
}

function transfer_names(array $t): array
{
    $ids = array_values(array_unique(array_filter([(int)$t['from_user_id'], (int)$t['to_user_id'], (int)$t['created_by']])));
    $map = $ids ? array_column(q('SELECT id, name FROM users WHERE id IN (' . in_placeholders($ids) . ')', $ids)->fetchAll(), 'name', 'id') : [];
    return [
        'from' => $map[(int)$t['from_user_id']] ?? null,
        'to'   => $map[(int)$t['to_user_id']] ?? 'someone',
        'by'   => $map[(int)$t['created_by']] ?? 'Someone',
    ];
}

/** Handovers waiting for this user's answer (heartbeat), newest first. */
function transfers_for_user(array $u): array
{
    $rows = q("SELECT t.*, c.visitor_name, c.project_id, p.name AS project_name
               FROM chat_transfers t JOIN conversations c ON c.id = t.conversation_id JOIN projects p ON p.id = c.project_id
               WHERE t.decider_id = ? AND t.status = 'pending' AND c.deleted_at IS NULL
                 AND t.created_at >= (UTC_TIMESTAMP() - INTERVAL " . TRANSFER_TTL_HOURS . " HOUR)
               ORDER BY t.id DESC LIMIT 10", [$u['id']])->fetchAll();
    $out = [];
    foreach ($rows as $r) {
        if (!can_access_project($u, (int)$r['project_id'])) {
            continue;
        }
        $out[] = transfer_out($r, $u) + [
            'conversation_id' => (int)$r['conversation_id'],
            'visitor'         => $r['visitor_name'] ?: 'Visitor #' . $r['conversation_id'],
            'project'         => $r['project_name'],
        ];
    }
    return $out;
}

/** This user's own handovers answered in the last 2 minutes (heartbeat shows the outcome once). */
function transfer_updates_for_user(array $u): array
{
    $rows = q("SELECT t.*, c.visitor_name FROM chat_transfers t JOIN conversations c ON c.id = t.conversation_id
               WHERE t.created_by = ? AND t.status IN ('accepted', 'declined') AND t.decided_at >= (UTC_TIMESTAMP() - INTERVAL 2 MINUTE)
                 AND (t.decided_by IS NULL OR t.decided_by <> ?)
               ORDER BY t.id DESC LIMIT 10", [$u['id'], $u['id']])->fetchAll();
    return array_map(fn($r) => transfer_out($r, $u) + [
        'conversation_id' => (int)$r['conversation_id'],
        'visitor'         => $r['visitor_name'] ?: 'Visitor #' . $r['conversation_id'],
        'decided_by'      => user_name_of($r['decided_by'] !== null ? (int)$r['decided_by'] : null),
    ], $rows);
}

function user_name_of(?int $id): ?string
{
    if (!$id) {
        return null;
    }
    $n = q('SELECT name FROM users WHERE id = ?', [$id])->fetchColumn();
    return $n === false ? null : (string)$n;
}

/** Phone / desktop notification for one user (all their devices). */
function push_to_user(int $userId, string $title, string $body, int $convId, string $tag = ''): void
{
    if (!function_exists('push_supported') || !push_supported()) {
        return;
    }
    $subs = q('SELECT s.*, u.role FROM push_subscriptions s JOIN users u ON u.id = s.user_id WHERE s.user_id = ?', [$userId])->fetchAll();
    if (!$subs) {
        return;
    }
    push_send($subs, [
        'title' => $title,
        'body'  => $body,
        'url'   => 'inbox.php?c=' . $convId,
        'conversation_id' => $convId,
        'tag'   => $tag,
        'badge' => push_badge_count(['id' => $userId, 'role' => $subs[0]['role']]),
    ]);
}

/** Notify whoever must answer a new handover. Runs after the response. */
function transfer_notify_new(int $transferId): void
{
    $t = q('SELECT t.*, c.visitor_name, p.name AS project_name FROM chat_transfers t
            JOIN conversations c ON c.id = t.conversation_id JOIN projects p ON p.id = c.project_id WHERE t.id = ?', [$transferId])->fetch();
    if (!$t || $t['status'] !== 'pending') {
        return;
    }
    $n = transfer_names($t);
    $visitor = $t['visitor_name'] ?: 'Visitor #' . $t['conversation_id'];
    $body = $t['kind'] === 'offer'
        ? $n['by'] . ' wants to hand you the chat with ' . $visitor . ' (' . $t['project_name'] . '). Tap to accept.'
        : $n['by'] . ' asks you for the chat with ' . $visitor . ' (' . $t['project_name'] . '). Tap to answer.';
    if (!empty($t['note'])) {
        $body .= ' "' . mb_substr((string)$t['note'], 0, 80) . '"';
    }
    push_to_user((int)$t['decider_id'], $t['kind'] === 'offer' ? 'Chat assigned to you' : 'Chat handover request', $body,
        (int)$t['conversation_id'], 'transfer-' . $t['id']);
}

/** Tell the person who asked how it went. Runs after the response. */
function transfer_notify_answer(int $transferId): void
{
    $t = q('SELECT t.*, c.visitor_name FROM chat_transfers t JOIN conversations c ON c.id = t.conversation_id WHERE t.id = ?', [$transferId])->fetch();
    if (!$t || !in_array($t['status'], ['accepted', 'declined'], true) || (int)$t['decided_by'] === (int)$t['created_by']) {
        return;
    }
    $who = user_name_of($t['decided_by'] !== null ? (int)$t['decided_by'] : null) ?? 'Your colleague';
    $visitor = $t['visitor_name'] ?: 'Visitor #' . $t['conversation_id'];
    $ok = $t['status'] === 'accepted';
    $body = $t['kind'] === 'offer'
        ? $who . ($ok ? ' accepted the chat with ' : ' declined the chat with ') . $visitor . ($ok ? '.' : '. It stays with you.')
        : $who . ($ok ? ' handed you the chat with ' : ' declined your request for the chat with ') . $visitor . '.';
    push_to_user((int)$t['created_by'], $ok ? 'Handover accepted' : 'Handover declined', $body, (int)$t['conversation_id'], 'transfer-' . $t['id']);
}
