<?php
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';
require __DIR__ . '/../includes/auth.php';
require __DIR__ . '/../includes/layout.php';

$u = require_admin();
$errors = [];
$editId = (int)($_GET['edit'] ?? 0);
$projects = q('SELECT id, name FROM projects ORDER BY name')->fetchAll();

function admin_count(): int
{
    return (int)q("SELECT COUNT(*) FROM users WHERE role = 'admin'")->fetchColumn();
}

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    verify_csrf_form();
    $do = (string)($_POST['do'] ?? '');
    $id = (int)($_POST['id'] ?? 0);
    $target = $id ? q('SELECT * FROM users WHERE id = ?', [$id])->fetch() : null;

    if ($do === 'delete' && $target) {
        if ((int)$target['id'] === (int)$u['id']) {
            flash('You cannot delete your own account.', 'error');
        } elseif ($target['role'] === 'admin' && admin_count() <= 1) {
            flash('Keep at least one admin.', 'error');
        } else {
            q('DELETE FROM users WHERE id = ?', [$id]);
            release_orphaned_assignments($u);
            audit($u, 'delete_user', 'user:' . $id, $target['email']);
            flash('Removed ' . $target['name'] . '.');
        }
        redirect('users.php');
    }

    if ($do === 'save') {
        $name = clean_line($_POST['name'] ?? '', 100);
        $email = strtolower(trim((string)($_POST['email'] ?? '')));
        $role = ($_POST['role'] ?? '') === 'admin' ? 'admin' : 'agent';
        $pass = (string)($_POST['password'] ?? '');
        $pids = array_map('intval', (array)($_POST['projects'] ?? []));

        if ($name === '') $errors[] = 'Name is required.';
        if (!valid_email($email)) $errors[] = 'Enter a valid email.';
        if (!$target && strlen($pass) < 10) $errors[] = 'Password must be at least 10 characters.';
        if ($target && $pass !== '' && strlen($pass) < 10) $errors[] = 'New password must be at least 10 characters.';
        $dupe = q('SELECT id FROM users WHERE email = ? AND id <> ?', [$email, $id])->fetchColumn();
        if ($dupe) $errors[] = 'That email is already used.';
        if ($target && $target['role'] === 'admin' && $role === 'agent' && admin_count() <= 1) $errors[] = 'Keep at least one admin.';

        if (!$errors) {
            $pdo = db();
            $pdo->beginTransaction();
            try {
            if ($target) {
                q('UPDATE users SET name = ?, email = ?, role = ? WHERE id = ?', [$name, $email, $role, $id]);
                if ($pass !== '') {
                    q('UPDATE users SET password_hash = ? WHERE id = ?', [password_hash($pass, PASSWORD_DEFAULT), $id]);
                }
            } else {
                q('INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP())',
                    [$name, $email, password_hash($pass, PASSWORD_DEFAULT), $role]);
                $id = (int)$pdo->lastInsertId();
            }
            q('DELETE FROM project_users WHERE user_id = ?', [$id]);
            if ($role === 'agent') {
                foreach ($pids as $pid) {
                    if (in_array($pid, array_map('intval', array_column($projects, 'id')), true)) {
                        q('INSERT INTO project_users (project_id, user_id) VALUES (?, ?)', [$pid, $id]);
                    }
                }
            }
            $pdo->commit();
            } catch (PDOException $ex) {
                $pdo->rollBack();
                if (($ex->errorInfo[1] ?? 0) !== 1062) {
                    throw $ex;
                }
                flash('That email is already used.', 'error'); // added by someone else a moment ago
                redirect('users.php');
            }
            release_orphaned_assignments($u);
            flash($target ? 'Saved ' . $name . '.' : 'Added ' . $name . '. Share their email and password with them.');
            redirect('users.php');
        }
        $editId = $id;
    }
}

$users = q('SELECT u.*, (SELECT GROUP_CONCAT(p.name ORDER BY p.name SEPARATOR \', \') FROM project_users pu JOIN projects p ON p.id = pu.project_id WHERE pu.user_id = u.id) AS project_names
            FROM users u ORDER BY u.role, u.name')->fetchAll();
$edit = $editId ? q('SELECT * FROM users WHERE id = ?', [$editId])->fetch() : null;
$editProjects = $edit ? array_map('intval', q('SELECT project_id FROM project_users WHERE user_id = ?', [$editId])->fetchAll(PDO::FETCH_COLUMN)) : [];
if ($errors) { // keep submitted values
    $edit = array_merge($edit ?: [], ['name' => $_POST['name'] ?? '', 'email' => $_POST['email'] ?? '', 'role' => $_POST['role'] ?? 'agent']);
    $editProjects = array_map('intval', (array)($_POST['projects'] ?? []));
}

layout_start('Team', 'users', $u);
?>
<div class="page-head"><h1>Team</h1></div>
<?php foreach ($errors as $er): ?><div class="alert error"><?= e($er) ?></div><?php endforeach; ?>

<div class="two-col">
  <div class="card">
    <div class="table-wrap">
    <table class="table">
      <thead><tr><th>Name</th><th>Role</th><th>Projects</th><th>Status</th><th></th></tr></thead>
      <tbody>
      <?php foreach ($users as $row):
          $active = $row['last_seen_at'] && strtotime($row['last_seen_at'] . ' UTC') >= time() - 120;
      ?>
        <tr>
          <td><strong><?= e($row['name']) ?></strong><br><small class="muted"><?= e($row['email']) ?></small></td>
          <td><span class="pill <?= $row['role'] === 'admin' ? 'primary' : '' ?>"><?= e($row['role']) ?></span></td>
          <td class="small"><?= $row['role'] === 'admin' ? '<span class="muted">All</span>' : e($row['project_names'] ?: '—') ?></td>
          <td class="small"><span class="status-dot <?= $active && !(int)$row['is_away'] ? 'on' : '' ?>"></span><?= $active ? ((int)$row['is_away'] ? 'Away' : 'Online') : 'Offline' ?></td>
          <td class="right nowrap">
            <a class="btn ghost sm" href="users.php?edit=<?= (int)$row['id'] ?>">Edit</a>
            <?php if ((int)$row['id'] !== (int)$u['id']): ?>
            <form method="post" class="inline" data-danger data-confirm-ok="Remove" data-confirm="Remove <?= e($row['name']) ?>? Their past replies stay in the chats.">
              <?= csrf_field() ?><input type="hidden" name="do" value="delete"><input type="hidden" name="id" value="<?= (int)$row['id'] ?>">
              <button class="btn ghost sm danger-text">Remove</button>
            </form>
            <?php endif; ?>
          </td>
        </tr>
      <?php endforeach; ?>
      </tbody>
    </table>
    </div>
  </div>

  <div class="card">
    <h2><?= $edit && !empty($edit['id']) ? 'Edit ' . e($edit['name']) : 'Add team member' ?></h2>
    <form method="post" class="stack">
      <?= csrf_field() ?>
      <input type="hidden" name="do" value="save">
      <input type="hidden" name="id" value="<?= (int)($edit['id'] ?? 0) ?>">
      <label>Display name <small class="muted">(shown to visitors on replies)</small><input name="name" required maxlength="100" value="<?= e($edit['name'] ?? '') ?>"></label>
      <label>Email<input type="email" name="email" required maxlength="190" value="<?= e($edit['email'] ?? '') ?>"></label>
      <label>Role
        <select name="role" data-role-select>
          <option value="agent" <?= ($edit['role'] ?? 'agent') === 'agent' ? 'selected' : '' ?>>Agent — sees ticked projects only</option>
          <option value="admin" <?= ($edit['role'] ?? '') === 'admin' ? 'selected' : '' ?>>Admin — everything</option>
        </select></label>
      <fieldset class="checks" data-role-projects>
        <legend>Projects this agent can see</legend>
        <?php foreach ($projects as $p): ?>
          <label class="check"><input type="checkbox" name="projects[]" value="<?= (int)$p['id'] ?>" <?= in_array((int)$p['id'], $editProjects, true) ? 'checked' : '' ?>> <?= e($p['name']) ?></label>
        <?php endforeach; ?>
        <?php if (!$projects): ?><p class="muted small">No projects yet.</p><?php endif; ?>
      </fieldset>
      <label><?= !empty($edit['id']) ? 'Reset password <small class="muted">(leave empty to keep)</small>' : 'Password <small class="muted">(10+ characters)</small>' ?>
        <input type="password" name="password" autocomplete="new-password" <?= empty($edit['id']) ? 'required minlength="10"' : '' ?>></label>
      <div class="row-gap">
        <button class="btn primary"><?= !empty($edit['id']) ? 'Save' : 'Add member' ?></button>
        <?php if (!empty($edit['id'])): ?><a class="btn ghost" href="users.php">Cancel</a><?php endif; ?>
      </div>
    </form>
  </div>
</div>
<?php layout_end(); ?>
