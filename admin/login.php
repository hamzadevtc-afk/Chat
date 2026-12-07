<?php
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';
require __DIR__ . '/../includes/auth.php';
require __DIR__ . '/../includes/layout.php';

start_session();
if (current_user()) {
    redirect('index.php');
}

$error = '';
$email = '';
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    verify_csrf_form();
    $email = strtolower(trim((string)($_POST['email'] ?? '')));
    $next = (string)($_SESSION['after_login'] ?? '');
    $res = attempt_login($email, (string)($_POST['password'] ?? ''), !empty($_POST['remember']));
    if (is_array($res)) {
        // e.g. the chat a notification was tapped for (only pages of this dashboard)
        redirect(preg_match('/^[a-z_]+\.php(\?[A-Za-z0-9=&_%-]*)?$/', $next) ? $next : 'index.php');
    }
    $error = $res;
}
$app = app_setting('app_name');
$logo = app_setting('logo_url');
?><!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Log in — <?= e($app) ?></title>
<?= app_head_tags() ?>
<link rel="stylesheet" href="assets/admin.css?v=<?= APP_VERSION ?>"><style><?= app_theme_css() ?></style>
</head><body class="auth-page">
<div class="auth-card">
  <div class="auth-brand"><?php if ($logo): ?><img src="<?= e($logo) ?>" alt=""><?php endif; ?><h1><?= e($app) ?></h1></div>
  <p class="muted">Log in to read and reply to chats.</p>
  <?php if ($error): ?><div class="alert error"><?= e($error) ?></div><?php endif; ?>
  <form method="post" class="stack">
    <?= csrf_field() ?>
    <label>Email<input type="email" name="email" required autocomplete="username" value="<?= e($email) ?>" autofocus></label>
    <label>Password<input type="password" name="password" required autocomplete="current-password"></label>
    <label class="check"><input type="checkbox" name="remember" value="1" checked><span>Keep me signed in on this device</span></label>
    <button class="btn primary block">Log in</button>
  </form>
</div>
</body></html>
