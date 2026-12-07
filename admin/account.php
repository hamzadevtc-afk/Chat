<?php
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';
require __DIR__ . '/../includes/auth.php';
require __DIR__ . '/../includes/layout.php';

$u = require_login();
$errors = [];

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    verify_csrf_form();
    $name = clean_line($_POST['name'] ?? '', 100);
    $current = (string)($_POST['current_password'] ?? '');
    $new = (string)($_POST['new_password'] ?? '');
    $confirm = (string)($_POST['confirm_password'] ?? '');

    if ($name === '') $errors[] = 'Name is required.';
    if ($new !== '') {
        $hash = (string)q('SELECT password_hash FROM users WHERE id = ?', [$u['id']])->fetchColumn();
        if (!password_verify($current, $hash)) $errors[] = 'Current password is wrong.';
        if (strlen($new) < 10) $errors[] = 'New password must be at least 10 characters.';
        if ($new !== $confirm) $errors[] = 'New passwords do not match.';
    }
    if (!$errors) {
        q('UPDATE users SET name = ? WHERE id = ?', [$name, $u['id']]);
        if ($new !== '') {
            $newHash = password_hash($new, PASSWORD_DEFAULT);
            q('UPDATE users SET password_hash = ? WHERE id = ?', [$newHash, $u['id']]);
            $_SESSION['pwv'] = password_fingerprint($newHash); // stay signed in here; other devices are signed out
            q('DELETE FROM remember_tokens WHERE user_id = ?', [$u['id']]);
            if (isset($_COOKIE[REMEMBER_COOKIE])) {
                remember_issue((int)$u['id'], $_SESSION['pwv']); // this device stays remembered
            }
            session_regenerate_id(true);
        }
        flash('Account updated.');
        redirect('account.php');
    }
}

layout_start('My account', 'account', $u);
?>
<div class="page-head"><h1>My account</h1></div>
<?php foreach ($errors as $er): ?><div class="alert error"><?= e($er) ?></div><?php endforeach; ?>
<div class="card narrow">
  <form method="post" class="stack">
    <?= csrf_field() ?>
    <label>Display name <small class="muted">(shown to visitors on your replies)</small>
      <input name="name" required maxlength="100" value="<?= e($_POST['name'] ?? $u['name']) ?>"></label>
    <label>Email<input value="<?= e($u['email']) ?>" disabled></label>
    <h3>Change password</h3>
    <label>Current password<input type="password" name="current_password" autocomplete="current-password"></label>
    <label>New password<input type="password" name="new_password" autocomplete="new-password" minlength="10"></label>
    <label>Repeat new password<input type="password" name="confirm_password" autocomplete="new-password"></label>
    <button class="btn primary">Save</button>
  </form>
</div>
<?php layout_end(); ?>
