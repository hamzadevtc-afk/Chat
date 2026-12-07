<?php
declare(strict_types=1);

const SESSION_IDLE_SECONDS = 8 * 3600;
const REMEMBER_COOKIE = 'lcrem';
const REMEMBER_DAYS = 400;             // browsers keep a cookie at most 400 days; renewed on every visit
const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_MINUTES = 15;
const LOGIN_MAX_FAILS_PER_IP = 20;
const LOGIN_MAX_FAILS_PER_ACCOUNT = 40; // from all addresses together, per LOGIN_LOCK_MINUTES (stops botnets guessing one password)

function csp_nonce(): string
{
    static $n = null;
    return $n ??= base64_encode(random_bytes(16));
}

function start_session(): void
{
    if (session_status() === PHP_SESSION_ACTIVE) {
        return;
    }
    // Dashboard pages must never be framed by another site (clickjacking).
    if (!headers_sent()) {
        header('X-Frame-Options: SAMEORIGIN');
        // Scripts only from this site (plus the dashboard's own inline boot data, by nonce): an injected
        // <script> or javascript: link can't run even if some text slipped through unescaped.
        header("Content-Security-Policy: default-src 'self'; script-src 'self' 'nonce-" . csp_nonce() . "'; style-src 'self' 'unsafe-inline'; "
            . "img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self'; frame-src 'self'; worker-src 'self' blob:; "
            . "manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'");
        header('Referrer-Policy: same-origin');
    }
    session_name('lcsid');
    session_set_cookie_params([
        'lifetime' => 0,
        'path'     => '/',
        'secure'   => is_https(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    ini_set('session.use_strict_mode', '1');
    ini_set('session.gc_maxlifetime', (string)SESSION_IDLE_SECONDS);
    session_start();

    $now = time();
    if (isset($_SESSION['last_activity']) && $now - (int)$_SESSION['last_activity'] > SESSION_IDLE_SECONDS) {
        $_SESSION = [];
        session_regenerate_id(true);
    }
    $_SESSION['last_activity'] = $now;
    if (empty($_SESSION['uid']) && isset($_COOKIE[REMEMBER_COOKIE])) {
        remember_restore();
    }
}

/* ---------- "Keep me signed in" ---------- */

function remember_set_cookie(string $value, int $expires): void
{
    if (headers_sent()) {
        return;
    }
    setcookie(REMEMBER_COOKIE, $value, [
        'expires' => $expires, 'path' => '/', 'secure' => is_https(), 'httponly' => true, 'samesite' => 'Lax',
    ]);
}

/** Remember this device for the user (after a successful login). */
function remember_issue(int $userId, string $pwv): void
{
    $selector = bin2hex(random_bytes(12));
    $validator = bin2hex(random_bytes(32));
    q('INSERT INTO remember_tokens (user_id, selector, validator_hash, pwv, created_at, last_used_at, expires_at)
       VALUES (?, ?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP(), UTC_TIMESTAMP() + INTERVAL ' . REMEMBER_DAYS . ' DAY)',
        [$userId, $selector, hash('sha256', $validator), $pwv]);
    remember_set_cookie($selector . ':' . $validator, time() + REMEMBER_DAYS * 86400);
    $_SESSION['rem'] = $selector;
    if (random_int(1, 20) === 1) {
        q('DELETE FROM remember_tokens WHERE expires_at < UTC_TIMESTAMP()');
    }
}

/** The remember-me row matching this browser's cookie, or null (bad / expired / password changed). */
function remember_lookup(): ?array
{
    $raw = (string)($_COOKIE[REMEMBER_COOKIE] ?? '');
    if (!preg_match('/^([a-f0-9]{24}):([a-f0-9]{64})$/', $raw, $m)) {
        return null;
    }
    $t = q('SELECT t.*, u.password_hash FROM remember_tokens t JOIN users u ON u.id = t.user_id
            WHERE t.selector = ? AND t.expires_at > UTC_TIMESTAMP()', [$m[1]])->fetch();
    if (!$t || !hash_equals((string)$t['validator_hash'], hash('sha256', $m[2]))) {
        return null;
    }
    if (!hash_equals(password_fingerprint((string)$t['password_hash']), (string)$t['pwv'])) {
        q('DELETE FROM remember_tokens WHERE id = ?', [$t['id']]); // password changed since: this device must log in again
        return null;
    }
    return $t;
}

/** Sign this browser back in from its remember-me cookie (session ended, browser or phone restarted). */
function remember_restore(): void
{
    $t = remember_lookup();
    if (!$t) {
        remember_set_cookie('', time() - 3600);
        return;
    }
    session_regenerate_id(true);
    $_SESSION = ['uid' => (int)$t['user_id'], 'last_activity' => time(), 'pwv' => $t['pwv'], 'rem' => $t['selector']];
    // Sliding expiry: every visit pushes the end date out again.
    q('UPDATE remember_tokens SET last_used_at = UTC_TIMESTAMP(), expires_at = UTC_TIMESTAMP() + INTERVAL ' . REMEMBER_DAYS . ' DAY WHERE id = ?', [$t['id']]);
    remember_set_cookie((string)$_COOKIE[REMEMBER_COOKIE], time() + REMEMBER_DAYS * 86400);
}

/** Forget this device (logout). */
function remember_forget(): void
{
    $raw = (string)($_COOKIE[REMEMBER_COOKIE] ?? '');
    if (preg_match('/^([a-f0-9]{24}):/', $raw, $m)) {
        q('DELETE FROM remember_tokens WHERE selector = ?', [$m[1]]);
    }
    remember_set_cookie('', time() - 3600);
}

function password_fingerprint(string $hash): string
{
    return substr(hash_hmac('sha256', $hash, 'lc-session'), 0, 20);
}

/** Current user row, re-read from the DB each request so role changes apply immediately. */
function current_user(): ?array
{
    static $user = false;
    if ($user !== false) {
        return $user;
    }
    $user = null;
    if (!empty($_SESSION['uid'])) {
        $row = q('SELECT * FROM users WHERE id = ?', [(int)$_SESSION['uid']])->fetch();
        if ($row) {
            // A password change (by the user or an admin) signs out every other device.
            if (!isset($_SESSION['pwv'])) {
                $_SESSION['pwv'] = password_fingerprint((string)$row['password_hash']); // sessions from before this check
            }
            if (!hash_equals(password_fingerprint((string)$row['password_hash']), (string)$_SESSION['pwv'])) {
                $row = false;
            } else {
                unset($row['password_hash']);
            }
        }
        $user = $row ?: null;
        if (!$user) {
            unset($_SESSION['uid']);
        }
    }
    return $user;
}

function is_admin(?array $u): bool
{
    return $u !== null && $u['role'] === 'admin';
}

function require_login(): array
{
    start_session();
    $u = current_user();
    if (!$u) {
        // Remember where they were going (a chat opened from a notification) for after the log in.
        if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'GET') {
            $_SESSION['after_login'] = basename((string)parse_url((string)($_SERVER['REQUEST_URI'] ?? ''), PHP_URL_PATH))
                . (($qs = (string)($_SERVER['QUERY_STRING'] ?? '')) !== '' ? '?' . $qs : '');
        }
        redirect('login.php');
    }
    return $u;
}

function require_admin(): array
{
    $u = require_login();
    if (!is_admin($u)) {
        http_response_code(403);
        exit('Admins only.');
    }
    return $u;
}

function require_login_api(): array
{
    start_session();
    $u = current_user();
    if (!$u) {
        json_err('not_logged_in', 401);
    }
    return $u;
}

/* ---------------- CSRF ---------------- */

function csrf_token(): string
{
    if (empty($_SESSION['csrf'])) {
        $_SESSION['csrf'] = random_hex(32);
    }
    return $_SESSION['csrf'];
}

function csrf_field(): string
{
    return '<input type="hidden" name="_csrf" value="' . e(csrf_token()) . '">';
}

function csrf_valid(?string $token): bool
{
    return is_string($token) && !empty($_SESSION['csrf']) && hash_equals($_SESSION['csrf'], $token);
}

/** For normal form posts. */
function verify_csrf_form(): void
{
    if (!csrf_valid($_POST['_csrf'] ?? null)) {
        http_response_code(400);
        exit('Your session expired. Go back, reload the page and try again.');
    }
}

/* ---------------- Project access ---------------- */

/** IDs of projects the user may see. Admins see all. */
function user_project_ids(array $u): array
{
    static $cache = [];
    if (isset($cache[$u['id']])) {
        return $cache[$u['id']];
    }
    $ids = is_admin($u)
        ? q('SELECT id FROM projects')->fetchAll(PDO::FETCH_COLUMN)
        : q('SELECT project_id FROM project_users WHERE user_id = ?', [$u['id']])->fetchAll(PDO::FETCH_COLUMN);
    return $cache[$u['id']] = array_map('intval', $ids);
}

function can_access_project(array $u, int $projectId): bool
{
    return in_array($projectId, user_project_ids($u), true);
}

/* ---------------- Login + lockout ---------------- */

function login_locked(string $email, string $ip): bool
{
    $n = (int)q(
        'SELECT COUNT(*) FROM login_attempts WHERE email = ? AND ip_address = ? AND created_at >= (UTC_TIMESTAMP() - INTERVAL ' . LOGIN_LOCK_MINUTES . ' MINUTE)',
        [$email, $ip]
    )->fetchColumn();
    if ($n >= LOGIN_MAX_FAILS) {
        return true;
    }
    // Password spraying: many emails from one IP.
    $ipFails = (int)q(
        'SELECT COUNT(*) FROM login_attempts WHERE ip_address = ? AND created_at >= (UTC_TIMESTAMP() - INTERVAL ' . LOGIN_LOCK_MINUTES . ' MINUTE)',
        [$ip]
    )->fetchColumn();
    if ($ipFails >= LOGIN_MAX_FAILS_PER_IP) {
        return true;
    }
    $accountFails = (int)q(
        'SELECT COUNT(*) FROM login_attempts WHERE email = ? AND created_at >= (UTC_TIMESTAMP() - INTERVAL ' . LOGIN_LOCK_MINUTES . ' MINUTE)',
        [$email]
    )->fetchColumn();
    return $accountFails >= LOGIN_MAX_FAILS_PER_ACCOUNT;
}

/** Returns the user on success, or an error string. */
function attempt_login(string $email, string $password, bool $remember = false)
{
    $email = strtolower(trim($email));
    $ip = ip_bucket(client_ip()); // IPv6: one /64 network counts as one address
    if (login_locked($email, $ip)) {
        return 'Too many failed attempts. Try again in ' . LOGIN_LOCK_MINUTES . ' minutes.';
    }
    $u = q('SELECT * FROM users WHERE email = ?', [$email])->fetch();
    // Same work whether or not the email exists, so response times don't reveal valid logins.
    $ok = password_verify($password, $u ? $u['password_hash'] : '$2y$10$36gyU8gYiqAQpAUndCzbYuy2c/O4X6ICjJd94jFfo4TUTf0EGvNye');
    if (!$u || !$ok) {
        q('INSERT INTO login_attempts (email, ip_address, created_at) VALUES (?, ?, UTC_TIMESTAMP())', [$email, $ip]);
        // Housekeeping
        if (random_int(1, 50) === 1) {
            q('DELETE FROM login_attempts WHERE created_at < (UTC_TIMESTAMP() - INTERVAL 1 DAY)');
        }
        return login_locked($email, $ip)
            ? 'Too many failed attempts. Try again in ' . LOGIN_LOCK_MINUTES . ' minutes.'
            : 'Wrong email or password.';
    }
    if (password_needs_rehash($u['password_hash'], PASSWORD_DEFAULT)) {
        $u['password_hash'] = password_hash($password, PASSWORD_DEFAULT);
        q('UPDATE users SET password_hash = ? WHERE id = ?', [$u['password_hash'], $u['id']]);
    }
    q('DELETE FROM login_attempts WHERE email = ? AND ip_address = ?', [$email, $ip]);
    session_regenerate_id(true);
    $_SESSION = ['uid' => (int)$u['id'], 'last_activity' => time(), 'pwv' => password_fingerprint((string)$u['password_hash'])];
    q('UPDATE users SET last_seen_at = UTC_TIMESTAMP() WHERE id = ?', [$u['id']]);
    if ($remember) {
        remember_issue((int)$u['id'], $_SESSION['pwv']);
    }
    return $u;
}

function logout(): void
{
    start_session();
    remember_forget();
    $_SESSION = [];
    if (ini_get('session.use_cookies')) {
        $p = session_get_cookie_params();
        setcookie(session_name(), '', time() - 42000, $p['path'], $p['domain'], $p['secure'], $p['httponly']);
    }
    session_destroy();
}
