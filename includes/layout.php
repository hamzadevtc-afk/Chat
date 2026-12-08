<?php
declare(strict_types=1);
require_once __DIR__ . '/icons.php';

/** Projects for the sidebar, with unread counts. */
function sidebar_projects(array $u): array
{
    $ids = user_project_ids($u);
    if (!$ids) {
        return [];
    }
    return q('SELECT p.id, p.name, p.brand_color, p.is_active,
                     (SELECT COUNT(*) FROM conversations c WHERE c.project_id = p.id AND c.unread_for_agent > 0 AND c.deleted_at IS NULL) AS unread
              FROM projects p WHERE p.id IN (' . in_placeholders($ids) . ') ORDER BY p.name', $ids)->fetchAll();
}

/**
 * Tags that make the dashboard installable as a phone app ("Add to Home Screen"):
 * its own icon and name, full screen, and (iPhone, iOS 16.4+) push notifications.
 */
function app_head_tags(): string
{
    $name = e(app_setting('app_name') ?: 'Live Chat');
    return '<link rel="manifest" href="manifest.php?v=' . APP_VERSION . '">'
        . '<link rel="apple-touch-icon" href="assets/icons/apple-touch-icon.png">'
        . '<link rel="icon" type="image/png" sizes="192x192" href="assets/icons/icon-192.png">'
        . '<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">'
        . '<meta name="apple-mobile-web-app-title" content="' . $name . '">'
        . '<meta name="apple-mobile-web-app-status-bar-style" content="default">';
}

/** CSS variables for the dashboard theme (admin → Settings). */
function app_theme_css(): string
{
    $s = app_settings();
    $c = fn($k) => valid_color($s[$k]) ? $s[$k] : app_setting_defaults()[$k];
    return ':root{--primary:' . $c('primary_color') . ';--accent:' . $c('accent_color') . ';--success:' . $c('success_color')
        . ';--danger:' . $c('danger_color') . ';--sidebar:' . $c('sidebar_bg') . '}';
}

function initials(string $name): string
{
    $parts = preg_split('/\s+/', trim($name)) ?: [];
    $out = '';
    foreach (array_slice($parts, 0, 2) as $p) {
        $out .= mb_strtoupper(mb_substr($p, 0, 1));
    }
    return $out ?: '?';
}

function layout_start(string $title, string $active, array $u, string $bodyClass = ''): void
{
    $app = app_setting('app_name');
    $logo = app_setting('logo_url');
    $projects = sidebar_projects($u);
    $flash = flash();
    $nav = [
        ['index.php', 'home', 'Projects', 'grid'],
        ['inbox.php', 'inbox', 'Inbox', 'inbox'],
        ['visitors.php', 'visitors', 'Live visitors', 'radar'],
        ['leads.php', 'leads', 'Leads', 'sheet'],
    ];
    if (is_admin($u)) {
        $nav[] = ['users.php', 'users', 'Team', 'users'];
        $nav[] = ['settings.php', 'settings', 'Settings', 'settings'];
    }
    $nav[] = ['account.php', 'account', 'My account', 'user'];
    $away = (int)$u['is_away'] === 1;
    $boot = [
        'user'  => ['id' => (int)$u['id'], 'name' => $u['name'], 'role' => $u['role']],
        'prefs' => user_prefs($u),
    ];
    ?><!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<meta name="csrf-token" content="<?= e(csrf_token()) ?>">
<meta name="theme-color" content="<?= e(valid_color(app_setting('primary_color')) ? app_setting('primary_color') : '#6A36AE') ?>">
<title><?= e($title) ?> — <?= e($app) ?></title>
<?= app_head_tags() ?>
<link rel="stylesheet" href="assets/admin.css?v=<?= APP_VERSION ?>">
<style><?= app_theme_css() ?></style>
</head>
<body class="<?= e($bodyClass) ?>" data-page="<?= e($active) ?>" data-title="<?= e($title . ' — ' . $app) ?>" data-admin="<?= is_admin($u) ? '1' : '0' ?>">
<?= icon_sprite() ?>
<script nonce="<?= csp_nonce() ?>">window.LC_BOOT=<?= json_encode($boot, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) ?>;</script>
<a class="skip" href="#main">Skip to content</a>
<header class="topbar">
  <button class="icon-btn menu-btn" type="button" aria-label="Open menu" aria-expanded="false" data-toggle-sidebar><?= icon('menu') ?></button>
  <a class="brand" href="index.php">
    <?php if ($logo): ?><img src="<?= e($logo) ?>" alt=""><?php else: ?><span class="brand-mark"><?= icon('message') ?></span><?php endif; ?>
    <span class="brand-name"><?= e($app) ?></span>
  </a>
  <div class="conn" data-conn hidden role="status"><?= icon('wifi-off') ?><span>Reconnecting…</span></div>
  <div class="topbar-right">
    <button type="button" class="status-toggle <?= $away ? 'is-away' : 'is-online' ?>" data-away-toggle aria-pressed="<?= $away ? 'true' : 'false' ?>" title="Your availability for visitors">
      <span class="dot"></span><span class="label"><?= $away ? 'Away' : 'Online' ?></span>
    </button>
    <div class="pop-wrap">
      <button type="button" class="icon-btn" data-notif-toggle aria-haspopup="dialog" aria-expanded="false" aria-label="Notification settings" title="Notification settings">
        <span data-notif-icon><?= icon('bell') ?></span>
      </button>
      <div class="popover notif-pop" data-notif-pop hidden role="dialog" aria-label="Notification settings">
        <h3>Notifications</h3>
        <label class="switch-row"><span><strong>Sound</strong><small>Play a sound for new visitor messages</small></span>
          <input type="checkbox" role="switch" data-pref="sound"></label>
        <div class="vol-row"><?= icon('volume') ?><input type="range" min="0" max="100" step="5" data-pref="volume" aria-label="Volume"><span data-vol-out>70%</span></div>
        <label class="field-row">Tone
          <select data-pref="tone"><option value="chime">Chime</option><option value="soft">Soft</option><option value="pop">Pop</option></select></label>
        <label class="switch-row"><span><strong>Keep ringing until read</strong><small>Repeat the sound every 30 s until you open the chat (up to 10 min)</small></span>
          <input type="checkbox" role="switch" data-pref="repeat"></label>
        <button type="button" class="btn ghost sm" data-test-sound><?= icon('volume') ?>Test sound</button>
        <hr>
        <label class="switch-row"><span><strong>Desktop alerts</strong><small data-desktop-state>When this tab is in the background</small></span>
          <input type="checkbox" role="switch" data-pref="desktop"></label>
        <button type="button" class="btn ghost sm" data-ask-permission hidden>Allow browser notifications</button>
        <div class="push-row" data-push-row hidden>
          <span><strong>Lock-screen notifications</strong><small data-push-state>On this device, even when the app is closed</small></span>
          <div class="push-actions">
            <button type="button" class="btn primary sm" data-push-on hidden><?= icon('bell') ?>Turn on</button>
            <button type="button" class="btn ghost sm" data-push-test hidden>Send test</button>
            <button type="button" class="btn ghost sm" data-push-off hidden>Turn off</button>
          </div>
        </div>
        <label class="switch-row"><span><strong>Only my chats</strong><small>Alert only for chats assigned to me or unassigned</small></span>
          <input type="checkbox" role="switch" data-pref="only_mine"></label>
        <p class="muted xs">Saved to your account, so it applies on every device.</p>
      </div>
    </div>
    <div class="pop-wrap">
      <button type="button" class="avatar-btn" data-user-toggle aria-haspopup="menu" aria-expanded="false" aria-label="Account menu">
        <span class="avatar"><?= e(initials($u['name'])) ?></span><span class="who"><?= e($u['name']) ?></span><?= icon('chevron', 'sm') ?>
      </button>
      <div class="popover user-pop" data-user-pop hidden role="menu">
        <div class="user-head"><strong><?= e($u['name']) ?></strong><small class="muted"><?= e($u['email']) ?> · <?= e($u['role']) ?></small></div>
        <a href="account.php" role="menuitem"><?= icon('user') ?>My account</a>
        <form method="post" action="logout.php"><?= csrf_field() ?><button type="submit" role="menuitem"><?= icon('logout') ?>Log out</button></form>
      </div>
    </div>
  </div>
</header>
<div class="sound-unlock" data-sound-unlock hidden role="status">
  <?= icon('volume') ?><span>Your browser blocked alert sounds until you interact with the page.</span>
  <button type="button" class="btn sm primary" data-unlock-sound>Enable sound</button>
</div>
<div class="push-card" data-push-card hidden role="dialog" aria-labelledby="pushCardTitle">
  <span class="push-card-icon"><?= icon('bell') ?></span>
  <div class="push-card-text">
    <strong id="pushCardTitle" data-push-card-title>Get notified of new chats</strong>
    <span data-push-card-body>Your phone rings for every new visitor message, even when the screen is locked.</span>
  </div>
  <div class="push-card-actions">
    <button type="button" class="btn primary" data-push-on>Turn on notifications</button>
    <button type="button" class="btn ghost" data-push-later>Not now</button>
  </div>
</div>
<div class="shell">
  <aside class="sidebar" id="sidebar">
    <nav class="nav" aria-label="Main">
      <?php foreach ($nav as [$href, $key, $label, $ic]): ?>
        <a href="<?= $href ?>" class="<?= $active === $key ? 'active' : '' ?>" <?= $active === $key ? 'aria-current="page"' : '' ?>><?= icon($ic) ?><span><?= e($label) ?></span><?php if ($key === 'inbox'): ?><span class="badge" data-badge-total hidden></span><?php endif; ?></a>
      <?php endforeach; ?>
    </nav>
    <div class="side-title">Inboxes</div>
    <nav class="nav projects" aria-label="Project inboxes">
      <?php foreach ($projects as $p): ?>
        <a href="inbox.php?project=<?= (int)$p['id'] ?>" class="<?= ($active === 'inbox' && (int)($_GET['project'] ?? 0) === (int)$p['id']) ? 'active' : '' ?>">
          <span class="swatch" style="background:<?= e($p['brand_color']) ?>"></span>
          <span class="pname"><?= e($p['name']) ?></span>
          <?php if (!(int)$p['is_active']): ?><small class="muted">off</small><?php endif; ?>
          <span class="badge" data-badge-project="<?= (int)$p['id'] ?>" <?= (int)$p['unread'] ? '' : 'hidden' ?>><?= (int)$p['unread'] ?></span>
        </a>
      <?php endforeach; ?>
      <?php if (!$projects): ?><p class="muted small pad">No projects yet.</p><?php endif; ?>
    </nav>
    <div class="side-foot">
      <form method="post" action="logout.php"><?= csrf_field() ?><button type="submit" class="side-logout"><?= icon('logout') ?><span>Log out</span></button></form>
    </div>
  </aside>
  <div class="scrim" data-scrim hidden></div>
  <main class="main" id="main" tabindex="-1">
    <?php if ($flash): ?><div class="alert <?= e($flash['type']) ?>" role="status"><?= e($flash['msg']) ?></div><?php endif; ?>
<?php
}

function layout_end(array $scripts = []): void
{
    ?>
  </main>
</div>
<div class="toasts" data-toasts aria-live="polite" aria-atomic="false"></div>
<dialog class="modal" data-modal aria-labelledby="modalTitle">
  <form method="dialog" class="modal-box">
    <div class="modal-icon" data-modal-icon><?= icon('alert') ?></div>
    <h2 id="modalTitle" data-modal-title></h2>
    <p data-modal-body class="muted"></p>
    <fieldset class="choices" data-modal-choices hidden><legend class="sr-only" data-modal-choices-legend></legend></fieldset>
    <label data-modal-type hidden><span data-modal-type-label></span><input autocomplete="off" spellcheck="false" data-modal-input></label>
    <div class="modal-actions">
      <button value="cancel" class="btn ghost" data-modal-cancel>Cancel</button>
      <button value="ok" class="btn primary" data-modal-ok>OK</button>
    </div>
  </form>
</dialog>
<?php foreach ($scripts as $s): ?><script nonce="<?= csp_nonce() ?>"><?= $s ?></script><?php endforeach; ?>
<script src="assets/admin.js?v=<?= APP_VERSION ?>"></script>
</body></html>
<?php
}
