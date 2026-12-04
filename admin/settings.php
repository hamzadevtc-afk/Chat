<?php
/** Dashboard branding: name, logo and colours (admin only). */
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';
require __DIR__ . '/../includes/auth.php';
require __DIR__ . '/../includes/layout.php';

$u = require_admin();
$defaults = app_setting_defaults();
$labels = [
    'app_name'      => 'Dashboard name',
    'logo_url'      => 'Logo URL (optional)',
    'primary_color' => 'Primary colour',
    'accent_color'  => 'Gradient colour',
    'success_color' => 'Online / success colour',
    'danger_color'  => 'Danger colour',
    'sidebar_bg'    => 'Sidebar background',
];

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    verify_csrf_form();
    if (($_POST['do'] ?? '') === 'retention') {
        $days = (int)($_POST['trash_retention_days'] ?? TRASH_RETENTION_DEFAULT);
        $days = in_array($days, [0, 7, 30, 90, 365], true) ? $days : TRASH_RETENTION_DEFAULT;
        q("INSERT INTO settings (name, value) VALUES ('trash_retention_days', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [(string)$days]);
        audit($u, 'retention', 'settings', $days ? "$days days" : 'forever');
        flash('Retention saved.');
        redirect('settings.php#retention');
    }
    if (($_POST['do'] ?? '') === 'reset') {
        // Only the branding keys: other rows (schema version, retention) must survive.
        $keys = array_values(array_diff(array_keys($defaults), ['app_name']));
        q('DELETE FROM settings WHERE name IN (' . in_placeholders($keys) . ')', $keys);
        flash('Colours reset to defaults.');
        redirect('settings.php');
    }
    foreach ($defaults as $k => $def) {
        $v = trim((string)($_POST[$k] ?? ''));
        if (str_ends_with($k, '_color') || $k === 'sidebar_bg') {
            $v = valid_color($v) ? strtoupper($v) : $def;
        } elseif ($k === 'logo_url') {
            $v = ($v === '' || (preg_match('~^https?://~i', $v) && filter_var($v, FILTER_VALIDATE_URL))) ? mb_substr($v, 0, 500) : '';
        } else {
            $v = clean_line($v, 60) ?: $def;
        }
        q('INSERT INTO settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [$k, $v]);
    }
    flash('Settings saved.');
    redirect('settings.php');
}

$s = app_settings();
$retention = trash_retention_days();
$inTrash = (int)q('SELECT COUNT(*) FROM conversations WHERE deleted_at IS NOT NULL')->fetchColumn();
$auditRows = q('SELECT * FROM audit_log ORDER BY id DESC LIMIT 30')->fetchAll();
$auditLabels = ['delete' => 'moved to Trash', 'restore' => 'restored', 'purge' => 'permanently deleted', 'purge_expired' => 'auto-deleted (retention)',
    'retention' => 'changed Trash retention to', 'delete_project' => 'deleted project'];
layout_start('Settings', 'settings', $u);
?>
<div class="page-head"><h1>Dashboard settings</h1></div>
<div class="card narrow">
  <p class="muted small">Brand the dashboard itself. Each website's chat box is customised per project under <a href="index.php">Projects</a>.</p>
  <form method="post" class="stack" id="settingsForm">
    <?= csrf_field() ?>
    <?php foreach ($labels as $k => $label): ?>
      <?php if (str_ends_with($k, '_color') || $k === 'sidebar_bg'): ?>
        <div class="field"><label for="s_<?= $k ?>"><?= e($label) ?></label>
          <div class="color-row"><input type="color" data-color-for="s_<?= $k ?>" value="<?= e($s[$k]) ?>">
          <input type="text" id="s_<?= $k ?>" name="<?= $k ?>" value="<?= e($s[$k]) ?>" maxlength="7" data-app-var="<?= e(['primary_color' => '--primary', 'accent_color' => '--accent', 'success_color' => '--success', 'danger_color' => '--danger', 'sidebar_bg' => '--sidebar'][$k]) ?>"></div></div>
      <?php else: ?>
        <label><?= e($label) ?><input name="<?= $k ?>" value="<?= e($s[$k]) ?>" <?= $k === 'logo_url' ? 'type="url" placeholder="https://…"' : 'maxlength="60" required' ?>></label>
      <?php endif; ?>
    <?php endforeach; ?>
    <div class="row-gap"><button class="btn primary">Save</button></div>
  </form>
  <form method="post" class="inline-form" data-confirm="Reset dashboard colours and logo to the defaults?">
    <?= csrf_field() ?><input type="hidden" name="do" value="reset">
    <button class="btn ghost sm">Reset to defaults</button>
  </form>
</div>

<div class="card narrow" id="retention">
  <h2>Deleted conversations</h2>
  <p class="muted small">Deleting a conversation moves it to the inbox <strong>Trash</strong>; admins can restore it. After the period below it is removed for good. Currently in Trash: <strong><?= $inTrash ?></strong>.</p>
  <form method="post" class="inline-form">
    <?= csrf_field() ?><input type="hidden" name="do" value="retention">
    <label class="field-row" style="flex:1">Keep in Trash for
      <select name="trash_retention_days">
        <?php foreach ([7 => '7 days', 30 => '30 days', 90 => '90 days', 365 => '1 year', 0 => 'Forever (never auto-delete)'] as $d => $l): ?>
          <option value="<?= $d ?>" <?= $retention === $d ? 'selected' : '' ?>><?= $l ?></option>
        <?php endforeach; ?>
      </select></label>
    <button class="btn primary sm">Save</button>
  </form>
</div>

<div class="card narrow">
  <h2>Audit log</h2>
  <p class="muted small">Deletions, restores and permanent removals, newest first. Kept even after a conversation is purged.</p>
  <?php if (!$auditRows): ?><p class="muted small">Nothing yet.</p><?php endif; ?>
  <ul class="audit">
    <?php foreach ($auditRows as $a): ?>
      <li><time data-fulltime="<?= e((string)iso($a['created_at'])) ?>"><?= e($a['created_at']) ?> UTC</time>
        <span><strong><?= e($a['actor_name'] ?? 'System') ?></strong> <?= e($auditLabels[$a['action']] ?? $a['action']) ?>
          <?= e($a['target']) ?><?= $a['detail'] ? ' <span class="muted">— ' . e($a['detail']) . '</span>' : '' ?></span></li>
    <?php endforeach; ?>
  </ul>
</div>
<?php layout_end(); ?>
