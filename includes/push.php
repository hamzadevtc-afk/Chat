<?php
/**
 * Web Push: wakes agents' phones and computers when a visitor writes, even while
 * the dashboard is closed or the screen is locked.
 *
 *   iPhone / iPad   the dashboard added to the Home Screen (iOS 16.4+), via Apple's push service
 *   Android, Mac,   Chrome / Edge / Firefox / Safari, via Google's, Mozilla's, Apple's or
 *   Windows         Microsoft's push service
 *
 * Standard Web Push (RFC 8030), VAPID sender identity (RFC 8292) and payload
 * encryption (RFC 8291, aes128gcm). Plain PHP + OpenSSL + cURL: no Composer
 * packages, no third-party account, no monthly fee. The keys are created on first
 * use and kept in the settings table.
 */
declare(strict_types=1);

const PUSH_TTL = 43200;      // seconds a push service keeps a message for a phone that is offline (12 h)
const PUSH_TIMEOUT = 10;     // seconds per HTTP request to a push service
const PUSH_VIEWING_SECONDS = 10; // an agent looking at the conversation right now gets no push for it

/** Push services a subscription may point at. Anything else is refused (no requests to arbitrary hosts). */
function push_allowed_host(string $host): bool
{
    $host = strtolower($host);
    foreach (['push.apple.com', 'fcm.googleapis.com', 'android.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com'] as $sfx) {
        if ($host === $sfx || str_ends_with($host, '.' . $sfx)) {
            return true;
        }
    }
    return false;
}

/**
 * Automated tests only (tests/lib.mjs): a local fake push service, e.g. "http://127.0.0.1:8199/push/".
 * Never set on a live site.
 */
function push_test_receiver(string $endpoint): bool
{
    $r = (string)cfg('push_test_receiver', '');
    return $r !== '' && str_starts_with($endpoint, $r);
}

function b64u_enc(string $bin): string
{
    return rtrim(strtr(base64_encode($bin), '+/', '-_'), '=');
}

function b64u_dec(string $s): string
{
    $r = base64_decode(strtr($s, '-_', '+/') . str_repeat('=', (4 - strlen($s) % 4) % 4), true);
    return $r === false ? '' : $r;
}

function push_supported(): bool
{
    return extension_loaded('openssl') && function_exists('openssl_pkey_derive') && function_exists('curl_init');
}

/** New P-256 key pair: [private key object, 65-byte uncompressed public key]. */
function push_new_ec_key(): array
{
    $key = openssl_pkey_new(['private_key_type' => OPENSSL_KEYTYPE_EC, 'curve_name' => 'prime256v1']);
    if ($key === false) {
        throw new RuntimeException('openssl_pkey_new failed: ' . openssl_error_string());
    }
    $d = openssl_pkey_get_details($key)['ec'];
    $pub = "\x04" . str_pad($d['x'], 32, "\0", STR_PAD_LEFT) . str_pad($d['y'], 32, "\0", STR_PAD_LEFT);
    return [$key, $pub];
}

/** A raw 65-byte P-256 public key as an OpenSSL key (wrapped in a SubjectPublicKeyInfo). */
function push_public_key_from_raw(string $raw)
{
    $der = hex2bin('3059301306072a8648ce3d020106082a8648ce3d030107034200') . $raw;
    $pem = "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . "-----END PUBLIC KEY-----\n";
    $k = openssl_pkey_get_public($pem);
    if ($k === false) {
        throw new RuntimeException('bad public key');
    }
    return $k;
}

/**
 * This server's VAPID key pair, created once and stored in settings.
 * Returns ['public' => base64url (what browsers subscribe with), 'private_pem' => PEM].
 */
function vapid_keys(): array
{
    static $keys = null;
    if ($keys !== null) {
        return $keys;
    }
    $row = q("SELECT value FROM settings WHERE name = 'vapid_keys'")->fetchColumn();
    if ($row === false) {
        [$key, $pub] = push_new_ec_key();
        openssl_pkey_export($key, $pem);
        // INSERT IGNORE + re-read: two first requests at once still agree on one key pair.
        q("INSERT IGNORE INTO settings (name, value) VALUES ('vapid_keys', ?)", [json_encode(['public' => b64u_enc($pub), 'private_pem' => $pem])]);
        $row = q("SELECT value FROM settings WHERE name = 'vapid_keys'")->fetchColumn();
    }
    $keys = json_decode((string)$row, true);
    if (!is_array($keys) || empty($keys['public']) || empty($keys['private_pem'])) {
        throw new RuntimeException('vapid_keys setting is damaged');
    }
    return $keys;
}

/** ECDSA DER signature -> the 64-byte r||s form JWT ES256 uses. */
function push_der_to_jose(string $der): string
{
    $pos = 2;
    if (ord($der[1]) & 0x80) {
        $pos += ord($der[1]) & 0x7f;
    }
    $out = '';
    for ($i = 0; $i < 2; $i++) {
        $len = ord($der[$pos + 1]);
        $int = ltrim(substr($der, $pos + 2, $len), "\0");
        $out .= str_pad($int, 32, "\0", STR_PAD_LEFT);
        $pos += 2 + $len;
    }
    return $out;
}

/** The sender identity push services require: whom to contact if this server misbehaves. */
function vapid_subject(): string
{
    $base = (string)cfg('base_url', '');
    if (str_starts_with($base, 'https://') && !preg_match('#^https://(localhost|127\.)#', $base)) {
        return rtrim($base, '/');
    }
    $mail = q("SELECT email FROM users WHERE role = 'admin' ORDER BY id LIMIT 1")->fetchColumn();
    return 'mailto:' . ($mail ?: 'admin@example.com');
}

/** "Authorization: vapid t=<JWT>, k=<public key>" for one push service. */
function vapid_header(string $endpoint): string
{
    static $cache = [];
    $p = parse_url($endpoint);
    $aud = $p['scheme'] . '://' . $p['host'] . (isset($p['port']) ? ':' . $p['port'] : ''); // the push service's origin
    if (isset($cache[$aud])) {
        return $cache[$aud];
    }
    $keys = vapid_keys();
    $h = b64u_enc(json_encode(['typ' => 'JWT', 'alg' => 'ES256']));
    $c = b64u_enc(json_encode(['aud' => $aud, 'exp' => time() + 12 * 3600, 'sub' => vapid_subject()], JSON_UNESCAPED_SLASHES));
    if (!openssl_sign("$h.$c", $der, $keys['private_pem'], OPENSSL_ALGO_SHA256)) {
        throw new RuntimeException('openssl_sign failed');
    }
    return $cache[$aud] = 'vapid t=' . "$h.$c." . b64u_enc(push_der_to_jose($der)) . ', k=' . $keys['public'];
}

/**
 * Encrypt a payload for one subscription (RFC 8291 / RFC 8188 aes128gcm, one record).
 * $uaPublic: 65-byte p256dh key, $authSecret: 16-byte auth secret, both from the browser.
 */
function push_encrypt(string $payload, string $uaPublic, string $authSecret): string
{
    [$asKey, $asPublic] = push_new_ec_key();
    $shared = openssl_pkey_derive(push_public_key_from_raw($uaPublic), $asKey, 32);
    if ($shared === false) {
        throw new RuntimeException('openssl_pkey_derive failed');
    }
    $hkdf = fn(string $salt, string $ikm, string $info, int $len) => substr(hash_hmac('sha256', $info . "\x01", hash_hmac('sha256', $ikm, $salt, true), true), 0, $len);
    $ikm = $hkdf($authSecret, $shared, "WebPush: info\0" . $uaPublic . $asPublic, 32);
    $salt = random_bytes(16);
    $cek = $hkdf($salt, $ikm, "Content-Encoding: aes128gcm\0", 16);
    $nonce = $hkdf($salt, $ikm, "Content-Encoding: nonce\0", 12);
    $tag = '';
    $cipher = openssl_encrypt($payload . "\x02", 'aes-128-gcm', $cek, OPENSSL_RAW_DATA, $nonce, $tag);
    if ($cipher === false) {
        throw new RuntimeException('openssl_encrypt failed');
    }
    return $salt . pack('N', 4096) . chr(65) . $asPublic . $cipher . $tag;
}

/* ---------------- Subscriptions (one row per browser / phone) ---------------- */

/** Validate a subscription from the browser. Returns [endpoint, p256dh, auth] or an error code. */
function push_clean_subscription(array $in)
{
    $endpoint = trim((string)($in['endpoint'] ?? ''));
    $p = parse_url($endpoint);
    if (strlen($endpoint) > 1000 || (!push_test_receiver($endpoint)
            && (($p['scheme'] ?? '') !== 'https' || empty($p['host']) || !push_allowed_host($p['host'])))) {
        return 'bad_endpoint';
    }
    $p256 = b64u_dec((string)($in['p256dh'] ?? ''));
    $auth = b64u_dec((string)($in['auth'] ?? ''));
    if (strlen($p256) !== 65 || $p256[0] !== "\x04" || strlen($auth) !== 16) {
        return 'bad_keys';
    }
    return [$endpoint, b64u_enc($p256), b64u_enc($auth)];
}

/** Save (or move to this user) one browser's subscription. */
function push_save_subscription(int $userId, string $endpoint, string $p256dh, string $auth, string $ua): void
{
    q('INSERT INTO push_subscriptions (user_id, endpoint_hash, endpoint, p256dh, auth, user_agent, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), endpoint = VALUES(endpoint), p256dh = VALUES(p256dh), auth = VALUES(auth),
                               user_agent = VALUES(user_agent), updated_at = UTC_TIMESTAMP(), fail_count = 0',
        [$userId, hash('sha256', $endpoint), $endpoint, $p256dh, $auth, mb_substr($ua, 0, 255)]);
}

function push_delete_subscription(string $endpoint, ?int $userId = null): int
{
    $sql = 'DELETE FROM push_subscriptions WHERE endpoint_hash = ?';
    $args = [hash('sha256', $endpoint)];
    if ($userId !== null) {
        $sql .= ' AND user_id = ?';
        $args[] = $userId;
    }
    return q($sql, $args)->rowCount();
}

/* ---------------- Sending ---------------- */

/**
 * Send one JSON payload to many subscriptions in parallel.
 * Subscriptions the push service says are gone (404/410) are deleted.
 * Returns ['sent' => n, 'failed' => n, 'errors' => [...]].
 */
function push_send(array $subs, array $payload, string $topic = ''): array
{
    $res = ['sent' => 0, 'failed' => 0, 'errors' => []];
    if (!$subs) {
        return $res;
    }
    $body = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    $mh = curl_multi_init();
    $handles = [];
    foreach ($subs as $s) {
        try {
            $data = push_encrypt($body, b64u_dec($s['p256dh']), b64u_dec($s['auth']));
            $headers = [
                'Content-Type: application/octet-stream',
                'Content-Encoding: aes128gcm',
                'TTL: ' . PUSH_TTL,
                'Urgency: high',
                'Authorization: ' . vapid_header($s['endpoint']),
            ];
            if ($topic !== '') {
                $headers[] = 'Topic: ' . $topic;
            }
        } catch (Throwable $e) {
            $res['failed']++;
            $res['errors'][] = $e->getMessage();
            error_log('push encrypt: ' . $e->getMessage());
            continue;
        }
        $ch = curl_init($s['endpoint']);
        curl_setopt_array($ch, [
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => $data,
            CURLOPT_HTTPHEADER     => $headers,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_TIMEOUT        => PUSH_TIMEOUT,
            CURLOPT_PROTOCOLS      => push_test_receiver($s['endpoint']) ? CURLPROTO_HTTP : CURLPROTO_HTTPS,
            CURLOPT_FOLLOWLOCATION => false,
        ]);
        curl_multi_add_handle($mh, $ch);
        $handles[] = [$ch, $s];
    }
    do {
        $st = curl_multi_exec($mh, $running);
        if ($running) {
            curl_multi_select($mh, 1.0);
        }
    } while ($running && $st === CURLM_OK);

    foreach ($handles as [$ch, $s]) {
        $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $answer = (string)curl_multi_getcontent($ch);
        $cerr = curl_error($ch);
        curl_multi_remove_handle($mh, $ch);
        curl_close($ch);
        if ($code >= 200 && $code < 300) {
            $res['sent']++;
            q('UPDATE push_subscriptions SET last_push_at = UTC_TIMESTAMP(), fail_count = 0 WHERE id = ?', [$s['id']]);
            continue;
        }
        $res['failed']++;
        $host = (string)parse_url($s['endpoint'], PHP_URL_HOST);
        $why = $code ? "HTTP $code " . mb_substr(trim($answer), 0, 200) : ($cerr ?: 'no response');
        $res['errors'][] = "$host: $why";
        if ($code === 404 || $code === 410) {
            // The browser unsubscribed or the app was removed: forget this device.
            q('DELETE FROM push_subscriptions WHERE id = ?', [$s['id']]);
        } else {
            error_log("push to $host failed: $why");
            q('UPDATE push_subscriptions SET fail_count = fail_count + 1 WHERE id = ?', [$s['id']]);
            q('DELETE FROM push_subscriptions WHERE id = ? AND fail_count >= 100', [$s['id']]);
        }
    }
    curl_multi_close($mh);
    return $res;
}

/** Number of chats with unread visitor messages the user can see (the red number on the app icon). */
function push_badge_count(array $u): int
{
    // Same rule as user_project_ids() (auth.php, which the widget API does not load): admins see every project.
    $scope = $u['role'] === 'admin' ? '' : ' AND project_id IN (SELECT project_id FROM project_users WHERE user_id = ' . (int)$u['id'] . ')';
    return (int)q('SELECT COUNT(*) FROM conversations WHERE unread_for_agent > 0 AND deleted_at IS NULL' . $scope)->fetchColumn();
}

/**
 * A visitor sent a message: notify every team member of that project, on every
 * device they turned notifications on, except agents who are looking at this
 * conversation right now and agents with "Only my chats" when it is someone else's.
 */
function push_visitor_message(int $convId, int $msgId): void
{
    if (!push_supported()) {
        return;
    }
    $c = q('SELECT c.id, c.project_id, c.visitor_name, c.assigned_user_id, c.deleted_at, p.name AS project_name
            FROM conversations c JOIN projects p ON p.id = c.project_id WHERE c.id = ?', [$convId])->fetch();
    $m = q('SELECT body FROM messages WHERE id = ?', [$msgId])->fetch();
    if (!$c || !$m || $c['deleted_at'] !== null) {
        return;
    }
    // A visitor sending several lines in a row rings once, not for every line (saves the phone and the server).
    $gap = (int)cfg('push_min_interval', 10);
    if ($gap > 0 && !q('UPDATE conversations SET last_push_at = UTC_TIMESTAMP() WHERE id = ?
                       AND (last_push_at IS NULL OR last_push_at < (UTC_TIMESTAMP() - INTERVAL ' . $gap . ' SECOND))', [$convId])->rowCount()) {
        return;
    }
    $team = array_map(fn($r) => (int)$r['id'], project_team((int)$c['project_id']));
    if (!$team) {
        return;
    }
    $subs = q('SELECT s.*, u.role, u.prefs_json FROM push_subscriptions s JOIN users u ON u.id = s.user_id
               WHERE s.user_id IN (' . in_placeholders($team) . ')', $team)->fetchAll();
    if (!$subs) {
        return;
    }
    $watching = array_map('intval', q('SELECT user_id FROM conversation_viewers WHERE conversation_id = ?
                    AND last_seen_at >= (UTC_TIMESTAMP() - INTERVAL ' . PUSH_VIEWING_SECONDS . ' SECOND)', [$convId])->fetchAll(PDO::FETCH_COLUMN));
    $assigned = $c['assigned_user_id'] !== null ? (int)$c['assigned_user_id'] : null;

    $title = ($c['visitor_name'] ?: 'Visitor #' . $c['id']) . ' · ' . $c['project_name'];
    $body = mb_substr(preg_replace('/\s+/u', ' ', (string)$m['body']) ?? '', 0, 180);
    $byUser = [];
    foreach ($subs as $s) {
        $uid = (int)$s['user_id'];
        if (in_array($uid, $watching, true)) {
            continue;
        }
        $prefs = user_prefs($s);
        if ($assigned !== null && $assigned !== $uid) {
            continue; // an assigned chat rings only for the agent handling it
        }
        $byUser[$uid][] = $s;
    }
    foreach ($byUser as $uid => $list) {
        push_send($list, [
            'title' => $title,
            'body'  => $body !== '' ? $body : 'New message',
            'url'   => 'inbox.php?c=' . $c['id'],
            'conversation_id' => (int)$c['id'],
            'badge' => push_badge_count(['id' => $uid, 'role' => $list[0]['role']]),
        ]);
    }
}

/**
 * Run $fn after the response has been sent, so a visitor never waits for push
 * services. (Hostinger runs PHP under LiteSpeed; PHP-FPM hosts have the FastCGI
 * equivalent. Elsewhere it simply runs before the connection closes.)
 */
function after_response(callable $fn): void
{
    static $queue = null;
    if ($queue === null) {
        $queue = new ArrayObject();
        $q = $queue;
        register_shutdown_function(function () use ($q) {
            ignore_user_abort(true);
            while (ob_get_level() > 0) {
                @ob_end_flush();
            }
            @flush();
            if (function_exists('litespeed_finish_request')) {
                litespeed_finish_request();
            } elseif (function_exists('fastcgi_finish_request')) {
                fastcgi_finish_request();
            }
            @set_time_limit(60);
            foreach ($q as $f) {
                try {
                    $f();
                } catch (Throwable $e) {
                    error_log('after_response: ' . $e->getMessage());
                }
            }
        });
    }
    $queue[] = $fn;
}
