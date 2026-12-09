<?php
/**
 * Dashboard API. JSON only, logged-in session required, CSRF token on every
 * POST (X-CSRF-Token header, or a `_csrf` field for navigator.sendBeacon),
 * project access checked on every call. Documented in docs/API.md.
 */
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';
require __DIR__ . '/../includes/auth.php';

header('Cache-Control: no-store');
$u = require_login_api();
$action = (string)($_GET['action'] ?? '');
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

const PAGE_MESSAGES = 50;

$routes = [
    'heartbeat'            => 'POST',
    'conversations'        => 'GET',
    'messages'             => 'GET',
    'reply'                => 'POST',
    'set_status'           => 'POST',
    'assign'               => 'POST',
    'transfer'             => 'POST',
    'request_chat'         => 'POST',
    'transfer_answer'      => 'POST',
    'transfer_cancel'      => 'POST',
    'take_over'            => 'POST',
    'set_away'             => 'POST',
    'set_prefs'            => 'POST',
    'leave'                => 'POST',
    'delete_conversation'  => 'POST',
    'restore_conversation' => 'POST',
    'purge_conversation'   => 'POST',
    'push_key'             => 'GET',
    'push_subscribe'       => 'POST',
    'push_unsubscribe'     => 'POST',
    'push_test'            => 'POST',
    'block'                => 'POST',
    'unblock'              => 'POST',
    'upload_image'         => 'POST',
    'bulk'                 => 'POST',
    'empty_trash'          => 'POST',
    'live_visitors'        => 'GET',
    'invite_visitor'       => 'POST',
];
if (!isset($routes[$action])) {
    json_err('unknown_action', 400);
}
if ($routes[$action] !== $method) {
    json_err('method_not_allowed', 405);
}
if ($method === 'POST' && !csrf_valid($_SERVER['HTTP_X_CSRF_TOKEN'] ?? ($_POST['_csrf'] ?? null))) {
    json_err('bad_csrf', 403);
}
session_write_close(); // don't block parallel requests

/**
 * Load a conversation the user may access, or stop with 404 (same answer for
 * "missing" and "forbidden"). Deleted conversations only when $allowDeleted.
 */
function conversation_for(array $u, int $cid, bool $allowDeleted = false, bool $lock = false): array
{
    $c = q('SELECT c.*, p.name AS project_name, p.brand_color, p.theme_json AS project_theme
            FROM conversations c JOIN projects p ON p.id = c.project_id WHERE c.id = ?' . ($lock ? ' FOR UPDATE' : ''), [$cid])->fetch();
    if (!$c || !can_access_project($u, (int)$c['project_id'])) {
        json_err('not_found', 404);
    }
    if ($c['deleted_at'] !== null && !$allowDeleted) {
        json_err('deleted', 409);
    }
    return $c;
}

function agent_message_out(array $m): array
{
    return [
        'id'         => (int)$m['id'],
        'sender'     => $m['sender'],
        'user_id'    => isset($m['user_id']) && $m['user_id'] !== null ? (int)$m['user_id'] : null,
        'name'       => $m['agent_name'] ?? null,
        'body'       => $m['body'],
        'client_id'  => $m['client_id'] ?? null,
        'kind'       => $m['kind'] ?? null,
        'created_at' => iso($m['created_at']),
    ];
}

function user_name(?int $id): ?string
{
    if (!$id) {
        return null;
    }
    $n = q('SELECT name FROM users WHERE id = ?', [$id])->fetchColumn();
    return $n === false ? null : $n;
}

function conversation_out(array $c, array $u): array
{
    return [
        'id'               => (int)$c['id'],
        'project_id'       => (int)$c['project_id'],
        'project_name'     => $c['project_name'],
        'brand_color'      => $c['brand_color'],
        'visitor_name'     => $c['visitor_name'],
        'visitor_email'    => $c['visitor_email'],
        'visitor_phone'    => $c['visitor_phone'] ?? null,
        'topic'            => $c['visitor_topic'] ?? null,
        'topic_label'      => topic_label($c['project_theme'] ?? null),
        'practice'         => $c['visitor_practice'] ?? null,
        'practice_label'   => practice_label($c['project_theme'] ?? null),
        'presence'         => visitor_presence($c),
        'page_url'         => $c['page_url'],
        'referrer'         => $c['referrer'],
        'ip_address'       => $c['ip_address'],
        'user_agent'       => $c['user_agent'],
        'status'           => $c['status'],
        'assigned_user_id' => $c['assigned_user_id'] !== null ? (int)$c['assigned_user_id'] : null,
        'assigned_to'      => user_name($c['assigned_user_id'] !== null ? (int)$c['assigned_user_id'] : null),
        'visitor_read_id'  => (int)$c['visitor_read_id'],
        'deleted_at'       => iso($c['deleted_at']),
        'deleted_by'       => user_name($c['deleted_by'] !== null ? (int)$c['deleted_by'] : null),
        'created_at'       => iso($c['created_at']),
        'team'             => array_map(fn($r) => ['id' => (int)$r['id'], 'name' => $r['name'], 'online' => (bool)$r['online']], project_team((int)$c['project_id'])),
        'can_delete'       => is_admin($u),
        // Visitor details panel: journey from the widget, IP facts, bot-check result, verdict.
        'visitor'          => [
            'info'       => json_decode((string)($c['visitor_info'] ?? ''), true),
            'ip'         => json_decode((string)($c['ip_info'] ?? ''), true),
            'lookup'     => !ip_lookup_enabled() ? 'off' : (!ip_is_public((string)$c['ip_address']) ? 'private' : (empty($c['ip_info']) ? 'pending' : 'done')),
            'seen_at'    => iso($c['visitor_seen_at'] ?? null),
            'online'     => !empty($c['visitor_seen_at']) && strtotime($c['visitor_seen_at'] . ' UTC') >= time() - 45,
            'disposable' => email_is_disposable_cached($c),
            'blocked'    => [
                'ip'    => (bool)q("SELECT 1 FROM blocklist WHERE kind = 'ip' AND value = ?", [(string)$c['ip_address']])->fetchColumn(),
                'email' => !empty($c['visitor_email']) && (bool)q("SELECT 1 FROM blocklist WHERE kind = 'email' AND value = ?", [strtolower((string)$c['visitor_email'])])->fetchColumn(),
            ],
        ],
        'trust'            => visitor_trust($c),
        // Only the assigned agent replies; an unassigned chat is open to the team (the first reply claims it).
        'can_reply'        => $c['assigned_user_id'] === null || (int)$c['assigned_user_id'] === (int)$u['id'],
        'transfer'         => transfer_out(transfer_pending((int)$c['id']), $u),
    ];
}

/** Run $fn in a transaction; always rolls back on error. */
function tx(callable $fn)
{
    $pdo = db();
    $pdo->beginTransaction();
    try {
        $r = $fn();
        $pdo->commit();
        return $r;
    } catch (Throwable $ex) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $ex;
    }
}

try {
    $pids = user_project_ids($u);
    $in = $method === 'POST' ? $_POST : $_GET;

    switch ($action) {
        /* ------------------------------------------------------------------
         * heartbeat: presence + everything the badges and alerts need.
         *   viewing  conversation id open in this tab (0 = none)
         *   typing   1 while the agent is typing a reply
         *   since    highest visitor message id this device already alerted on
         *            (omit on first call: only the baseline is returned)
         * ---------------------------------------------------------------- */
        case 'heartbeat':
            // Light on the database: "last seen" is only rewritten every 15 s, and the clean-up jobs run on
            // about one heartbeat in ten (every dashboard tab sends one every few seconds).
            q('UPDATE users SET last_seen_at = UTC_TIMESTAMP() WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < (UTC_TIMESTAMP() - INTERVAL 15 SECOND))', [$u['id']]);
            $housekeeping = random_int(1, max(1, (int)cfg('housekeeping_every', 10))) === 1;
            if ($housekeeping) {
                prune_stale_viewers();
            }
            // `viewing` = the conversation open in this tab. Presence is per conversation:
            // another tab (or a page without a conversation) never makes the agent "leave".
            // Leaving is explicit (action=leave) or by timeout (prune_stale_viewers).
            $reportsViewing = array_key_exists('viewing', $in);
            $viewing = (int)($in['viewing'] ?? 0);
            if ($viewing > 0) {
                $vc = q('SELECT project_id, deleted_at FROM conversations WHERE id = ?', [$viewing])->fetch();
                if (!$vc || $vc['deleted_at'] !== null || !can_access_project($u, (int)$vc['project_id'])) {
                    $viewing = 0;
                }
            }
            if ($reportsViewing && $viewing > 0) {
                touch_viewer($viewing, $u, ($in['typing'] ?? '0') === '1');
            }
            if ($housekeeping) {
                purge_expired_trash();
                live_purge(); // visitors who left the websites
            }

            $per = [];
            $totalMsgs = 0;
            $latest = 0;
            $alerts = [];
            if ($pids) {
                $ph = in_placeholders($pids);
                foreach (q("SELECT project_id, SUM(unread_for_agent > 0) AS convs, SUM(unread_for_agent) AS msgs
                            FROM conversations WHERE project_id IN ($ph) AND unread_for_agent > 0 AND deleted_at IS NULL
                            GROUP BY project_id", $pids)->fetchAll() as $r) {
                    $per[(int)$r['project_id']] = (int)$r['convs'];
                    $totalMsgs += (int)$r['msgs'];
                }
                $latest = (int)q("SELECT COALESCE(MAX(last_visitor_message_id), 0) FROM conversations
                                  WHERE project_id IN ($ph) AND deleted_at IS NULL", $pids)->fetchColumn();
                $since = $in['since'] ?? '';
                if ($since !== '' && ctype_digit((string)$since) && $latest > (int)$since) {
                    $rows = q("SELECT c.id, c.project_id, c.visitor_name, c.assigned_user_id, c.last_visitor_message_id, p.name AS project_name,
                                      (SELECT m.body FROM messages m WHERE m.id = c.last_visitor_message_id) AS body
                               FROM conversations c JOIN projects p ON p.id = c.project_id
                               WHERE c.project_id IN ($ph) AND c.deleted_at IS NULL AND c.last_visitor_message_id > ?
                                 AND (c.assigned_user_id IS NULL OR c.assigned_user_id = ?)
                               ORDER BY c.last_visitor_message_id DESC LIMIT 20", [...$pids, (int)$since, $u['id']])->fetchAll();
                    foreach ($rows as $r) {
                        $alerts[] = [
                            'conversation_id' => (int)$r['id'],
                            'message_id'      => (int)$r['last_visitor_message_id'],
                            'project_id'      => (int)$r['project_id'],
                            'project_name'    => $r['project_name'],
                            'visitor_name'    => $r['visitor_name'],
                            'assigned_user_id'=> $r['assigned_user_id'] !== null ? (int)$r['assigned_user_id'] : null,
                            'preview'         => mb_substr((string)$r['body'], 0, 140),
                        ];
                    }
                }
            }
            json_ok([
                'projects'         => (object)$per,
                'unread_chats'     => array_sum($per),
                'unread_msgs'      => $totalMsgs,
                'latest_visitor_id'=> $latest,
                'alerts'           => $alerts,
                'viewing'          => $viewing,
                'viewers'          => $viewing ? (viewers_for([$viewing], (int)$u['id'])[$viewing] ?? []) : [],
                'is_away'          => (bool)$u['is_away'],
                'prefs'            => user_prefs($u),
                'user'             => ['id' => (int)$u['id'], 'name' => $u['name'], 'role' => $u['role']],
                'transfers'        => transfers_for_user($u),          // waiting for my answer
                'transfer_updates' => transfer_updates_for_user($u),   // my handovers answered just now
            ]);

        /* ------------------------------------------------------------------ */
        case 'conversations':
            $pid = (int)($in['project_id'] ?? 0);
            if ($pid && !can_access_project($u, $pid)) {
                json_err('not_found', 404);
            }
            $scope = $pid ? [$pid] : $pids;
            if (!$scope) {
                json_ok(['conversations' => [], 'has_more' => false]);
            }
            $where = ['c.project_id IN (' . in_placeholders($scope) . ')'];
            $params = $scope;
            $filter = (string)($in['status'] ?? 'open');
            if ($filter === 'trash' && !is_admin($u)) {
                json_err('forbidden', 403); // Trash is admin-only, also through the API
            }
            if ($filter === 'trash') {
                $where[] = 'c.deleted_at IS NOT NULL';
            } else {
                $where[] = 'c.deleted_at IS NULL';
                if (in_array($filter, ['open', 'closed'], true)) {
                    $where[] = 'c.status = ?';
                    $params[] = $filter;
                } elseif ($filter === 'mine') {
                    $where[] = "c.status = 'open' AND c.assigned_user_id = ?";
                    $params[] = $u['id'];
                } elseif ($filter === 'unassigned') {
                    $where[] = "c.status = 'open' AND c.assigned_user_id IS NULL";
                }
            }
            $search = trim((string)($in['q'] ?? ''));
            if ($search !== '') {
                $like = '%' . addcslashes(mb_substr($search, 0, 100), '%_\\') . '%';
                $where[] = '(c.visitor_name LIKE ? OR c.visitor_email LIKE ? OR c.id = ?)';
                array_push($params, $like, $like, ctype_digit(ltrim($search, '#')) ? (int)ltrim($search, '#') : 0);
            }
            // One request returns everything the client has scrolled to (no N-page refetch).
            $limit = max(1, min(300, (int)($in['limit'] ?? 30)));
            $order = $filter === 'trash' ? 'c.deleted_at DESC, c.id DESC' : 'c.last_message_at DESC, c.id DESC';
            $rows = q('SELECT c.id, c.project_id, c.visitor_name, c.visitor_email, c.status, c.unread_for_agent, c.last_message_at,
                              c.assigned_user_id, c.deleted_at, c.deleted_by, ua.name AS assigned_to, ud.name AS deleted_by_name,
                              p.name AS project_name, p.brand_color,
                              c.visitor_topic, c.visitor_practice, c.visitor_seen_at, c.widget_open, c.visitor_left_at,
                              lm.body AS preview, lm.sender AS preview_sender, lm.kind AS preview_kind
                       FROM conversations c
                       JOIN projects p ON p.id = c.project_id
                       LEFT JOIN users ua ON ua.id = c.assigned_user_id
                       LEFT JOIN users ud ON ud.id = c.deleted_by
                       LEFT JOIN messages lm ON lm.id = (SELECT MAX(m.id) FROM messages m WHERE m.conversation_id = c.id)
                       WHERE ' . implode(' AND ', $where) . "
                       ORDER BY $order
                       LIMIT " . ($limit + 1), $params)->fetchAll();
            $more = count($rows) > $limit;
            $rows = array_slice($rows, 0, $limit);
            $viewers = viewers_for(array_map(fn($r) => (int)$r['id'], $rows), (int)$u['id']);
            json_ok([
                'has_more' => $more,
                'conversations' => array_map(fn($r) => [
                    'id'              => (int)$r['id'],
                    'project_id'      => (int)$r['project_id'],
                    'project_name'    => $r['project_name'],
                    'brand_color'     => $r['brand_color'],
                    'visitor_name'    => $r['visitor_name'],
                    'visitor_email'   => $r['visitor_email'],
                    'status'          => $r['status'],
                    'unread'          => (int)$r['unread_for_agent'],
                    'preview'         => $r['preview_kind'] === 'form' ? 'Filled in the form' . (($r['visitor_practice'] ?: $r['visitor_topic']) ? ' · ' . ($r['visitor_practice'] ?: $r['visitor_topic']) : '') : mb_substr((string)$r['preview'], 0, 140),
                    'topic'           => $r['visitor_topic'],
                    'practice'        => $r['visitor_practice'],
                    'presence'        => visitor_presence($r),
                    'preview_sender'  => $r['preview_sender'],
                    'last_message_at' => iso($r['last_message_at']),
                    'assigned_user_id'=> $r['assigned_user_id'] !== null ? (int)$r['assigned_user_id'] : null,
                    'assigned_to'     => $r['assigned_to'],
                    'deleted_at'      => iso($r['deleted_at']),
                    'deleted_by'      => $r['deleted_by_name'],
                    'viewers'         => $viewers[(int)$r['id']] ?? [],
                ], $rows),
            ]);

        /* ------------------------------------------------------------------
         * messages: thread + activity log.
         *   (none)                latest PAGE_MESSAGES messages + their events
         *   after_id, after_event new messages / events since the last poll
         *   before_id             one older page (lazy history)
         * ---------------------------------------------------------------- */
        case 'messages':
            $c = conversation_for($u, (int)($in['conversation_id'] ?? 0), is_admin($u));
            $cid = (int)$c['id'];
            // Only the dashboard itself (it sends the CSRF header) marks read or takes a chat: a link on another site can't.
            $fromDashboard = csrf_valid($_SERVER['HTTP_X_CSRF_TOKEN'] ?? null);
            // The first person to open a new (unassigned, open) chat becomes its owner. Atomic: if two
            // people open it at the same moment, exactly one gets it.
            if ($fromDashboard && !empty($in['claim']) && $c['deleted_at'] === null && $c['status'] === 'open' && $c['assigned_user_id'] === null) {
                $took = q('UPDATE conversations SET assigned_user_id = ?, updated_at = UTC_TIMESTAMP()
                           WHERE id = ? AND assigned_user_id IS NULL AND deleted_at IS NULL AND status = \'open\'', [$u['id'], $cid])->rowCount();
                if ($took) {
                    transfer_expire_all($cid);
                    log_event($cid, $u, 'claimed');
                }
                $c = conversation_for($u, $cid, is_admin($u));
            }
            $after = max(0, (int)($in['after_id'] ?? 0));
            $afterEvent = max(0, (int)($in['after_event'] ?? 0));
            $before = max(0, (int)($in['before_id'] ?? 0));
            $sql = 'SELECT m.id, m.sender, m.user_id, m.body, m.client_id, m.kind, m.created_at, us.name AS agent_name
                    FROM messages m LEFT JOIN users us ON us.id = m.user_id WHERE m.conversation_id = ?';
            $hasMoreBefore = false;
            $events = [];
            if ($after > 0 || $afterEvent > 0) {
                $msgs = q($sql . ' AND m.id > ? ORDER BY m.id ASC LIMIT 500', [$cid, $after])->fetchAll();
                $events = q('SELECT * FROM conversation_events WHERE conversation_id = ? AND id > ? ORDER BY id ASC LIMIT 500', [$cid, $afterEvent])->fetchAll();
            } else {
                $msgs = $before > 0
                    ? q($sql . ' AND m.id < ? ORDER BY m.id DESC LIMIT ' . (PAGE_MESSAGES + 1), [$cid, $before])->fetchAll()
                    : q($sql . ' ORDER BY m.id DESC LIMIT ' . (PAGE_MESSAGES + 1), [$cid])->fetchAll();
                $hasMoreBefore = count($msgs) > PAGE_MESSAGES;
                $msgs = array_reverse(array_slice($msgs, 0, PAGE_MESSAGES));
                // Events in the same time window as this page of messages.
                $evSql = 'SELECT * FROM conversation_events WHERE conversation_id = ?';
                $evParams = [$cid];
                if ($hasMoreBefore && $msgs) {
                    $evSql .= ' AND created_at >= ?';
                    $evParams[] = $msgs[0]['created_at'];
                }
                if ($before > 0) {
                    $evSql .= ' AND created_at < (SELECT created_at FROM messages WHERE id = ?)';
                    $evParams[] = $before;
                }
                $events = q($evSql . ' ORDER BY id DESC LIMIT 500', $evParams)->fetchAll();
                $events = array_reverse($events);
            }
            // Mark read (agents share one inbox, as before).
            if ($c['deleted_at'] === null) {
                $maxId = (int)q('SELECT COALESCE(MAX(id), 0) FROM messages WHERE conversation_id = ?', [$cid])->fetchColumn();
                if ($fromDashboard && ((int)$c['unread_for_agent'] > 0 || (int)$c['agent_read_id'] < $maxId)) {
                    q('UPDATE conversations SET unread_for_agent = 0, agent_read_id = GREATEST(agent_read_id, ?) WHERE id = ?', [$maxId, $cid]);
                }
            }
            json_ok([
                'conversation'    => conversation_out($c, $u),
                'messages'        => array_map('agent_message_out', $msgs),
                'events'          => array_map('event_out', $events),
                'has_more_before' => $hasMoreBefore,
                'viewers'         => viewers_for([$cid], (int)$u['id'])[$cid] ?? [],
            ]);

        /* ------------------------------------------------------------------
         * reply: idempotent (client_id), refuses to post over a reply another
         * agent sent since `last_seen_id` unless force=1.
         * ---------------------------------------------------------------- */
        case 'reply':
            $cid = (int)($in['conversation_id'] ?? 0);
            $body = clean_text($in['body'] ?? '');
            $clientId = (string)($in['client_id'] ?? '');
            if ($clientId !== '' && !preg_match('/^[A-Za-z0-9_-]{8,40}$/', $clientId)) {
                json_err('invalid_client_id', 422);
            }
            if ($body === '') {
                json_err('empty_message', 422);
            }
            if (mb_strlen($body) > 2000) {
                json_err('too_long', 422);
            }
            $lastSeen = (int)($in['last_seen_id'] ?? 0);
            $force = ($in['force'] ?? '0') === '1';

            // A retry of a reply that was already stored answers with the stored copy, even if the
            // conversation was closed or deleted in the meantime (the reply did get saved).
            if ($clientId !== '') {
                conversation_for($u, $cid, true);
                $dup = q("SELECT m.*, us.name AS agent_name FROM messages m LEFT JOIN users us ON us.id = m.user_id
                          WHERE m.conversation_id = ? AND m.client_id = ? AND m.sender = 'agent'", [$cid, $clientId])->fetch();
                if ($dup) {
                    json_ok(['message' => agent_message_out($dup), 'duplicate' => true]);
                }
            }
            $result = tx(function () use ($u, $cid, $body, $clientId, $lastSeen, $force) {
                $c = conversation_for($u, $cid, false, true); // row lock serialises concurrent replies
                if ($clientId !== '') {
                    $dup = q('SELECT m.*, us.name AS agent_name FROM messages m LEFT JOIN users us ON us.id = m.user_id
                              WHERE m.conversation_id = ? AND m.client_id = ?', [$cid, $clientId])->fetch();
                    if ($dup) {
                        return ['message' => agent_message_out($dup), 'duplicate' => true];
                    }
                }
                if (!$force) {
                    if ($lastSeen > 0) {
                        $others = q("SELECT DISTINCT us.name FROM messages m JOIN users us ON us.id = m.user_id
                                     WHERE m.conversation_id = ? AND m.id > ? AND m.sender = 'agent' AND m.user_id <> ?", [$cid, $lastSeen, $u['id']])
                            ->fetchAll(PDO::FETCH_COLUMN);
                        if ($others) {
                            return ['conflict' => $others];
                        }
                    }
                }
                // Only the agent the chat is assigned to may reply (admins take it over first).
                if ($c['assigned_user_id'] !== null && (int)$c['assigned_user_id'] !== (int)$u['id']) {
                    return ['locked' => user_name((int)$c['assigned_user_id'])];
                }
                $firstReply = !q("SELECT 1 FROM messages WHERE conversation_id = ? AND sender = 'agent' AND user_id = ? LIMIT 1", [$cid, $u['id']])->fetchColumn();
                q("INSERT INTO messages (conversation_id, sender, user_id, body, client_id, created_at) VALUES (?, 'agent', ?, ?, ?, UTC_TIMESTAMP())",
                    [$cid, $u['id'], $body, $clientId !== '' ? $clientId : null]);
                $mid = (int)db()->lastInsertId();
                q("UPDATE conversations SET unread_for_visitor = LEAST(unread_for_visitor + 1, 65000), last_message_at = UTC_TIMESTAMP(),
                        updated_at = UTC_TIMESTAMP(), status = 'open', assigned_user_id = COALESCE(assigned_user_id, ?),
                        agent_read_id = GREATEST(agent_read_id, ?), unread_for_agent = 0 WHERE id = ?", [$u['id'], $mid, $cid]);
                if ($c['status'] === 'closed') {
                    log_event($cid, $u, 'reopened');
                }
                if ($c['assigned_user_id'] === null) {
                    log_event($cid, $u, 'assigned', $u['name']);
                    transfer_expire_all($cid);
                }
                if ($firstReply) {
                    log_event($cid, $u, 'replied');
                }
                q('UPDATE conversation_viewers SET typing_at = NULL WHERE conversation_id = ? AND user_id = ?', [$cid, $u['id']]);
                $m = q('SELECT m.*, ? AS agent_name FROM messages m WHERE m.id = ?', [$u['name'], $mid])->fetch();
                return ['message' => agent_message_out($m), 'duplicate' => false];
            });
            q('UPDATE users SET last_seen_at = UTC_TIMESTAMP() WHERE id = ?', [$u['id']]);
            if (isset($result['locked'])) {
                json_out(['ok' => false, 'error' => 'assigned_to_other', 'assigned_to' => $result['locked']], 423);
            }
            if (isset($result['conflict'])) {
                json_out(['ok' => false, 'error' => 'conflict', 'replied_by' => $result['conflict'], 'assigned_to' => $result['assigned_to'] ?? null], 409);
            }
            json_ok($result);

        /* ------------------------------------------------------------------ */
        case 'set_status':
            $status = (string)($in['status'] ?? '');
            if (!in_array($status, ['open', 'closed'], true)) {
                json_err('invalid_status', 422);
            }
            tx(function () use ($u, $in, $status) {
                $c = conversation_for($u, (int)($in['conversation_id'] ?? 0), false, true);
                if ($status !== $c['status']) {
                    q('UPDATE conversations SET status = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [$status, $c['id']]);
                    log_event((int)$c['id'], $u, $status === 'closed' ? 'closed' : 'reopened');
                }
            });
            json_ok(['status' => $status]);

        /* ------------------------------------------------------------------
         * assign: user_id = 0 unassigns. Agents may only take an unassigned
         * chat or release their own; admins may assign anyone on the project.
         * `expect` = the assignee the client saw, to refuse a stale change.
         * ---------------------------------------------------------------- */
        case 'assign':
            $target = (int)($in['user_id'] ?? 0);
            $expect = isset($in['expect']) && $in['expect'] !== '' ? (int)$in['expect'] : null;
            $res = tx(function () use ($u, $in, $target, $expect) {
                $c = conversation_for($u, (int)($in['conversation_id'] ?? 0), false, true);
                $current = $c['assigned_user_id'] !== null ? (int)$c['assigned_user_id'] : 0;
                if ($expect !== null && $expect !== $current) {
                    return ['error' => 'conflict', 'assigned_to' => user_name($current ?: null)];
                }
                if ($target === $current) {
                    return ['ok' => true];
                }
                // Direct changes: take an unassigned chat yourself, or release one (yours; admins: any).
                // Giving a chat to someone else is a handover (action=transfer) they must accept.
                $me = (int)$u['id'];
                if ($target !== 0 && $target !== $me) {
                    return ['error' => 'use_transfer'];
                }
                $allowed = ($target === $me && ($current === 0 || is_admin($u))) || ($target === 0 && ($current === $me || is_admin($u)));
                if (!$allowed) {
                    return ['error' => 'forbidden'];
                }
                $name = null;
                if ($target) {
                    $team = array_column(project_team((int)$c['project_id']), 'name', 'id');
                    if (!isset($team[$target])) {
                        return ['error' => 'invalid_user'];
                    }
                    $name = $team[$target];
                }
                q('UPDATE conversations SET assigned_user_id = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [$target ?: null, $c['id']]);
                transfer_expire_all((int)$c['id']);
                if ($target && $current) {
                    log_event((int)$c['id'], $u, 'taken_over', user_name($current)); // an admin took it from a colleague
                } else {
                    log_event((int)$c['id'], $u, $target ? 'assigned' : 'unassigned', $target ? $name : user_name($current));
                }
                return ['ok' => true];
            });
            if (isset($res['error'])) {
                $code = ['conflict' => 409, 'forbidden' => 403, 'invalid_user' => 422, 'use_transfer' => 422][$res['error']];
                json_out(['ok' => false] + $res, $code);
            }
            json_ok();

        /* ------------------------------------------------------------------ */
        /* ------------------------------------------------------------------
         * Handovers (see includes/transfer.php)
         *   transfer         conversation_id, user_id, note?   offer the chat to a colleague (owner or admin)
         *   request_chat     conversation_id, note?            ask the owner for it (any team member)
         *   transfer_answer  id, accept (1/0)                  the person asked (admins also for requests)
         *   transfer_cancel  id                                whoever asked, or an admin
         *   take_over        conversation_id                   admins: take a colleague's chat at once
         * ---------------------------------------------------------------- */
        case 'transfer':
        case 'request_chat':
            $note = clean_line($in['note'] ?? '', 255) ?: null;
            $res = tx(function () use ($u, $in, $action, $note) {
                $c = conversation_for($u, (int)($in['conversation_id'] ?? 0), false, true);
                $owner = $c['assigned_user_id'] !== null ? (int)$c['assigned_user_id'] : null;
                $me = (int)$u['id'];
                if ($action === 'transfer') {
                    $to = (int)($in['user_id'] ?? 0);
                    if ($owner !== $me && !is_admin($u)) {
                        return ['error' => 'forbidden', 'code' => 403]; // only the owner (or an admin) hands a chat over
                    }
                    if ($to === 0 || $to === $owner || $to === $me) {
                        return ['error' => 'invalid_user', 'code' => 422];
                    }
                    $kind = 'offer';
                    $decider = $to;
                } else {
                    if ($owner === null) {
                        return ['error' => 'unassigned', 'code' => 409]; // nobody owns it: just reply or take it
                    }
                    if ($owner === $me) {
                        return ['error' => 'already_yours', 'code' => 409];
                    }
                    $to = $me;
                    $kind = 'request';
                    $decider = $owner;
                }
                $team = array_column(project_team((int)$c['project_id']), 'name', 'id');
                if (!isset($team[$to])) {
                    return ['error' => 'invalid_user', 'code' => 422];
                }
                $p = transfer_pending((int)$c['id'], true);
                if ($p) {
                    return ['error' => 'transfer_pending', 'code' => 409, 'transfer' => transfer_out($p, $u)];
                }
                q("INSERT INTO chat_transfers (conversation_id, kind, from_user_id, to_user_id, created_by, decider_id, note, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())", [$c['id'], $kind, $owner, $to, $me, $decider, $note]);
                $id = (int)db()->lastInsertId();
                log_event((int)$c['id'], $u, $kind === 'offer' ? 'transfer_offered' : 'transfer_requested', $kind === 'offer' ? $team[$to] : ($team[$owner] ?? null));
                return ['id' => $id];
            });
            if (isset($res['error'])) {
                json_out(['ok' => false, 'error' => $res['error']] + (isset($res['transfer']) ? ['transfer' => $res['transfer']] : []), $res['code']);
            }
            after_response(fn() => transfer_notify_new($res['id']));
            json_ok(['transfer_id' => $res['id']]);

        case 'transfer_answer':
        case 'transfer_cancel':
            $tid = (int)($in['id'] ?? 0);
            $accept = $action === 'transfer_answer' && ($in['accept'] ?? '') === '1';
            $res = tx(function () use ($u, $tid, $action, $accept) {
                $cid = (int)q('SELECT conversation_id FROM chat_transfers WHERE id = ?', [$tid])->fetchColumn();
                if (!$cid) {
                    return ['error' => 'not_found', 'code' => 404];
                }
                $c = conversation_for($u, $cid, true, true); // locks the conversation, checks access
                $t = q('SELECT * FROM chat_transfers WHERE id = ? FOR UPDATE', [$tid])->fetch();
                $live = transfer_pending($cid);
                if (!$live || (int)$live['id'] !== $tid) {
                    return ['error' => 'not_pending', 'code' => 409, 'status' => $t['status']];
                }
                $me = (int)$u['id'];
                if ($action === 'transfer_cancel') {
                    if ((int)$t['created_by'] !== $me && !is_admin($u)) {
                        return ['error' => 'forbidden', 'code' => 403];
                    }
                    q("UPDATE chat_transfers SET status = 'cancelled', decided_at = UTC_TIMESTAMP(), decided_by = ? WHERE id = ?", [$me, $tid]);
                    log_event($cid, $u, 'transfer_cancelled');
                    return ['status' => 'cancelled'];
                }
                if ((int)$t['decider_id'] !== $me && !($t['kind'] === 'request' && is_admin($u))) {
                    return ['error' => 'forbidden', 'code' => 403];
                }
                $owner = $c['assigned_user_id'] !== null ? (int)$c['assigned_user_id'] : null;
                $from = $t['from_user_id'] !== null ? (int)$t['from_user_id'] : null;
                $to = (int)$t['to_user_id'];
                if ($accept && ($c['deleted_at'] !== null || $owner !== $from || !in_array($to, array_map(fn($r) => (int)$r['id'], project_team((int)$c['project_id'])), true))) {
                    // The chat changed hands (or was deleted) since: this handover no longer applies.
                    q("UPDATE chat_transfers SET status = 'expired', decided_at = UTC_TIMESTAMP() WHERE id = ?", [$tid]);
                    return ['error' => 'stale', 'code' => 409];
                }
                $status = $accept ? 'accepted' : 'declined';
                q('UPDATE chat_transfers SET status = ?, decided_at = UTC_TIMESTAMP(), decided_by = ? WHERE id = ?', [$status, $me, $tid]);
                if ($accept) {
                    q('UPDATE conversations SET assigned_user_id = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [$to, $cid]);
                    $names = transfer_names($t);
                    log_event($cid, $u, 'transferred', ($names['from'] ? $names['from'] . ' → ' : '') . $names['to']);
                } else {
                    log_event($cid, $u, 'transfer_declined');
                }
                return ['status' => $status];
            });
            if (isset($res['error'])) {
                json_out(['ok' => false, 'error' => $res['error']] + (isset($res['status']) ? ['status' => $res['status']] : []), $res['code']);
            }
            if ($action === 'transfer_answer') {
                after_response(fn() => transfer_notify_answer($tid));
            }
            json_ok(['status' => $res['status']]);

        case 'take_over':
            if (!is_admin($u)) {
                json_err('forbidden', 403);
            }
            tx(function () use ($u, $in) {
                $c = conversation_for($u, (int)($in['conversation_id'] ?? 0), false, true);
                $prev = $c['assigned_user_id'] !== null ? (int)$c['assigned_user_id'] : null;
                if ($prev === (int)$u['id']) {
                    return;
                }
                q('UPDATE conversations SET assigned_user_id = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [$u['id'], $c['id']]);
                transfer_expire_all((int)$c['id']);
                log_event((int)$c['id'], $u, $prev ? 'taken_over' : 'assigned', $prev ? user_name($prev) : $u['name']);
            });
            json_ok();

        /* upload_image: a picture for the chat box (avatar / launcher). Admins only. File field `image`. */
        case 'upload_image':
            if (!is_admin($u)) {
                json_err('forbidden', 403);
            }
            $res = image_store((array)($_FILES['image'] ?? []), (int)$u['id']);
            if (isset($res['error'])) {
                json_out(['ok' => false, 'error' => $res['error']], $res['error'] === 'too_large' ? 413 : 422);
            }
            json_out(['ok' => true] + $res);

        case 'set_away':
            $away = (int)(($in['away'] ?? '0') === '1');
            q('UPDATE users SET is_away = ?, last_seen_at = UTC_TIMESTAMP() WHERE id = ?', [$away, $u['id']]);
            json_ok(['is_away' => (bool)$away]);

        case 'set_prefs':
            $prefs = sanitize_prefs($in, user_prefs($u));
            q('UPDATE users SET prefs_json = ? WHERE id = ?', [json_encode($prefs), $u['id']]);
            json_ok(['prefs' => $prefs]);

        /* ------------------------------------------------------------------
         * Push notifications (phone Home Screen app, closed browsers).
         *   push_key          the server's public key browsers subscribe with
         *   push_subscribe    endpoint, p256dh, auth: this device wants notifications
         *   push_unsubscribe  endpoint: this device stops (also sent on log out)
         *   push_test         send a test notification to this device (endpoint) or all of mine
         * ---------------------------------------------------------------- */
        case 'push_key':
            if (!push_supported()) {
                json_err('push_unavailable', 501);
            }
            $n = (int)q('SELECT COUNT(*) FROM push_subscriptions WHERE user_id = ?', [$u['id']])->fetchColumn();
            json_ok(['key' => vapid_keys()['public'], 'devices' => $n]);

        case 'push_subscribe':
            if (!push_supported()) {
                json_err('push_unavailable', 501);
            }
            $sub = push_clean_subscription($in);
            if (is_string($sub)) {
                json_err($sub, 422);
            }
            push_save_subscription((int)$u['id'], $sub[0], $sub[1], $sub[2], (string)($_SERVER['HTTP_USER_AGENT'] ?? ''));
            json_ok(['badge' => push_badge_count($u)]);

        case 'push_unsubscribe':
            push_delete_subscription(trim((string)($in['endpoint'] ?? '')), (int)$u['id']);
            json_ok();

        case 'push_test':
            if (!push_supported()) {
                json_err('push_unavailable', 501);
            }
            $endpoint = trim((string)($in['endpoint'] ?? ''));
            $subs = $endpoint !== ''
                ? q('SELECT * FROM push_subscriptions WHERE user_id = ? AND endpoint_hash = ?', [$u['id'], hash('sha256', $endpoint)])->fetchAll()
                : q('SELECT * FROM push_subscriptions WHERE user_id = ?', [$u['id']])->fetchAll();
            if (!$subs) {
                json_err('no_devices', 404);
            }
            $r = push_send($subs, [
                'title' => 'Notifications are on ✅',
                'body'  => 'New visitor messages will appear like this, even when the screen is locked.',
                'url'   => 'index.php',
                'badge' => push_badge_count($u),
            ]);
            json_ok($r);

        /* ------------------------------------------------------------------
         * Block list.
         *   block    conversation_id, ip=1 and/or email=1, reason: stop this visitor (any agent
         *            on the conversation); the widget disappears for that IP, the email can't chat
         *   unblock  kind (ip|email), value (admins; also in Settings)
         * ---------------------------------------------------------------- */
        case 'block':
            $c = conversation_for($u, (int)($in['conversation_id'] ?? 0), true);
            $reason = clean_line($in['reason'] ?? '', 255);
            $did = [];
            if (($in['ip'] ?? '') === '1' && $c['ip_address'] && block_add('ip', (string)$c['ip_address'], $u, $reason)) {
                $did[] = 'IP ' . $c['ip_address'];
            }
            if (($in['email'] ?? '') === '1' && $c['visitor_email'] && block_add('email', (string)$c['visitor_email'], $u, $reason)) {
                $did[] = $c['visitor_email'];
            }
            if ($did) {
                log_event((int)$c['id'], $u, 'blocked', implode(' and ', $did));
            }
            json_ok(['blocked' => $did]);

        case 'unblock':
            if (!is_admin($u)) {
                json_err('forbidden', 403);
            }
            $kind = (string)($in['kind'] ?? '');
            $value = strtolower(trim((string)($in['value'] ?? '')));
            if (q('DELETE FROM blocklist WHERE kind = ? AND value = ?', [$kind, $value])->rowCount()) {
                audit($u, 'unblock', $kind . ':' . $value);
                $cid = (int)($in['conversation_id'] ?? 0);
                if ($cid > 0) {
                    $c = conversation_for($u, $cid, true);
                    log_event((int)$c['id'], $u, 'unblocked', ($kind === 'ip' ? 'IP ' : '') . $value);
                }
            }
            json_ok();

        case 'leave':
            $cid = (int)($in['conversation_id'] ?? 0);
            if ($cid > 0) {
                leave_conversation($cid, $u);
            }
            json_ok();

        /* ------------------------------------------------------------------
         * Soft delete / restore / permanent purge (admins only).
         * ---------------------------------------------------------------- */
        case 'delete_conversation':
            if (!is_admin($u)) {
                json_err('forbidden', 403);
            }
            tx(function () use ($u, $in) {
                $c = conversation_for($u, (int)($in['conversation_id'] ?? 0), true, true);
                if ($c['deleted_at'] === null) {
                    q('UPDATE conversations SET deleted_at = UTC_TIMESTAMP(), deleted_by = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [$u['id'], $c['id']]);
                    log_event((int)$c['id'], $u, 'deleted');
                    audit($u, 'delete', 'conversation:' . $c['id'], $c['visitor_name'] ?? $c['visitor_email'] ?? null);
                }
            });
            json_ok(['retention_days' => trash_retention_days()]);

        /* ------------------------------------------------------------------
         * bulk: op = trash | restore | purge, ids = comma-separated conversation ids (max 500).
         *   purge also needs confirm=DELETE and only removes chats already in the Trash.
         * empty_trash: confirm=DELETE; permanently removes every chat in the Trash.
         * Admins only. Returns {done, skipped}.
         * ---------------------------------------------------------------- */
        case 'bulk':
            if (!is_admin($u)) {
                json_err('forbidden', 403);
            }
            $op = (string)($in['op'] ?? '');
            if (!in_array($op, ['trash', 'restore', 'purge'], true)) {
                json_err('bad_op', 422);
            }
            if ($op === 'purge' && (string)($in['confirm'] ?? '') !== 'DELETE') {
                json_err('confirmation_required', 422);
            }
            $ids = array_slice(array_values(array_unique(array_filter(array_map('intval', explode(',', (string)($in['ids'] ?? '')))))), 0, 500);
            if (!$ids) {
                json_err('no_selection', 422);
            }
            $res = tx(function () use ($u, $ids, $op) {
                $rows = q('SELECT id, project_id, deleted_at, visitor_name FROM conversations WHERE id IN (' . in_placeholders($ids) . ') FOR UPDATE', $ids)->fetchAll();
                $want = array_values(array_filter($rows, fn($r) => can_access_project($u, (int)$r['project_id'])
                    && ($op === 'trash' ? $r['deleted_at'] === null : $r['deleted_at'] !== null)));
                $done = array_map(fn($r) => (int)$r['id'], $want);
                if ($done) {
                    $in = in_placeholders($done);
                    if ($op === 'trash') {
                        q("UPDATE conversations SET deleted_at = UTC_TIMESTAMP(), deleted_by = ?, updated_at = UTC_TIMESTAMP() WHERE id IN ($in)", [$u['id'], ...$done]);
                        foreach ($done as $id) {
                            log_event($id, $u, 'deleted');
                        }
                    } elseif ($op === 'restore') {
                        q("UPDATE conversations SET deleted_at = NULL, deleted_by = NULL, updated_at = UTC_TIMESTAMP() WHERE id IN ($in)", $done);
                        foreach ($done as $id) {
                            log_event($id, $u, 'restored');
                        }
                    } else {
                        q("DELETE FROM conversations WHERE id IN ($in)", $done);
                    }
                    audit($u, ['trash' => 'delete', 'restore' => 'restore', 'purge' => 'purge'][$op], 'conversations:' . count($done),
                        'ids ' . implode(',', $done));
                }
                return ['done' => count($done), 'skipped' => count($ids) - count($done)];
            });
            json_ok($res + ['retention_days' => trash_retention_days()]);

        /* ------------------------------------------------------------------
         * Live visitors: everyone on the websites now; invite one to chat.
         * ---------------------------------------------------------------- */
        case 'live_visitors':
            $pid = (int)($in['project_id'] ?? 0); // one project at a time
            live_purge(); // people who left are deleted, not kept
            $list = live_list(in_array($pid, $pids, true) ? [$pid] : []);
            json_ok(['visitors' => $list, 'now' => iso(gmdate('Y-m-d H:i:s'))]);

        case 'invite_visitor':
            $body = clean_text($in['body'] ?? '');
            if ($body === '' || mb_strlen($body) > 500) {
                json_err('invalid_message', 422);
            }
            $err = live_invite($u, (int)($in['visitor_id'] ?? 0), $body);
            if ($err) {
                json_err($err, $err === 'not_found' ? 404 : 409);
            }
            json_ok();

        case 'empty_trash':
            if (!is_admin($u)) {
                json_err('forbidden', 403);
            }
            if ((string)($in['confirm'] ?? '') !== 'DELETE') {
                json_err('confirmation_required', 422);
            }
            $total = 0;
            do { // in batches, so a huge Trash never holds long locks
                $batch = q('SELECT id FROM conversations WHERE deleted_at IS NOT NULL ORDER BY id LIMIT 500')->fetchAll(PDO::FETCH_COLUMN);
                if ($batch) {
                    q('DELETE FROM conversations WHERE id IN (' . in_placeholders($batch) . ') AND deleted_at IS NOT NULL', $batch);
                    $total += count($batch);
                }
            } while (count($batch) === 500);
            if ($total) {
                audit($u, 'purge', 'trash', "Emptied the Trash: $total conversations");
            }
            json_ok(['done' => $total]);

        case 'restore_conversation':
            if (!is_admin($u)) {
                json_err('forbidden', 403);
            }
            tx(function () use ($u, $in) {
                $c = conversation_for($u, (int)($in['conversation_id'] ?? 0), true, true);
                if ($c['deleted_at'] !== null) {
                    q('UPDATE conversations SET deleted_at = NULL, deleted_by = NULL, updated_at = UTC_TIMESTAMP() WHERE id = ?', [$c['id']]);
                    log_event((int)$c['id'], $u, 'restored');
                    audit($u, 'restore', 'conversation:' . $c['id']);
                }
            });
            json_ok();

        case 'purge_conversation':
            if (!is_admin($u)) {
                json_err('forbidden', 403);
            }
            if ((string)($in['confirm'] ?? '') !== 'DELETE') {
                json_err('confirmation_required', 422);
            }
            tx(function () use ($u, $in) {
                $c = conversation_for($u, (int)($in['conversation_id'] ?? 0), true, true);
                if ($c['deleted_at'] === null) {
                    json_err('not_in_trash', 409); // must be soft-deleted first
                }
                $n = (int)q('SELECT COUNT(*) FROM messages WHERE conversation_id = ?', [$c['id']])->fetchColumn();
                audit($u, 'purge', 'conversation:' . $c['id'], ($c['visitor_name'] ?? 'Visitor') . ", $n messages, project " . $c['project_name']);
                q('DELETE FROM conversations WHERE id = ?', [$c['id']]);
            });
            json_ok();
    }
} catch (Throwable $ex) {
    error_log('dashboard api: ' . $ex->getMessage() . ' @' . $ex->getFile() . ':' . $ex->getLine());
    json_err('server_error', 500);
}

/** The project's name for the practice question ("Practice name", "Clinic"...). */
function practice_label(?string $themeJson): string
{
    $t = json_decode((string)$themeJson, true);
    $l = is_array($t) ? trim((string)($t['prechat_practice_label'] ?? '')) : '';
    return $l !== '' ? $l : 'Practice name';
}

/** The name of the old speciality question, for chats from before the practice name field. */
function topic_label(?string $themeJson): string
{
    $t = json_decode((string)$themeJson, true);
    $l = is_array($t) ? trim((string)($t['prechat_topic_label'] ?? '')) : '';
    return $l !== '' ? $l : 'Speciality';
}
