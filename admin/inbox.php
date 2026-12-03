<?php
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';
require __DIR__ . '/../includes/auth.php';
require __DIR__ . '/../includes/layout.php';

$u = require_login();
$ids = user_project_ids($u);
$projects = $ids ? q('SELECT id, name, brand_color FROM projects WHERE id IN (' . in_placeholders($ids) . ') ORDER BY name', $ids)->fetchAll() : [];
$pid = (int)($_GET['project'] ?? 0);
if ($pid && !can_access_project($u, $pid)) {
    $pid = 0;
}
layout_start('Inbox', 'inbox', $u, 'page-inbox');
?>
<div class="inbox" data-inbox data-project="<?= $pid ?>" data-conversation="<?= (int)($_GET['c'] ?? 0) ?>">
  <section class="conv-list">
    <div class="conv-tools">
      <select data-filter-project aria-label="Project">
        <option value="0">All my projects</option>
        <?php foreach ($projects as $p): ?>
          <option value="<?= (int)$p['id'] ?>" <?= $pid === (int)$p['id'] ? 'selected' : '' ?>><?= e($p['name']) ?></option>
        <?php endforeach; ?>
      </select>
      <div class="tabs" role="tablist">
        <button type="button" class="on" data-status="open">Open</button>
        <button type="button" data-status="closed">Closed</button>
        <button type="button" data-status="all">All</button>
      </div>
      <input type="search" placeholder="Search name or email" data-search aria-label="Search">
    </div>
    <div class="conv-items" data-conv-items><p class="muted pad">Loading…</p></div>
    <button type="button" class="btn ghost sm more" data-more hidden>Load more</button>
  </section>

  <section class="conv-view" data-conv-view>
    <div class="conv-empty"><p class="muted">Select a conversation.</p></div>
  </section>
</div>
<?php layout_end(); ?>
