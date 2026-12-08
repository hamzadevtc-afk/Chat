<?php
/**
 * Conversation domain helpers shared by the dashboard API and the widget API:
 * activity events, presence, preferences, audit log, trash retention.
 */
declare(strict_types=1);

const VIEWER_STALE_SECONDS = 40;   // a viewer row older than this means the agent left
const TYPING_SECONDS = 6;          // "is typing" shows for this long after the last keystroke
const TRASH_RETENTION_DEFAULT = 30; // days; 0 = keep deleted conversations forever

/** Activity types shown in the conversation timeline (never sent to visitors). */
function event_types(): array
{
    return ['joined', 'left', 'replied', 'assigned', 'unassigned', 'closed', 'reopened', 'deleted', 'restored', 'blocked', 'unblocked',
        'transfer_offered', 'transfer_requested', 'transferred', 'transfer_declined', 'transfer_cancelled', 'taken_over', 'claimed'];
}

function log_event(int $convId, ?array $u, string $type, ?string $detail = null): void
{
    q('INSERT INTO conversation_events (conversation_id, user_id, actor_name, type, detail, created_at) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP())',
        [$convId, $u['id'] ?? null, $u['name'] ?? null, $type, $detail !== null ? mb_substr($detail, 0, 255) : null]);
}

function event_out(array $e): array
{
    return [
        'id'         => (int)$e['id'],
        'type'       => $e['type'],
        'user_id'    => $e['user_id'] !== null ? (int)$e['user_id'] : null,
        'actor'      => $e['actor_name'],
        'detail'     => $e['detail'],
        'created_at' => iso($e['created_at']),
    ];
}

function audit(?array $u, string $action, string $target, ?string $detail = null): void
{
    q('INSERT INTO audit_log (user_id, actor_name, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP())',
        [$u['id'] ?? null, $u['name'] ?? null, $action, $target, $detail !== null ? mb_substr($detail, 0, 500) : null]);
}

/* ---------------- Notification preferences (per user, all devices) ---------------- */

function pref_defaults(): array
{
    return ['sound' => true, 'volume' => 70, 'tone' => 'chime', 'desktop' => true, 'only_mine' => false, 'repeat' => true];
}

function user_prefs(array $u): array
{
    $p = json_decode((string)($u['prefs_json'] ?? ''), true);
    return sanitize_prefs(is_array($p) ? $p : [], pref_defaults());
}

/** Merge raw input over $base and validate every key. */
function sanitize_prefs(array $in, array $base): array
{
    $out = $base;
    $bool = fn($v) => in_array($v, [true, 1, '1', 'true', 'on'], true);
    if (array_key_exists('sound', $in)) $out['sound'] = $bool($in['sound']);
    if (array_key_exists('desktop', $in)) $out['desktop'] = $bool($in['desktop']);
    if (array_key_exists('only_mine', $in)) $out['only_mine'] = $bool($in['only_mine']);
    if (array_key_exists('repeat', $in)) $out['repeat'] = $bool($in['repeat']);
    if (array_key_exists('volume', $in) && is_numeric($in['volume'])) $out['volume'] = max(0, min(100, (int)$in['volume']));
    if (array_key_exists('tone', $in) && in_array($in['tone'], ['chime', 'soft', 'pop'], true)) $out['tone'] = $in['tone'];
    return $out;
}

/* ---------------- Presence ---------------- */

/** Remove viewer rows that stopped sending heartbeats; record "left" once per row. */
function prune_stale_viewers(): void
{
    $rows = q('SELECT v.conversation_id, v.user_id, u.name FROM conversation_viewers v JOIN users u ON u.id = v.user_id
               WHERE v.last_seen_at < (UTC_TIMESTAMP() - INTERVAL ' . VIEWER_STALE_SECONDS . ' SECOND) LIMIT 50')->fetchAll();
    foreach ($rows as $r) {
        leave_conversation((int)$r['conversation_id'], ['id' => (int)$r['user_id'], 'name' => $r['name']], true);
    }
}

/** Delete one viewer row; log "left" only if this call actually removed it (no duplicates under races). */
function leave_conversation(int $convId, array $u, bool $staleOnly = false): void
{
    $sql = 'DELETE FROM conversation_viewers WHERE conversation_id = ? AND user_id = ?';
    if ($staleOnly) {
        $sql .= ' AND last_seen_at < (UTC_TIMESTAMP() - INTERVAL ' . VIEWER_STALE_SECONDS . ' SECOND)';
    }
    if (q($sql, [$convId, $u['id']])->rowCount() === 1) {
        log_event($convId, $u, 'left');
    }
}

/** Mark the user as viewing $convId. Logs "joined" on arrival. Other conversations are untouched (multiple tabs). */
function touch_viewer(int $convId, array $u, bool $typing): void
{
    if ($convId <= 0) {
        return;
    }
    $typingSql = $typing ? 'UTC_TIMESTAMP()' : 'NULL';
    $row = q('SELECT last_seen_at >= (UTC_TIMESTAMP() - INTERVAL 5 SECOND) AS fresh, typing_at IS NOT NULL AS typing
              FROM conversation_viewers WHERE conversation_id = ? AND user_id = ?', [$convId, $u['id']])->fetch();
    if ($row && (int)$row['fresh'] === 1 && (bool)(int)$row['typing'] === $typing && !$typing) {
        return; // nothing changed: skip the write (presence is good for VIEWER_STALE_SECONDS)
    }
    $n = $row ? q("UPDATE conversation_viewers SET last_seen_at = UTC_TIMESTAMP(), typing_at = $typingSql WHERE conversation_id = ? AND user_id = ?",
        [$convId, $u['id']])->rowCount() : 0;
    if ($n === 0) {
        // INSERT IGNORE: a parallel request may have inserted it a moment ago.
        $ins = q("INSERT IGNORE INTO conversation_viewers (conversation_id, user_id, joined_at, last_seen_at, typing_at)
                  VALUES (?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP(), $typingSql)", [$convId, $u['id']])->rowCount();
        if ($ins === 1) {
            log_event($convId, $u, 'joined');
        }
    }
}

/** Other agents currently viewing each conversation: [convId => [[id,name,typing],...]]. */
function viewers_for(array $convIds, int $exceptUserId = 0): array
{
    if (!$convIds) {
        return [];
    }
    $rows = q('SELECT v.conversation_id, v.user_id, u.name,
                      (v.typing_at IS NOT NULL AND v.typing_at >= (UTC_TIMESTAMP() - INTERVAL ' . TYPING_SECONDS . ' SECOND)) AS typing
               FROM conversation_viewers v JOIN users u ON u.id = v.user_id
               WHERE v.conversation_id IN (' . in_placeholders($convIds) . ')
                 AND v.last_seen_at >= (UTC_TIMESTAMP() - INTERVAL ' . VIEWER_STALE_SECONDS . ' SECOND)
               ORDER BY v.joined_at', $convIds)->fetchAll();
    $out = [];
    foreach ($rows as $r) {
        if ((int)$r['user_id'] === $exceptUserId) {
            continue;
        }
        $out[(int)$r['conversation_id']][] = ['id' => (int)$r['user_id'], 'name' => $r['name'], 'typing' => (bool)$r['typing']];
    }
    return $out;
}

/** Is any agent typing in this conversation right now? (shown to the visitor, without a name) */
function agent_typing(int $convId): bool
{
    return (bool)q('SELECT 1 FROM conversation_viewers WHERE conversation_id = ? AND typing_at >= (UTC_TIMESTAMP() - INTERVAL ' . TYPING_SECONDS . ' SECOND) LIMIT 1',
        [$convId])->fetchColumn();
}

/* ---------------- Project access for assignment ---------------- */

/** Users who may work on a project: every admin plus agents assigned to it. */
function project_team(int $projectId): array
{
    return q("SELECT u.id, u.name, u.role, (u.is_away = 0 AND u.last_seen_at >= UTC_TIMESTAMP() - INTERVAL 120 SECOND) AS online FROM users u
              WHERE u.role = 'admin' OR EXISTS (SELECT 1 FROM project_users pu WHERE pu.project_id = ? AND pu.user_id = u.id)
              ORDER BY u.name", [$projectId])->fetchAll();
}

/**
 * Unassign conversations whose assignee was deleted, or is an agent who no longer
 * has access to that project. Call after deleting a user or changing project access.
 */
function release_orphaned_assignments(?array $by): int
{
    $rows = q("SELECT c.id, c.assigned_user_id, u.name FROM conversations c
               LEFT JOIN users u ON u.id = c.assigned_user_id
               WHERE c.assigned_user_id IS NOT NULL AND (u.id IS NULL OR (u.role = 'agent'
                     AND NOT EXISTS (SELECT 1 FROM project_users pu WHERE pu.project_id = c.project_id AND pu.user_id = u.id)))")->fetchAll();
    foreach ($rows as $r) {
        if (q('UPDATE conversations SET assigned_user_id = NULL WHERE id = ? AND assigned_user_id = ?', [$r['id'], $r['assigned_user_id']])->rowCount()) {
            log_event((int)$r['id'], $by, 'unassigned', ($r['name'] ?? 'a removed user') . ' (no longer has access)');
        }
    }
    return count($rows);
}

/* ---------------- Trash retention ---------------- */

function trash_retention_days(): int
{
    $v = q("SELECT value FROM settings WHERE name = 'trash_retention_days'")->fetchColumn();
    return $v === false ? TRASH_RETENTION_DEFAULT : max(0, (int)$v);
}

/** Permanently remove conversations that have been in the trash longer than the retention period. Runs at most hourly. */
function purge_expired_trash(): int
{
    $now = time();
    q("INSERT IGNORE INTO settings (name, value) VALUES ('last_trash_purge', '0')");
    // Claim the hourly slot atomically: only one concurrent request gets rowCount 1.
    $claimed = q("UPDATE settings SET value = ? WHERE name = 'last_trash_purge' AND CAST(value AS UNSIGNED) <= ?",
        [(string)$now, $now - 3600])->rowCount();
    if ($claimed !== 1) {
        return 0;
    }
    $days = trash_retention_days();
    if ($days === 0) {
        return 0;
    }
    $age = 'deleted_at IS NOT NULL AND deleted_at < (UTC_TIMESTAMP() - INTERVAL ' . $days . ' DAY)';
    $ids = q("SELECT id FROM conversations WHERE $age LIMIT 200")->fetchAll(PDO::FETCH_COLUMN);
    $n = 0;
    foreach ($ids as $id) {
        // Re-check the age: it may have been restored (or re-deleted) since the SELECT.
        if (q("DELETE FROM conversations WHERE id = ? AND $age", [$id])->rowCount() === 1) {
            audit(null, 'purge_expired', 'conversation:' . $id, "in trash longer than $days days");
            $n++;
        }
    }
    return $n;
}
