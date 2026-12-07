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
    if (($_POST['do'] ?? '') === 'security') {
        // Secret fields left blank keep their saved value (they are never shown back).
        $site = trim((string)($_POST['turnstile_site_key'] ?? ''));
        $secret = trim((string)($_POST['turnstile_secret'] ?? ''));
        $key = trim((string)($_POST['ipapi_key'] ?? ''));
        if (!empty($_POST['turnstile_off'])) {
            $site = $secret = '';
        } elseif ($secret === '') {
            $secret = setting('turnstile_secret');
        }
        if ($site !== '' && !preg_match('/^[A-Za-z0-9_-]{10,100}$/', $site)) {
            flash('That Cloudflare site key doesn\'t look right.', 'error');
            redirect('settings.php#security');
        }
        if (($site === '') !== ($secret === '')) {
            flash('Cloudflare needs both the site key and the secret key.', 'error');
            redirect('settings.php#security');
        }
        set_setting('turnstile_site_key', $site);
        set_setting('turnstile_secret', mb_substr($secret, 0, 200));
        set_setting('ip_lookup', !empty($_POST['ip_lookup']) ? '1' : '0');
        if (!empty($_POST['ipapi_key_clear'])) {
            set_setting('ipapi_key', '');
        } elseif ($key !== '') {
            set_setting('ipapi_key', mb_substr($key, 0, 200));
            q('DELETE FROM ip_cache'); // look addresses up again with the full VPN / proxy details
        }
        audit($u, 'security', 'settings', ($site ? 'Cloudflare check on' : 'Cloudflare check off') . ', location lookup ' . (!empty($_POST['ip_lookup']) ? 'on' : 'off'));
        flash('Visitor security saved.');
        redirect('settings.php#security');
    }
    if (($_POST['do'] ?? '') === 'unblock') {
        $id = (int)($_POST['id'] ?? 0);
        $b = q('SELECT * FROM blocklist WHERE id = ?', [$id])->fetch();
        if ($b) {
            q('DELETE FROM blocklist WHERE id = ?', [$id]);
            audit($u, 'unblock', $b['kind'] . ':' . $b['value']);
            flash('Unblocked ' . $b['value'] . '.');
        }
        redirect('settings.php#blocked');
    }
    if (($_POST['do'] ?? '') === 'block') {
        $kind = (string)($_POST['kind'] ?? '');
        $value = trim((string)($_POST['value'] ?? ''));
        $ok = ($kind === 'ip' && filter_var($value, FILTER_VALIDATE_IP)) || ($kind === 'email' && filter_var($value, FILTER_VALIDATE_EMAIL));
        if (!$ok) {
            flash($kind === 'ip' ? 'Enter a valid IP address.' : 'Enter a valid email address.', 'error');
        } elseif (block_add($kind, $value, $u, clean_line($_POST['reason'] ?? '', 255))) {
            flash('Blocked ' . $value . '.');
        }
        redirect('settings.php#blocked');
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
$blocked = q('SELECT * FROM blocklist ORDER BY id DESC LIMIT 500')->fetchAll();
$cfOn = turnstile_site_key() !== '' && setting('turnstile_secret') !== '';
$ipKey = setting('ipapi_key') !== '';
$auditLabels = ['block' => 'blocked', 'unblock' => 'unblocked', 'security' => 'changed visitor security:', 'delete' => 'moved to Trash', 'restore' => 'restored', 'purge' => 'permanently deleted', 'purge_expired' => 'auto-deleted (retention)',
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

<div class="card narrow" id="security">
  <h2>Visitor security</h2>
  <p class="muted small">Every chat box already refuses robots that skip the page, fill in the hidden trap field or start chatting within 3 seconds. The options below add more checks.</p>
  <form method="post" class="stack" autocomplete="off">
    <?= csrf_field() ?><input type="hidden" name="do" value="security">
    <h3 class="sub">Invisible bot check (Cloudflare Turnstile) — <?= $cfOn ? '<span class="ok-text">on</span>' : '<span class="muted">off</span>' ?></h3>
    <p class="muted small">Free. At <a href="https://dash.cloudflare.com/?to=/:account/turnstile" target="_blank" rel="noopener">dash.cloudflare.com → Turnstile</a> add a widget for your websites (mode <em>Invisible</em> or <em>Managed</em>) and paste both keys here. Real people normally see nothing; robots can't start a chat.</p>
    <label>Site key<input name="turnstile_site_key" value="<?= e(turnstile_site_key()) ?>" placeholder="0x4AAAAAA…" spellcheck="false"></label>
    <label>Secret key<input name="turnstile_secret" type="password" value="" placeholder="<?= $cfOn ? 'Saved — leave blank to keep' : '0x4AAAAAA…' ?>" spellcheck="false"></label>
    <?php if ($cfOn): ?><label class="check"><input type="checkbox" name="turnstile_off" value="1"> Turn the Cloudflare check off</label><?php endif; ?>

    <h3 class="sub">Location, internet provider and VPN</h3>
    <label class="check"><input type="checkbox" name="ip_lookup" value="1" <?= ip_lookup_enabled() ? 'checked' : '' ?>> Look up each chatting visitor's IP address (country, city, provider) with ipapi.is</label>
    <p class="muted small">Without a key you get location and provider, and VPN use is guessed. A free key from <a href="https://ipapi.is/" target="_blank" rel="noopener">ipapi.is</a> (1,000 look-ups a day) adds exact VPN, proxy, Tor, data-centre and abuse flags. <?= $ipKey ? '<strong>A key is saved.</strong>' : '' ?></p>
    <label>ipapi.is API key<input name="ipapi_key" type="password" value="" placeholder="<?= $ipKey ? 'Saved — leave blank to keep' : 'optional' ?>" spellcheck="false"></label>
    <?php if ($ipKey): ?><label class="check"><input type="checkbox" name="ipapi_key_clear" value="1"> Remove the saved key</label><?php endif; ?>
    <p class="muted small">Privacy: visitors' IP addresses are sent to ipapi.is, and the pages a visitor read are stored only once they start a chat. Mention both in your privacy policy.</p>
    <div class="row-gap"><button class="btn primary">Save</button></div>
  </form>
</div>

<div class="card narrow" id="blocked">
  <h2>Blocked visitors</h2>
  <p class="muted small">A blocked IP address doesn't see the chat box at all; a blocked email can't chat. Agents block from the visitor panel in a chat.</p>
  <form method="post" class="inline-form block-add">
    <?= csrf_field() ?><input type="hidden" name="do" value="block">
    <select name="kind"><option value="ip">IP address</option><option value="email">Email</option></select>
    <input name="value" placeholder="203.0.113.7 or name@example.com" required>
    <button class="btn sm">Block</button>
  </form>
  <?php if (!$blocked): ?><p class="muted small">No one is blocked.</p><?php endif; ?>
  <ul class="audit">
    <?php foreach ($blocked as $b): ?>
      <li><time data-fulltime="<?= e((string)iso($b['created_at'])) ?>"><?= e($b['created_at']) ?> UTC</time>
        <span style="flex:1"><strong><?= e($b['value']) ?></strong> <span class="muted"><?= $b['kind'] === 'ip' ? 'IP' : 'email' ?> · by <?= e($b['created_by_name'] ?? 'System') ?><?= $b['reason'] ? ' — ' . e($b['reason']) : '' ?></span></span>
        <form method="post" class="inline-form"><?= csrf_field() ?><input type="hidden" name="do" value="unblock"><input type="hidden" name="id" value="<?= (int)$b['id'] ?>"><button class="btn ghost sm">Unblock</button></form></li>
    <?php endforeach; ?>
  </ul>
</div>

<div class="card narrow">
  <h2>Audit log</h2>
  <p class="muted small">Deletions, restores, blocks and permanent removals, newest first. Kept even after a conversation is purged.</p>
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
