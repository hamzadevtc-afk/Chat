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
  <section class="conv-list" aria-label="Conversations">
    <div class="conv-tools">
      <select data-filter-project aria-label="Project">
        <option value="0">All my projects</option>
        <?php foreach ($projects as $p): ?>
          <option value="<?= (int)$p['id'] ?>" <?= $pid === (int)$p['id'] ? 'selected' : '' ?>><?= e($p['name']) ?></option>
        <?php endforeach; ?>
      </select>
      <div class="search-box"><?= icon('search') ?><input type="search" placeholder="Search name, email or #id" data-search aria-label="Search conversations"></div>
      <div class="tabs" role="tablist" aria-label="Filter">
        <button type="button" role="tab" class="on" aria-selected="true" data-status="open">Open</button>
        <button type="button" role="tab" aria-selected="false" data-status="mine">Mine</button>
        <button type="button" role="tab" aria-selected="false" data-status="unassigned">Unassigned</button>
        <button type="button" role="tab" aria-selected="false" data-status="closed">Closed</button>
        <button type="button" role="tab" aria-selected="false" data-status="all">All</button>
        <?php if (is_admin($u)): ?><button type="button" role="tab" aria-selected="false" data-status="trash" title="Deleted conversations"><?= icon('trash') ?>Trash</button><?php endif; ?>
      </div>
      <div class="list-actions">
        <button type="button" class="btn ghost sm" data-select-mode aria-pressed="false"><?= icon('select') ?><span>Select</span></button>
        <?php if (is_admin($u)): ?><button type="button" class="btn ghost sm danger-text" data-empty-trash hidden><?= icon('trash') ?><span>Empty Trash</span></button><?php endif; ?>
      </div>
    </div>
    <div class="bulk-bar" data-bulk-bar role="toolbar" aria-label="Selected conversations" hidden>
      <label class="check select-all"><input type="checkbox" data-select-all><span data-bulk-count>0 selected</span></label>
      <div class="bulk-actions">
        <button type="button" class="btn ghost sm" data-bulk="export" disabled><?= icon('download') ?><span>Export</span></button>
        <?php if (is_admin($u)): ?>
          <button type="button" class="btn ghost sm danger-text" data-bulk="trash" disabled><?= icon('trash') ?><span>Move to Trash</span></button>
          <button type="button" class="btn ghost sm" data-bulk="restore" disabled hidden><?= icon('restore') ?><span>Restore</span></button>
          <button type="button" class="btn ghost sm danger-text" data-bulk="purge" disabled hidden><?= icon('trash') ?><span>Delete forever</span></button>
        <?php endif; ?>
        <button type="button" class="btn ghost sm" data-bulk-cancel>Done</button>
      </div>
    </div>
    <div class="conv-items" data-conv-items aria-busy="true">
      <div class="skeleton"><i style="width:55%"></i><i style="width:85%"></i></div>
      <div class="skeleton"><i style="width:40%"></i><i style="width:75%"></i></div>
      <div class="skeleton"><i style="width:60%"></i><i style="width:80%"></i></div>
    </div>
    <button type="button" class="btn ghost sm more" data-more hidden>Load more</button>
  </section>

  <section class="conv-view" data-conv-view aria-label="Conversation">
    <div class="conv-empty"><?= icon('message') ?><p>Select a conversation to read and reply.</p></div>
  </section>
</div>
<?php layout_end(); ?>
