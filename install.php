<?php
/**
 * One-time installer: creates the tables and the first admin.
 * Refuses to run once tables exist. DELETE THIS FILE after use.
 */
declare(strict_types=1);
require __DIR__ . '/includes/bootstrap.php';

$errors = [];
$done = false;

try {
    $installed = (bool)q("SHOW TABLES LIKE 'users'")->fetchColumn();
} catch (Throwable $ex) {
    error_log('install: ' . $ex->getMessage());
    $installed = false;
    $errors[] = 'Could not connect to the database. Check the details in config.php.';
}

if ($installed) {
    http_response_code(403);
    exit('Already installed. Delete install.php from the server.');
}

session_start();
if (empty($_SESSION['install_csrf'])) {
    $_SESSION['install_csrf'] = bin2hex(random_bytes(16));
}

if (!$errors && $_SERVER['REQUEST_METHOD'] === 'POST') {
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

    if (!$errors) {
        try {
            foreach (require __DIR__ . '/includes/schema.php' as $sql) {
                db()->exec($sql);
            }
            q("INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, 'admin', UTC_TIMESTAMP())",
                [$name, $email, password_hash($pass, PASSWORD_DEFAULT)]);
            q('INSERT INTO settings (name, value) VALUES (?, ?)', ['app_name', $appName]);
            $done = true;
        } catch (Throwable $ex) {
            error_log('install: ' . $ex->getMessage());
            $errors[] = 'Installation failed. See logs/php-error.log.';
        }
    }
}
?><!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Install – Live Chat</title>
<link rel="stylesheet" href="admin/assets/admin.css?v=<?= APP_VERSION ?>">
</head><body class="auth-page">
<div class="auth-card">
  <h1>Install Live Chat</h1>
<?php if ($done): ?>
  <div class="alert success">Installed. Now <strong>delete install.php</strong> from the server, then <a href="admin/login.php">log in</a>.</div>
<?php else: ?>
  <p class="muted">Creates the database tables and your first admin account.</p>
  <?php foreach ($errors as $er): ?><div class="alert error"><?= e($er) ?></div><?php endforeach; ?>
  <form method="post" class="stack">
    <input type="hidden" name="_csrf" value="<?= e($_SESSION['install_csrf']) ?>">
    <label>Dashboard name<input name="app_name" value="<?= e($_POST['app_name'] ?? 'Live Chat') ?>" maxlength="60"></label>
    <label>Your name<input name="name" required maxlength="100" value="<?= e($_POST['name'] ?? '') ?>"></label>
    <label>Email<input name="email" type="email" required maxlength="190" value="<?= e($_POST['email'] ?? '') ?>"></label>
    <label>Password (10+ characters)<input name="password" type="password" required minlength="10"></label>
    <button class="btn primary">Install</button>
  </form>
<?php endif; ?>
</div>
</body></html>
