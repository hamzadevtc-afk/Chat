<?php
/**
 * One-time installer.
 *  - If config.php is missing it asks for the database details, tests them
 *    and writes config.php for you.
 *  - Creates the tables and the first admin account.
 * Refuses to run once tables exist. DELETE THIS FILE after use.
 */
declare(strict_types=1);
const LC_INSTALLER = true;
require __DIR__ . '/includes/bootstrap.php';

$cfgFile = CONFIG_FILE;
$needConfig = !is_file($cfgFile);
$errors = [];
$done = false;
$configText = null; // shown if config.php could not be written

/* Already installed? */
if (!$needConfig) {
    try {
        if (q("SHOW TABLES LIKE 'users'")->fetchColumn()) {
            http_response_code(403);
            exit('Already installed. Delete install.php from the server.');
        }
    } catch (Throwable $ex) {
        error_log('install: ' . $ex->getMessage());
        $errors[] = 'Could not connect to the database with the details in config.php. Fix or delete config.php, then reload.';
    }
}

session_start();
if (empty($_SESSION['install_csrf'])) {
    $_SESSION['install_csrf'] = bin2hex(random_bytes(16));
}

$scheme = is_https() ? 'https' : 'http';
$guessBase = $scheme . '://' . preg_replace('/[^A-Za-z0-9.:-]/', '', (string)($_SERVER['HTTP_HOST'] ?? 'localhost'))
    . rtrim(str_replace('\\', '/', dirname((string)($_SERVER['SCRIPT_NAME'] ?? '/'))), '/');

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    if (!hash_equals($_SESSION['install_csrf'], (string)($_POST['_csrf'] ?? ''))) {
        $errors[] = 'Form expired, reload and try again.';
    }
    $appName = clean_line($_POST['app_name'] ?? '', 60) ?: 'Live Chat';
    $name = clean_line($_POST['name'] ?? '', 100);
    $email = strtolower(trim((string)($_POST['email'] ?? '')));
    $pass = (string)($_POST['password'] ?? '');
    if ($name === '') $errors[] = 'Enter your name.';
    if (!valid_email($email)) $errors[] = 'Enter a valid email.';
    if (strlen($pass) < 10) $errors[] = 'Password must be at least 10 characters.';

    $newConfig = null;
    if ($needConfig && !$errors) {
        $newConfig = [
            'db_host'          => trim((string)($_POST['db_host'] ?? 'localhost')) ?: 'localhost',
            'db_port'          => (int)($_POST['db_port'] ?? 3306) ?: 3306,
            'db_name'          => trim((string)($_POST['db_name'] ?? '')),
            'db_user'          => trim((string)($_POST['db_user'] ?? '')),
            'db_pass'          => (string)($_POST['db_pass'] ?? ''),
            'base_url'         => rtrim(trim((string)($_POST['base_url'] ?? $guessBase)), '/'),
            'client_ip_header' => ($_POST['cloudflare'] ?? '') === '1' ? 'HTTP_CF_CONNECTING_IP' : '',
            'debug'            => false,
        ];
        // Only a database on this server: otherwise anyone who reached install.php before you could point
        // your site at their own database, or use the form to probe other servers. For a remote database,
        // write config.php yourself (see config.sample.php).
        if (!in_array(strtolower($newConfig['db_host']), ['localhost', '127.0.0.1', '::1'], true)) $errors[] = 'MySQL host must be localhost (the database on this server). For a database elsewhere, create config.php from config.sample.php instead.';
        if ($newConfig['db_port'] < 1 || $newConfig['db_port'] > 65535) $errors[] = 'Enter a valid port.';
        if (!preg_match('~^https?://~i', $newConfig['base_url'])) $errors[] = 'Site address must start with https://';
        if ($newConfig['db_name'] === '' || $newConfig['db_user'] === '') $errors[] = 'Enter the database name and user.';
        if (!$errors) {
            $GLOBALS['CONFIG'] = $newConfig;
            try {
                db()->query('SELECT 1');
            } catch (Throwable $ex) {
                error_log('install db test: ' . $ex->getMessage());
                $msg = $ex->getMessage();
                // The server's own error text stays in the log (it can reveal details about the server).
                $errors[] = str_contains($msg, '1049') ? 'Could not connect: that database name does not exist.'
                    : (str_contains($msg, '1045') ? 'Could not connect: access denied for that user and password.' : 'Could not connect to the database. Check the details and try again.');
                if (str_contains($msg, '1045')) {
                    $errors[] = 'Access denied usually means the password does not match, or the browser autofilled a saved password into the database password box. '
                        . 'Reset the database user\'s password in your hosting panel, then paste it here. Names are case-sensitive. '
                        . 'On Hostinger, use localhost as the host.';
                }
            }
        }
    }

    if (!$errors) {
        try {
            if ($needConfig && q("SHOW TABLES LIKE 'users'")->fetchColumn()) {
                throw new RuntimeException('That database already has a Live Chat install.');
            }
            foreach (require __DIR__ . '/includes/schema.php' as $sql) {
                db()->exec($sql);
            }
            migrate(); // brings a fresh install to the latest schema version
            q("INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, 'admin', UTC_TIMESTAMP())",
                [$name, $email, password_hash($pass, PASSWORD_DEFAULT)]);
            q('INSERT INTO settings (name, value) VALUES (?, ?)', ['app_name', $appName]);
            if ($newConfig) {
                $php = "<?php\n// Written by install.php. Blocked from the web by .htaccess.\nreturn " . var_export($newConfig, true) . ";\n";
                if (@file_put_contents($cfgFile, $php) === false) {
                    $configText = $php;
                }
            }
            $done = true;
        } catch (Throwable $ex) {
            error_log('install: ' . $ex->getMessage());
            $errors[] = $ex instanceof RuntimeException ? $ex->getMessage() : 'Installation failed. See logs/php-error.log.';
        }
    }
}
$v = fn(string $k, string $d = '') => e($_POST[$k] ?? $d);
?><!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Install – Live Chat</title>
<link rel="stylesheet" href="admin/assets/admin.css?v=<?= APP_VERSION ?>">
</head><body class="auth-page">
<div class="auth-card" style="max-width:480px">
  <h1>Install Live Chat</h1>
<?php if ($done): ?>
  <div class="alert success">Installed. Now <strong>delete install.php</strong> from the server, then <a href="admin/login.php">log in</a> with the email and password you just chose.</div>
  <?php if ($configText !== null): ?>
    <div class="alert warning">The server would not let me write <code>config.php</code>. Create a file named <code>config.php</code> next to install.php with exactly this content:</div>
    <pre class="snippet"><?= e($configText) ?></pre>
  <?php endif; ?>
<?php else: ?>
  <p class="muted">Sets up the database and your admin login. Takes one minute.</p>
  <?php foreach ($errors as $er): ?><div class="alert error"><?= e($er) ?></div><?php endforeach; ?>
  <form method="post" class="stack">
    <input type="hidden" name="_csrf" value="<?= e($_SESSION['install_csrf']) ?>">
    <?php if ($needConfig): ?>
      <h3 style="margin:0">1. Database</h3>
      <p class="small muted" style="margin:0">From your hosting panel's MySQL page.</p>
      <label>MySQL host<input name="db_host" required value="<?= $v('db_host', 'localhost') ?>"></label>
      <label>Database name<input name="db_name" required value="<?= $v('db_name') ?>"></label>
      <label>Database user<input name="db_user" required value="<?= $v('db_user') ?>"></label>
      <label>Database password <small class="muted">(paste it from your hosting panel; don't let the browser autofill it)</small><input name="db_pass" type="password" autocomplete="new-password" data-lpignore="true" data-1p-ignore></label>
      <label>Port<input name="db_port" type="number" value="<?= $v('db_port', '3306') ?>"></label>
      <label>Site address (this folder)<input name="base_url" required value="<?= $v('base_url', $guessBase) ?>"></label>
      <label class="check"><input type="checkbox" name="cloudflare" value="1" <?= !empty($_POST['cloudflare']) ? 'checked' : '' ?>> This site is behind Cloudflare</label>
      <h3 style="margin:8px 0 0">2. Your admin account</h3>
    <?php endif; ?>
    <label>Dashboard name<input name="app_name" value="<?= $v('app_name', 'Live Chat') ?>" maxlength="60"></label>
    <label>Your name<input name="name" required maxlength="100" value="<?= $v('name') ?>"></label>
    <label>Email (your login)<input name="email" type="email" required maxlength="190" value="<?= $v('email') ?>"></label>
    <label>Password (10+ characters)<input name="password" type="password" required minlength="10" autocomplete="new-password"></label>
    <button class="btn primary">Install</button>
  </form>
<?php endif; ?>
</div>
</body></html>
