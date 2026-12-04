<?php
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';
require __DIR__ . '/../includes/auth.php';

// POST + CSRF only, so another site cannot log agents out with a hidden link.
start_session();
if ($_SERVER['REQUEST_METHOD'] !== 'POST' || !csrf_valid($_POST['_csrf'] ?? null)) {
    redirect(current_user() ? 'index.php' : 'login.php');
}
$u = current_user();
if ($u) {
    foreach (q('SELECT conversation_id FROM conversation_viewers WHERE user_id = ?', [$u['id']])->fetchAll(PDO::FETCH_COLUMN) as $cid) {
        leave_conversation((int)$cid, $u);
    }
}
logout();
redirect('login.php');
