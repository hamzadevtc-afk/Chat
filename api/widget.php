<?php
/**
 * Public Widget API (spec section 7).
 *   GET  ?action=config    key
 *   POST ?action=send      key, token, body, name, email, page_url, referrer
 *   POST ?action=send      … client_id (retry-safe idempotency key)
 *   POST ?action=poll      key, token, after_id, seen
 *   POST ?action=history   key, token, before_id   (older messages, lazy loading)
 *   POST ?action=identify  key, token, name, email
 *   POST ?action=track     key, token, info   (journey update, sent with navigator.sendBeacon when a page closes)
 * send / poll also take `info` (the visitor's journey, see clean_visitor_info()). A new chat
 * also needs `pass` (from config, at least min_chat_seconds() old), an empty `hp` (trap field)
 * and, when Cloudflare Turnstile is set up in Settings, `cf` (its token).
 * GET / form-encoded POST only, so browsers never send a CORS pre-flight.
 */
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';

const MSG_MAX = 2000;
const MSG_PER_MIN = 20;
const NEW_CONV_PER_HOUR = 5;          // per visitor network (IPv6: per /64) per website
const NEW_CONV_PER_PROJECT_HOUR = 300; // per website, all visitors together (config: new_chats_per_hour)
const PAGE = 50;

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

if (!in_array($action, ['config', 'send', 'poll', 'history', 'identify', 'track', 'ping'], true)) {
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

    /* ---------- Blocked visitors (Settings → Visitor security) ---------- */
    if (blocked_reason(client_ip(), null) !== null) {
        json_err('blocked', 403); // the widget removes itself
    }

    switch ($action) {
        case 'config':
            json_ok([
                'config'    => public_widget_config($project, project_online($pid, $settings)),
                'pass'      => make_pass($pid),     // proves this chat box was loaded, and when
                'turnstile' => turnstile_site_key(), // '' = Cloudflare check not set up
            ]);

        case 'send':
            action_send($project, $settings);

        case 'poll':
            $conv = find_conversation($pid, (string)($in['token'] ?? ''));
            if (!$conv) {
                json_err('not_found', 404);
            }
            touch_visitor((int)$conv['id'], clean_visitor_info($in['info'] ?? null), isset($in['open']) ? $in['open'] === '1' : null);
            $after = max(0, (int)($in['after_id'] ?? 0));
            [$msgs, $more] = load_messages((int)$conv['id'], $after, 0, $settings);
            if (!empty($in['seen'])) {
                $maxId = $msgs ? max(array_column($msgs, 'id')) : 0;
                if ((int)$conv['unread_for_visitor'] > 0 || $maxId > (int)$conv['visitor_read_id']) {
                    q('UPDATE conversations SET unread_for_visitor = 0, visitor_read_id = GREATEST(visitor_read_id, ?) WHERE id = ?', [$maxId, $conv['id']]);
                }
            }
            json_ok([
                'online'        => project_online($pid, $settings),
                'status'        => $conv['status'],
                'visitor'       => ['name' => $conv['visitor_name'], 'email' => $conv['visitor_email']],
                'messages'      => $msgs,
                'has_more'      => $more,
                'agent_read_id' => (int)$conv['agent_read_id'], // "Seen" ticks on the visitor's messages
                'typing'        => agent_typing((int)$conv['id']),
            ]);

        case 'history':
            $conv = find_conversation($pid, (string)($in['token'] ?? ''));
            if (!$conv) {
                json_err('not_found', 404);
            }
            [$msgs, $more] = load_messages((int)$conv['id'], 0, max(1, (int)($in['before_id'] ?? 0)), $settings);
            json_ok(['messages' => $msgs, 'has_more' => $more]);

        case 'identify':
            $conv = find_conversation($pid, (string)($in['token'] ?? ''));
            if (!$conv) {
                json_err('not_found', 404);
            }
            [$name, $email] = visitor_details($in);
            if ($email && blocked_reason('', $email) !== null) {
                json_err('blocked', 403);
            }
            q('UPDATE conversations SET visitor_name = COALESCE(?, visitor_name), visitor_email = COALESCE(?, visitor_email) WHERE id = ?',
                [$name, $email, $conv['id']]);
            lead_sync((int)$conv['id']); // kept in Leads even if the chat is deleted later
            json_ok();

        case 'ping': // the light check-in behind the Live visitors page (every visitor, chat or not)
            $inv = live_ping($pid, $in, $settings);
            json_ok($inv ? ['invite' => $inv] : []);

        case 'track':
            $conv = find_conversation($pid, (string)($in['token'] ?? ''));
            if (!$conv) {
                json_err('not_found', 404);
            }
            if (($in['left'] ?? '') === '1') {
                if ($info = clean_visitor_info($in['info'] ?? null)) {
                    touch_visitor((int)$conv['id'], $info);
                }
                visitor_left((int)$conv['id']);
            } else {
                touch_visitor((int)$conv['id'], clean_visitor_info($in['info'] ?? null), isset($in['open']) ? $in['open'] === '1' : null);
            }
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
    // A deleted (trashed) conversation is invisible to the visitor; their next message starts a new one.
    return q('SELECT * FROM conversations WHERE project_id = ? AND visitor_token = ? AND deleted_at IS NULL', [$projectId, $token])->fetch() ?: null;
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

/**
 * Returns [messages, has_more_older].
 *  after_id > 0  → messages newer than it (polling)
 *  before_id > 0 → one older page (history)
 *  neither       → the latest page
 */
function load_messages(int $convId, int $afterId, int $beforeId, array $settings): array
{
    $sql = 'SELECT m.id, m.sender, m.body, m.client_id, m.kind, m.created_at, u.name AS agent_name
            FROM messages m LEFT JOIN users u ON u.id = m.user_id
            WHERE m.conversation_id = ? AND m.sender IN (\'visitor\', \'agent\')'; // never internal/system rows
    $more = false;
    if ($afterId > 0) {
        $rows = q($sql . ' AND m.id > ? ORDER BY m.id ASC LIMIT 200', [$convId, $afterId])->fetchAll();
    } else {
        $rows = $beforeId > 0
            ? q($sql . ' AND m.id < ? ORDER BY m.id DESC LIMIT ' . (PAGE + 1), [$convId, $beforeId])->fetchAll()
            : q($sql . ' ORDER BY m.id DESC LIMIT ' . (PAGE + 1), [$convId])->fetchAll();
        $more = count($rows) > PAGE;
        $rows = array_reverse(array_slice($rows, 0, PAGE));
    }
    return [array_map(fn($r) => [
        'id'         => (int)$r['id'],
        'sender'     => $r['sender'],
        'name'       => $r['sender'] === 'agent' ? visible_agent_name($settings, $r['agent_name']) : null,
        'body'       => $r['body'],
        'client_id'  => $r['sender'] === 'visitor' ? $r['client_id'] : null,
        'kind'       => $r['kind'] ?: null,
        'created_at' => iso($r['created_at']),
    ], $rows), $more];
}

function visitor_message_out(array $m): array
{
    return ['id' => (int)$m['id'], 'sender' => 'visitor', 'name' => null, 'body' => $m['body'], 'client_id' => $m['client_id'], 'kind' => $m['kind'] ?? null, 'created_at' => iso($m['created_at'])];
}

function action_send(array $project, array $settings): never
{
    $pid = (int)$project['id'];
    $in = $_POST;

    // The form before the chat: its answers become the first message (a "form" card).
    $form = ($in['form'] ?? '') === '1' ? prechat_values($in, $settings) : null;
    $body = $form ? prechat_body($form, $settings) : clean_text($in['body'] ?? '');
    if ($body === '') {
        json_err('empty_message', 422);
    }
    if (mb_strlen($body) > MSG_MAX) {
        json_err('too_long', 422);
    }
    // Trap field: hidden from people, filled in by form-filling bots.
    if (trim((string)($in['hp'] ?? '')) !== '') {
        json_err('rejected', 422);
    }
    [$name, $email] = $form ? [$form['name'], $form['email']] : visitor_details($in);
    if ($email && blocked_reason('', $email) !== null) {
        json_err('blocked', 403);
    }
    // Only http(s) addresses: these become links in the dashboard.
    $pageUrl = clean_url($in['page_url'] ?? '', 1000) ?: null;
    $referrer = clean_url($in['referrer'] ?? '', 1000) ?: null;
    $ip = client_ip();
    $ua = mb_substr((string)($_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 255) ?: null;
    $online = project_online($pid, $settings);
    $clientId = (string)($in['client_id'] ?? '');
    if ($clientId !== '' && !preg_match('/^[A-Za-z0-9_-]{8,40}$/', $clientId)) {
        json_err('invalid_client_id', 422);
    }
    $clientId = $clientId !== '' ? $clientId : null;

    $conv = find_conversation($pid, (string)($in['token'] ?? ''));
    if (!$conv && $clientId !== null) {
        // Serialise retries of the same first message (no token yet) so they can't create two conversations.
        // Released automatically when the request's connection closes.
        if (!(int)q('SELECT GET_LOCK(?, 10)', ['lc_first_' . $pid . '_' . $clientId])->fetchColumn()) {
            json_err('busy', 503); // never continue unserialised; the widget retries with the same client id
        }
    }

    // Idempotency: a retry of a message the server already stored returns the stored copy.
    if ($clientId !== null) {
        $dup = $conv
            ? q("SELECT m.*, ? AS visitor_token FROM messages m WHERE m.conversation_id = ? AND m.client_id = ? AND m.sender = 'visitor'",
                [$conv['visitor_token'], $conv['id'], $clientId])->fetch()
            // First message retried before the visitor received its token: same project, same IP, same random id.
            : q("SELECT m.*, c.visitor_token FROM messages m JOIN conversations c ON c.id = m.conversation_id
                 WHERE m.client_id = ? AND m.sender = 'visitor' AND c.project_id = ? AND c.ip_address <=> ? AND c.deleted_at IS NULL
                   AND c.created_at >= (UTC_TIMESTAMP() - INTERVAL 15 MINUTE)
                   AND NOT EXISTS (SELECT 1 FROM messages m2 WHERE m2.conversation_id = c.id AND m2.sender = 'visitor' AND m2.id <> m.id)
                 ORDER BY m.id DESC LIMIT 1",
                [$clientId, $pid, $ip])->fetch();
        if ($dup) {
            json_ok(['token' => $dup['visitor_token'], 'online' => $online, 'duplicate' => true, 'message' => visitor_message_out($dup)]);
        }
    }
    // A new chat must come from a chat box that was really loaded, a few seconds ago at least,
    // and pass Cloudflare's check when that is set up. (An existing chat already did.)
    $trust = null;
    // A visitor whose earlier chat was moved to the Trash already passed these checks.
    $known = !$conv && preg_match('/^[a-f0-9]{64}$/', (string)($in['token'] ?? ''))
        && q('SELECT 1 FROM conversations WHERE project_id = ? AND visitor_token = ?', [$pid, (string)$in['token']])->fetchColumn();
    if (!$conv && $known) {
        // A visitor whose earlier chat was moved to the Trash: they passed Cloudflare before, but the
        // chat box must still be a real one (a pass), so a deleted spammer's token is no shortcut.
        if (pass_age((string)($in['pass'] ?? ''), $pid) === null && !(!isset($in['pass']) && time() < (int)setting('pass_grace_until', '0'))) {
            json_err('bad_pass', 403);
        }
        $trust = json_encode(['bot' => 'returning']);
    }
    if (!$conv && !$known) {
        if (!isset($in['pass']) && time() < (int)setting('pass_grace_until', '0')) {
            // An older copy of the chat box (from before the pass existed), during the upgrade grace period.
            $trust = json_encode(['bot' => 'legacy']);
        } else {
            $age = pass_age((string)($in['pass'] ?? ''), $pid);
            if ($age === null) {
                json_err('bad_pass', 403); // the widget fetches a fresh pass and retries
            }
            if ($age < min_chat_seconds()) {
                json_out(['ok' => false, 'error' => 'too_fast', 'retry_in' => min_chat_seconds() - $age], 429);
            }
            $bot = turnstile_verify((string)($in['cf'] ?? ''), $ip);
            if ($bot === 'failed') {
                json_err('bot_check_failed', 403);
            }
            $trust = json_encode(['bot' => $bot, 'pass_age' => $age]);
        }
    }
    $pdo = db();
    $pdo->beginTransaction();
    try {
        if ($conv) {
            // Lock the row; if an agent moved it to the Trash a moment ago, start a fresh conversation.
            $live = q('SELECT id FROM conversations WHERE id = ? AND deleted_at IS NULL FOR UPDATE', [$conv['id']])->fetchColumn();
            if (!$live) {
                $conv = null;
            }
        }
        if (!$conv) {
            // Serialise new chats per visitor network so parallel requests can't slip past the count.
            $bucket = ip_bucket($ip);
            q('SELECT GET_LOCK(?, 5)', ['lc_new_' . $pid . '_' . md5($bucket)]);
            $recent = (int)q('SELECT COUNT(*) FROM conversations WHERE project_id = ? AND ip_bucket = ? AND created_at >= (UTC_TIMESTAMP() - INTERVAL 1 HOUR)',
                [$pid, $bucket])->fetchColumn();
            // ...and a ceiling per website, so a botnet can't flood the inbox either.
            $all = (int)q('SELECT COUNT(*) FROM conversations WHERE project_id = ? AND created_at >= (UTC_TIMESTAMP() - INTERVAL 1 HOUR)', [$pid])->fetchColumn();
            if ($recent >= NEW_CONV_PER_HOUR || $all >= (int)cfg('new_chats_per_hour', NEW_CONV_PER_PROJECT_HOUR)) {
                $pdo->rollBack();
                json_err('rate_limited', 429);
            }
            // Answering an agent's invite: the agent reached out, so no form; the chat is theirs.
            $invite = live_invite_for_send($pid, $in);
            if ($settings['prechat'] === 'on' && !$form && !$invite) {
                $pdo->rollBack();
                json_err('form_required', 422); // the chat box shows the form; nothing gets in without it
            }
            if ($settings['prechat'] !== 'on' && !$invite && $settings['ask_details'] === 'required' && (!$name || !$email)) {
                $pdo->rollBack();
                json_err('details_required', 422);
            }
            if (!$online && !$email) {
                $pdo->rollBack();
                json_err('email_required', 422);
            }
            $token = random_hex(32);
            q('INSERT INTO conversations (project_id, visitor_token, visitor_name, visitor_email, visitor_phone, visitor_topic, widget_open, page_url, referrer, ip_address, ip_bucket, user_agent, status, last_message_at, created_at, trust_json)
               VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, \'open\', UTC_TIMESTAMP(), UTC_TIMESTAMP(), ?)',
                [$pid, $token, $name, $email, $form['phone'] ?? null, $form['topic'] ?? null, $pageUrl, $referrer, $ip, $bucket, $ua, $trust]);
            $convId = (int)$pdo->lastInsertId();
            if ($invite) {
                // The inviter, if they are still on this project's team.
                $by = q("SELECT u.id, u.name FROM users u WHERE u.id = ? AND (u.role = 'admin' OR EXISTS (SELECT 1 FROM project_users pu WHERE pu.project_id = ? AND pu.user_id = u.id))",
                    [(int)$invite['invite_by'], $pid])->fetch() ?: null;
                q("INSERT INTO messages (conversation_id, sender, user_id, body, created_at) VALUES (?, 'agent', ?, ?, ?)",
                    [$convId, $by['id'] ?? null, $invite['invite_body'], $invite['invite_at']]);
                $introId = (int)$pdo->lastInsertId();
                if ($by) {
                    q('UPDATE conversations SET assigned_user_id = ? WHERE id = ?', [(int)$by['id'], $convId]);
                }
                q("UPDATE live_visitors SET invite_state = 'accepted', conversation_id = ? WHERE id = ?", [$convId, (int)$invite['id']]);
                log_event($convId, $by, 'invited', null);
            }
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

        if ($form && $conv) {
            q('UPDATE conversations SET visitor_phone = COALESCE(?, visitor_phone), visitor_topic = COALESCE(?, visitor_topic) WHERE id = ?', [$form['phone'], $form['topic'], $convId]);
        }
        q("INSERT INTO messages (conversation_id, sender, body, client_id, kind, created_at) VALUES (?, 'visitor', ?, ?, ?, UTC_TIMESTAMP())", [$convId, $body, $clientId, $form ? 'form' : null]);
        $msgId = (int)$pdo->lastInsertId();
        q('UPDATE conversations SET unread_for_agent = LEAST(unread_for_agent + 1, 65000), last_message_at = UTC_TIMESTAMP(),
                updated_at = UTC_TIMESTAMP(), last_visitor_message_id = ? WHERE id = ?', [$msgId, $convId]);
        $pdo->commit();
    } catch (Throwable $ex) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        // Two identical retries racing each other: the unique key stopped the second one.
        if ($clientId !== null && $ex instanceof PDOException && ($ex->errorInfo[1] ?? 0) === 1062) {
            $dup = $conv
                ? q("SELECT m.*, ? AS visitor_token FROM messages m WHERE m.conversation_id = ? AND m.client_id = ? AND m.sender = 'visitor'",
                    [$conv['visitor_token'], $conv['id'], $clientId])->fetch()
                : q("SELECT m.*, c.visitor_token FROM messages m JOIN conversations c ON c.id = m.conversation_id
                     WHERE m.client_id = ? AND c.project_id = ? AND c.ip_address <=> ? AND m.sender = 'visitor'
                       AND c.created_at >= (UTC_TIMESTAMP() - INTERVAL 15 MINUTE) ORDER BY m.id DESC LIMIT 1", [$clientId, $pid, $ip])->fetch();
            if ($dup) {
                json_ok(['token' => $dup['visitor_token'], 'online' => $online, 'duplicate' => true, 'message' => visitor_message_out($dup)]);
            }
        }
        throw $ex;
    }

    touch_visitor($convId, clean_visitor_info($in['info'] ?? null), true);
    lead_sync($convId); // kept in Leads even if the chat is deleted later
    if (($vid = live_vid($in['vid'] ?? '')) !== '') { // the Live visitors page shows them as chatting at once
        q('UPDATE live_visitors SET conversation_id = ? WHERE project_id = ? AND vid = ?', [$convId, $pid, $vid]);
    }
    // After the visitor already has the answer: ring the team's phones, look up the IP.
    after_response(fn() => push_visitor_message($convId, $msgId));
    after_response(function () use ($convId) {
        refresh_ip_info($convId);
        lead_sync($convId); // adds the location once it is known
    });
    $m = q('SELECT * FROM messages WHERE id = ?', [$msgId])->fetch();
    $out = ['token' => $token, 'online' => $online, 'message' => visitor_message_out($m)];
    if (!empty($introId)) { // the invite, now the chat's first message, so the chat box can put it above
        $out['intro'] = load_messages($convId, $introId - 1, 0, $settings)[0][0] ?? null;
    }
    json_ok($out);
}

/* ---------- form before the chat ---------- */

/** The project's choices for the speciality list. */
function prechat_topics(array $settings): array
{
    $out = [];
    foreach (preg_split('/\R/', (string)$settings['prechat_topics']) as $t) {
        $t = clean_line($t, 100);
        if ($t !== '' && !in_array($t, $out, true)) {
            $out[] = $t;
        }
    }
    return array_slice($out, 0, 50);
}

/** Checked answers of the form: name, email, phone, topic. Stops with field_errors on a problem. */
function prechat_values(array $in, array $settings): array
{
    $errors = [];
    $name = clean_line($in['name'] ?? '', 100);
    $email = strtolower(trim((string)($in['email'] ?? '')));
    $phone = trim(preg_replace('/\s+/', ' ', (string)($in['phone'] ?? '')) ?? '');
    $topic = clean_line($in['topic'] ?? '', 100);
    if ($name === '') {
        $errors['name'] = 'required';
    }
    if ($email === '') {
        $errors['email'] = 'required';
    } elseif (!valid_email($email)) {
        $errors['email'] = 'invalid';
    }
    $phoneMode = $settings['prechat_phone'];
    if ($phoneMode === 'hidden') {
        $phone = '';
    } elseif ($phone === '' && $phoneMode === 'required') {
        $errors['phone'] = 'required';
    } elseif ($phone !== '' && (!preg_match('/^\+?[0-9 ()\-.]{6,25}$/', $phone) || strlen(preg_replace('/\D/', '', $phone)) < 6)) {
        $errors['phone'] = 'invalid';
    }
    $topicMode = $settings['prechat_topic'];
    $topics = prechat_topics($settings);
    if ($topicMode === 'hidden' || !$topics) {
        $topic = '';
    } elseif ($topic === '' && $topicMode === 'required') {
        $errors['topic'] = 'required';
    } elseif ($topic !== '' && !in_array($topic, $topics, true)) {
        $errors['topic'] = 'invalid';
    }
    if ($errors) {
        json_out(['ok' => false, 'error' => 'invalid_form', 'fields' => $errors], 422);
    }
    return ['name' => $name, 'email' => $email, 'phone' => $phone !== '' ? $phone : null, 'topic' => $topic !== '' ? $topic : null];
}

/** The form as a readable message (what agents see in the inbox, exports and notifications). */
function prechat_body(array $f, array $settings): string
{
    $lines = ['Name: ' . $f['name'], 'Email: ' . $f['email']];
    if ($f['phone']) {
        $lines[] = 'Phone: ' . $f['phone'];
    }
    if ($f['topic']) {
        $lines[] = ($settings['prechat_topic_label'] ?: 'Speciality') . ': ' . $f['topic'];
    }
    return implode("\n", $lines);
}
