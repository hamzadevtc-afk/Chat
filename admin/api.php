<?php
/**
 * Dashboard API (spec section 9). JSON only, logged-in session required,
 * X-CSRF-Token header on every POST, project access checked on every call.
 */
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';
require __DIR__ . '/../includes/auth.php';

$u = require_login_api();
$action = (string)($_GET['action'] ?? '');
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

$routes = [
    'heartbeat'           => 'POST',
    'conversations'       => 'GET',
    'messages'            => 'GET',
    'reply'               => 'POST',
    'set_status'          => 'POST',
    'set_away'            => 'POST',
    'delete_conversation' => 'POST',
];
if (!isset($routes[$action])) {
    json_err('unknown_action', 400);
}
if ($routes[$action] !== $method) {
    json_err('method_not_allowed', 405);
}
if ($method === 'POST' && !csrf_valid($_SERVER['HTTP_X_CSRF_TOKEN'] ?? null)) {
    json_err('bad_csrf', 403);
}
session_write_close(); // don't block parallel requests

/** Load a conversation the user may access, or stop with 404. */
function conversation_for(array $u, int $cid): array
{
    $c = q('SELECT c.*, p.name AS project_name, p.brand_color, p.theme_json, p.header_title, p.welcome_message, p.away_message, p.ask_details, p.position
            FROM conversations c JOIN projects p ON p.id = c.project_id WHERE c.id = ?', [$cid])->fetch();
    if (!$c || !can_access_project($u, (int)$c['project_id'])) {
        json_err('not_found', 404); // same answer for "missing" and "forbidden"
    }
    return $c;
}

function agent_message_out(array $m): array
{
    return [
        'id'         => (int)$m['id'],
        'sender'     => $m['sender'],
        'name'       => $m['agent_name'] ?? null,
        'body'       => $m['body'],
        'created_at' => iso($m['created_at']),
    ];
}

try {
    $pids = user_project_ids($u);
    $in = $method === 'POST' ? $_POST : $_GET;

    switch ($action) {
        case 'heartbeat':
            q('UPDATE users SET last_seen_at = UTC_TIMESTAMP() WHERE id = ?', [$u['id']]);
            $per = [];
            $totalMsgs = 0;
            if ($pids) {
                $rows = q('SELECT project_id, SUM(unread_for_agent > 0) AS convs, SUM(unread_for_agent) AS msgs
                           FROM conversations WHERE project_id IN (' . in_placeholders($pids) . ') AND unread_for_agent > 0
                           GROUP BY project_id', $pids)->fetchAll();
                foreach ($rows as $r) {
                    $per[(int)$r['project_id']] = (int)$r['convs'];
                    $totalMsgs += (int)$r['msgs'];
                }
            }
            json_ok([
                'projects'     => (object)$per,
                'unread_chats' => array_sum($per),
                'unread_msgs'  => $totalMsgs,
                'is_away'      => (bool)$u['is_away'],
            ]);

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
            $status = (string)($in['status'] ?? 'open');
            if (in_array($status, ['open', 'closed'], true)) {
                $where[] = 'c.status = ?';
                $params[] = $status;
            }
            $search = trim((string)($in['q'] ?? ''));
            if ($search !== '') {
                $like = '%' . addcslashes(mb_substr($search, 0, 100), '%_\\') . '%';
                $where[] = '(c.visitor_name LIKE ? OR c.visitor_email LIKE ? OR c.id = ?)';
                array_push($params, $like, $like, ctype_digit(ltrim($search, '#')) ? (int)ltrim($search, '#') : 0);
            }
            $page = max(1, (int)($in['page'] ?? 1));
            $per = 30;
            $offset = ($page - 1) * $per;
            $rows = q('SELECT c.id, c.project_id, c.visitor_name, c.visitor_email, c.status, c.unread_for_agent, c.last_message_at,
                              p.name AS project_name, p.brand_color,
                              (SELECT m.body FROM messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS preview,
                              (SELECT m.sender FROM messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS preview_sender
                       FROM conversations c JOIN projects p ON p.id = c.project_id
                       WHERE ' . implode(' AND ', $where) . '
                       ORDER BY c.last_message_at DESC, c.id DESC
                       LIMIT ' . ($per + 1) . ' OFFSET ' . $offset, $params)->fetchAll();
            $more = count($rows) > $per;
            $rows = array_slice($rows, 0, $per);
            json_ok([
                'has_more' => $more,
                'conversations' => array_map(fn($r) => [
                    'id'             => (int)$r['id'],
                    'project_id'     => (int)$r['project_id'],
                    'project_name'   => $r['project_name'],
                    'brand_color'    => $r['brand_color'],
                    'visitor_name'   => $r['visitor_name'],
                    'visitor_email'  => $r['visitor_email'],
                    'status'         => $r['status'],
                    'unread'         => (int)$r['unread_for_agent'],
                    'preview'        => mb_substr((string)$r['preview'], 0, 140),
                    'preview_sender' => $r['preview_sender'],
                    'last_message_at'=> iso($r['last_message_at']),
                ], $rows),
            ]);

        case 'messages':
            $c = conversation_for($u, (int)($in['conversation_id'] ?? 0));
            $after = max(0, (int)($in['after_id'] ?? 0));
            $sql = 'SELECT m.id, m.sender, m.body, m.created_at, us.name AS agent_name
                    FROM messages m LEFT JOIN users us ON us.id = m.user_id
                    WHERE m.conversation_id = ? AND m.id > ?';
            $msgs = $after === 0
                ? array_reverse(q($sql . ' ORDER BY m.id DESC LIMIT 500', [$c['id'], 0])->fetchAll())
                : q($sql . ' ORDER BY m.id ASC LIMIT 500', [$c['id'], $after])->fetchAll();
            if ((int)$c['unread_for_agent'] > 0) {
                q('UPDATE conversations SET unread_for_agent = 0 WHERE id = ?', [$c['id']]);
            }
            $assigned = $c['assigned_user_id'] ? q('SELECT name FROM users WHERE id = ?', [$c['assigned_user_id']])->fetchColumn() : null;
            json_ok([
                'conversation' => [
                    'id'            => (int)$c['id'],
                    'project_id'    => (int)$c['project_id'],
                    'project_name'  => $c['project_name'],
                    'brand_color'   => $c['brand_color'],
                    'visitor_name'  => $c['visitor_name'],
                    'visitor_email' => $c['visitor_email'],
                    'page_url'      => $c['page_url'],
                    'referrer'      => $c['referrer'],
                    'ip_address'    => $c['ip_address'],
                    'user_agent'    => $c['user_agent'],
                    'status'        => $c['status'],
                    'assigned_to'   => $assigned ?: null,
                    'created_at'    => iso($c['created_at']),
                ],
                'messages' => array_map('agent_message_out', $msgs),
            ]);

        case 'reply':
            $c = conversation_for($u, (int)($in['conversation_id'] ?? 0));
            $body = clean_text($in['body'] ?? '');
            if ($body === '') {
                json_err('empty_message', 422);
            }
            if (mb_strlen($body) > 2000) {
                json_err('too_long', 422);
            }
            q("INSERT INTO messages (conversation_id, sender, user_id, body, created_at) VALUES (?, 'agent', ?, ?, UTC_TIMESTAMP())",
                [$c['id'], $u['id'], $body]);
            $mid = (int)db()->lastInsertId();
            q("UPDATE conversations SET unread_for_visitor = LEAST(unread_for_visitor + 1, 65000), last_message_at = UTC_TIMESTAMP(),
                    status = 'open', assigned_user_id = COALESCE(assigned_user_id, ?) WHERE id = ?", [$u['id'], $c['id']]);
            q('UPDATE users SET last_seen_at = UTC_TIMESTAMP() WHERE id = ?', [$u['id']]);
            $m = q('SELECT m.*, ? AS agent_name FROM messages m WHERE m.id = ?', [$u['name'], $mid])->fetch();
            json_ok(['message' => agent_message_out($m)]);

        case 'set_status':
            $c = conversation_for($u, (int)($in['conversation_id'] ?? 0));
            $status = (string)($in['status'] ?? '');
            if (!in_array($status, ['open', 'closed'], true)) {
                json_err('invalid_status', 422);
            }
            if ($status !== $c['status']) {
                q('UPDATE conversations SET status = ? WHERE id = ?', [$status, $c['id']]);
                $text = ($status === 'closed' ? 'Chat closed by ' : 'Chat reopened by ') . $u['name'];
                q("INSERT INTO messages (conversation_id, sender, user_id, body, created_at) VALUES (?, 'system', ?, ?, UTC_TIMESTAMP())",
                    [$c['id'], $u['id'], $text]);
            }
            json_ok(['status' => $status]);

        case 'set_away':
            $away = (int)(($in['away'] ?? '0') === '1');
            q('UPDATE users SET is_away = ?, last_seen_at = UTC_TIMESTAMP() WHERE id = ?', [$away, $u['id']]);
            json_ok(['is_away' => (bool)$away]);

        case 'delete_conversation':
            if (!is_admin($u)) {
                json_err('forbidden', 403);
            }
            $c = conversation_for($u, (int)($in['conversation_id'] ?? 0));
            q('DELETE FROM conversations WHERE id = ?', [$c['id']]);
            json_ok();
    }
} catch (Throwable $ex) {
    error_log('dashboard api: ' . $ex->getMessage() . ' @' . $ex->getFile() . ':' . $ex->getLine());
    json_err('server_error', 500);
}
