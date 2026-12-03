<?php
/**
 * Public Widget API (spec section 7).
 *   GET  ?action=config    key
 *   POST ?action=send      key, token, body, name, email, page_url, referrer
 *   POST ?action=poll      key, token, after_id, seen
 *   POST ?action=identify  key, token, name, email
 * GET / form-encoded POST only, so browsers never send a CORS pre-flight.
 */
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';

const MSG_MAX = 2000;
const MSG_PER_MIN = 20;
const NEW_CONV_PER_HOUR = 5;

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

$origin = (string)($_SERVER['HTTP_ORIGIN'] ?? '');
if ($origin !== '' && $origin !== 'null') {
    header('Access-Control-Allow-Origin: ' . $origin);
    header('Vary: Origin');
}

$action = (string)($_GET['action'] ?? '');
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$in = $method === 'POST' ? $_POST : $_GET;

if (!in_array($action, ['config', 'send', 'poll', 'identify'], true)) {
    json_err('unknown_action', 400);
}
if ($action === 'config' ? $method !== 'GET' : $method !== 'POST') {
    json_err('method_not_allowed', 405);
}

try {
    /* ---------- Project check ---------- */
    $key = (string)($in['key'] ?? '');
    if (!preg_match('/^pk_[a-f0-9]{24}$/', $key)) {
        json_err('invalid_key', 404);
    }
    $project = q('SELECT * FROM projects WHERE public_key = ?', [$key])->fetch();
    if (!$project) {
        json_err('invalid_key', 404);
    }
    if (!(int)$project['is_active']) {
        json_err('project_disabled', 403);
    }

    /* ---------- Domain check ---------- */
    if (trim($project['allowed_domains']) !== '') {
        $host = $origin !== '' && $origin !== 'null'
            ? (string)parse_url($origin, PHP_URL_HOST)
            : (string)parse_url((string)($_SERVER['HTTP_REFERER'] ?? ''), PHP_URL_HOST);
        if (!domain_allowed($project['allowed_domains'], $host)) {
            json_err('domain_not_allowed', 403);
        }
    }

    $pid = (int)$project['id'];
    $settings = project_widget_settings($project);

    switch ($action) {
        case 'config':
            json_ok(['config' => public_widget_config($project, project_online($pid))]);

        case 'send':
            action_send($project, $settings);

        case 'poll':
            $conv = find_conversation($pid, (string)($in['token'] ?? ''));
            if (!$conv) {
                json_err('not_found', 404);
            }
            $after = max(0, (int)($in['after_id'] ?? 0));
            if (!empty($in['seen']) && (int)$conv['unread_for_visitor'] > 0) {
                q('UPDATE conversations SET unread_for_visitor = 0 WHERE id = ?', [$conv['id']]);
            }
            json_ok([
                'online'   => project_online($pid),
                'status'   => $conv['status'],
                'visitor'  => ['name' => $conv['visitor_name'], 'email' => $conv['visitor_email']],
                'messages' => load_messages((int)$conv['id'], $after, $settings),
            ]);

        case 'identify':
            $conv = find_conversation($pid, (string)($in['token'] ?? ''));
            if (!$conv) {
                json_err('not_found', 404);
            }
            [$name, $email] = visitor_details($in);
            q('UPDATE conversations SET visitor_name = COALESCE(?, visitor_name), visitor_email = COALESCE(?, visitor_email) WHERE id = ?',
                [$name, $email, $conv['id']]);
            json_ok();
    }
} catch (Throwable $ex) {
    error_log('widget api: ' . $ex->getMessage() . ' @' . $ex->getFile() . ':' . $ex->getLine());
    json_err('server_error', 500);
}

/* ================================================================== */

function find_conversation(int $projectId, string $token): ?array
{
    if (!preg_match('/^[a-f0-9]{64}$/', $token)) {
        return null;
    }
    return q('SELECT * FROM conversations WHERE project_id = ? AND visitor_token = ?', [$projectId, $token])->fetch() ?: null;
}

/** Returns [name|null, email|null]; rejects a malformed email. */
function visitor_details(array $in): array
{
    $name = clean_line($in['name'] ?? '', 100);
    $email = strtolower(trim((string)($in['email'] ?? '')));
    if ($email !== '' && !valid_email($email)) {
        json_err('invalid_email', 422);
    }
    return [$name !== '' ? $name : null, $email !== '' ? $email : null];
}

function load_messages(int $convId, int $afterId, array $settings): array
{
    $sql = 'SELECT m.id, m.sender, m.body, m.created_at, u.name AS agent_name
            FROM messages m LEFT JOIN users u ON u.id = m.user_id
            WHERE m.conversation_id = ? AND m.id > ?';
    if ($afterId === 0) {
        $rows = array_reverse(q($sql . ' ORDER BY m.id DESC LIMIT 200', [$convId, 0])->fetchAll());
    } else {
        $rows = q($sql . ' ORDER BY m.id ASC LIMIT 200', [$convId, $afterId])->fetchAll();
    }
    return array_map(fn($r) => [
        'id'         => (int)$r['id'],
        'sender'     => $r['sender'],
        'name'       => $r['sender'] === 'agent' ? visible_agent_name($settings, $r['agent_name']) : null,
        'body'       => $r['body'],
        'created_at' => iso($r['created_at']),
    ], $rows);
}

function action_send(array $project, array $settings): never
{
    $pid = (int)$project['id'];
    $in = $_POST;

    $body = clean_text($in['body'] ?? '');
    if ($body === '') {
        json_err('empty_message', 422);
    }
    if (mb_strlen($body) > MSG_MAX) {
        json_err('too_long', 422);
    }
    [$name, $email] = visitor_details($in);
    $pageUrl = mb_substr(trim((string)($in['page_url'] ?? '')), 0, 1000) ?: null;
    $referrer = mb_substr(trim((string)($in['referrer'] ?? '')), 0, 1000) ?: null;
    $ip = client_ip();
    $ua = mb_substr((string)($_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 255) ?: null;
    $online = project_online($pid);

    $conv = find_conversation($pid, (string)($in['token'] ?? ''));
    $pdo = db();
    $pdo->beginTransaction();
    try {
        if (!$conv) {
            $recent = (int)q('SELECT COUNT(*) FROM conversations WHERE project_id = ? AND ip_address = ? AND created_at >= (UTC_TIMESTAMP() - INTERVAL 1 HOUR)',
                [$pid, $ip])->fetchColumn();
            if ($recent >= NEW_CONV_PER_HOUR) {
                $pdo->rollBack();
                json_err('rate_limited', 429);
            }
            if ($settings['ask_details'] === 'required' && (!$name || !$email)) {
                $pdo->rollBack();
                json_err('details_required', 422);
            }
            if (!$online && !$email) {
                $pdo->rollBack();
                json_err('email_required', 422);
            }
            $token = random_hex(32);
            q('INSERT INTO conversations (project_id, visitor_token, visitor_name, visitor_email, page_url, referrer, ip_address, user_agent, status, last_message_at, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, \'open\', UTC_TIMESTAMP(), UTC_TIMESTAMP())',
                [$pid, $token, $name, $email, $pageUrl, $referrer, $ip, $ua]);
            $convId = (int)$pdo->lastInsertId();
        } else {
            $convId = (int)$conv['id'];
            $token = $conv['visitor_token'];
            if (!$online && !$email && !$conv['visitor_email']) {
                $pdo->rollBack();
                json_err('email_required', 422);
            }
            $n = (int)q("SELECT COUNT(*) FROM messages WHERE conversation_id = ? AND sender = 'visitor' AND created_at >= (UTC_TIMESTAMP() - INTERVAL 60 SECOND)",
                [$convId])->fetchColumn();
            if ($n >= MSG_PER_MIN) {
                $pdo->rollBack();
                json_err('rate_limited', 429);
            }
            // One conversation per visitor per project: a closed chat is reopened.
            q("UPDATE conversations SET status = 'open',
                    visitor_name = COALESCE(?, visitor_name), visitor_email = COALESCE(?, visitor_email),
                    page_url = COALESCE(?, page_url), ip_address = ?, user_agent = COALESCE(?, user_agent)
               WHERE id = ?",
                [$name, $email, $pageUrl, $ip, $ua, $convId]);
        }

        q("INSERT INTO messages (conversation_id, sender, body, created_at) VALUES (?, 'visitor', ?, UTC_TIMESTAMP())", [$convId, $body]);
        $msgId = (int)$pdo->lastInsertId();
        q('UPDATE conversations SET unread_for_agent = LEAST(unread_for_agent + 1, 65000), last_message_at = UTC_TIMESTAMP() WHERE id = ?', [$convId]);
        $pdo->commit();
    } catch (Throwable $ex) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $ex;
    }

    $created = q('SELECT created_at FROM messages WHERE id = ?', [$msgId])->fetchColumn();
    json_ok([
        'token'   => $token,
        'online'  => $online,
        'message' => ['id' => $msgId, 'sender' => 'visitor', 'name' => null, 'body' => $body, 'created_at' => iso($created)],
    ]);
}
