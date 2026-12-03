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
    if (($_POST['do'] ?? '') === 'reset') {
        q('DELETE FROM settings WHERE name <> ?', ['app_name']);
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
<?php layout_end(); ?>
