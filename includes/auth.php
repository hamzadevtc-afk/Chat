<?php
declare(strict_types=1);

const SESSION_IDLE_SECONDS = 8 * 3600;
const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_MINUTES = 15;
const LOGIN_MAX_FAILS_PER_IP = 20;

function start_session(): void
{
    if (session_status() === PHP_SESSION_ACTIVE) {
        return;
    }
    // Dashboard pages must never be framed by another site (clickjacking).
    if (!headers_sent()) {
        header('X-Frame-Options: SAMEORIGIN');
        header("Content-Security-Policy: frame-ancestors 'self'");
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
            unset($row['password_hash']);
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
    return $ipFails >= LOGIN_MAX_FAILS_PER_IP;
}

/** Returns the user on success, or an error string. */
function attempt_login(string $email, string $password)
{
    $email = strtolower(trim($email));
    $ip = client_ip();
    if (login_locked($email, $ip)) {
        return 'Too many failed attempts. Try again in ' . LOGIN_LOCK_MINUTES . ' minutes.';
    }
    $u = q('SELECT * FROM users WHERE email = ?', [$email])->fetch();
    if (!$u || !password_verify($password, $u['password_hash'])) {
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
        q('UPDATE users SET password_hash = ? WHERE id = ?', [password_hash($password, PASSWORD_DEFAULT), $u['id']]);
    }
    q('DELETE FROM login_attempts WHERE email = ? AND ip_address = ?', [$email, $ip]);
    session_regenerate_id(true);
    $_SESSION = ['uid' => (int)$u['id'], 'last_activity' => time()];
    q('UPDATE users SET last_seen_at = UTC_TIMESTAMP() WHERE id = ?', [$u['id']]);
    return $u;
}

function logout(): void
{
    start_session();
    $_SESSION = [];
    if (ini_get('session.use_cookies')) {
        $p = session_get_cookie_params();
        setcookie(session_name(), '', time() - 42000, $p['path'], $p['domain'], $p['secure'], $p['httponly']);
    }
    session_destroy();
}
