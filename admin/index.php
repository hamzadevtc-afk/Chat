<?php
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';
require __DIR__ . '/../includes/auth.php';
require __DIR__ . '/../includes/layout.php';

$u = require_login();
$ids = user_project_ids($u);
$projects = $ids ? q('SELECT p.*,
        (SELECT COUNT(*) FROM conversations c WHERE c.project_id = p.id AND c.status = \'open\' AND c.deleted_at IS NULL) AS open_count,
        (SELECT COUNT(*) FROM conversations c WHERE c.project_id = p.id AND c.unread_for_agent > 0 AND c.deleted_at IS NULL) AS unread_count,
        (SELECT MAX(c.last_message_at) FROM conversations c WHERE c.project_id = p.id AND c.deleted_at IS NULL) AS last_activity
    FROM projects p WHERE p.id IN (' . in_placeholders($ids) . ') ORDER BY p.name', $ids)->fetchAll() : [];

layout_start('Projects', 'home', $u);
?>
<div class="page-head">
  <h1>Projects</h1>
  <?php if (is_admin($u)): ?><a class="btn primary" href="project.php">+ Add project</a><?php endif; ?>
</div>

<?php if (!$projects): ?>
  <div class="empty card">
    <h2>No projects yet</h2>
    <p class="muted"><?= is_admin($u) ? 'Add your first website to get its embed code.' : 'Ask an admin to give you access to a project.' ?></p>
  </div>
<?php endif; ?>

<div class="cards">
<?php foreach ($projects as $p):
    $ws = project_widget_settings($p);
    $bg = $ws['accent_color'] ? "linear-gradient(135deg,{$ws['brand_color']},{$ws['accent_color']})" : $ws['brand_color'];
?>
  <div class="card project-card <?= (int)$p['is_active'] ? '' : 'disabled' ?>">
    <div class="pc-stripe" style="background:<?= e($bg) ?>"></div>
    <div class="pc-body">
      <div class="pc-title">
        <h3><?= e($p['name']) ?></h3>
        <?php if (!(int)$p['is_active']): ?><span class="pill muted">Disabled</span><?php endif; ?>
        <span class="badge" data-badge-project="<?= (int)$p['id'] ?>" <?= (int)$p['unread_count'] ? '' : 'hidden' ?>><?= (int)$p['unread_count'] ?></span>
      </div>
      <p class="muted small"><?= $p['allowed_domains'] !== '' ? e(str_replace(',', ', ', $p['allowed_domains'])) : 'Any domain (testing)' ?></p>
      <div class="stats">
        <div><strong><?= (int)$p['open_count'] ?></strong><span>open chats</span></div>
        <div><strong><?= (int)$p['unread_count'] ?></strong><span>unread</span></div>
        <div><strong data-time="<?= e((string)iso($p['last_activity'])) ?>"><?= $p['last_activity'] ? '…' : '—' ?></strong><span>last activity</span></div>
      </div>
      <div class="pc-actions">
        <a class="btn primary sm" href="inbox.php?project=<?= (int)$p['id'] ?>">Open inbox</a>
        <?php if (is_admin($u)): ?><a class="btn ghost sm" href="project.php?id=<?= (int)$p['id'] ?>">Customise &amp; embed</a>
        <?= project_delete_form($p) ?><?php endif; ?>
      </div>
    </div>
  </div>
<?php endforeach; ?>
</div>
<?php layout_end(); ?>
