<?php
declare(strict_types=1);

/** Projects for the sidebar, with unread counts. */
function sidebar_projects(array $u): array
{
    $ids = user_project_ids($u);
    if (!$ids) {
        return [];
    }
    return q('SELECT p.id, p.name, p.brand_color, p.is_active,
                     (SELECT COUNT(*) FROM conversations c WHERE c.project_id = p.id AND c.unread_for_agent > 0) AS unread
              FROM projects p WHERE p.id IN (' . in_placeholders($ids) . ') ORDER BY p.name', $ids)->fetchAll();
}

/** CSS variables for the dashboard theme (admin → Settings). */
function app_theme_css(): string
{
    $s = app_settings();
    $c = fn($k) => valid_color($s[$k]) ? $s[$k] : app_setting_defaults()[$k];
    return ':root{--primary:' . $c('primary_color') . ';--accent:' . $c('accent_color') . ';--success:' . $c('success_color')
        . ';--danger:' . $c('danger_color') . ';--sidebar:' . $c('sidebar_bg') . '}';
}

function layout_start(string $title, string $active, array $u, string $bodyClass = ''): void
{
    $app = app_setting('app_name');
    $logo = app_setting('logo_url');
    $projects = sidebar_projects($u);
    $flash = flash();
    $nav = [
        ['index.php', 'home', 'Projects'],
        ['inbox.php', 'inbox', 'Inbox'],
    ];
    if (is_admin($u)) {
        $nav[] = ['users.php', 'users', 'Team'];
        $nav[] = ['settings.php', 'settings', 'Settings'];
    }
    $nav[] = ['account.php', 'account', 'My account'];
    ?><!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta name="csrf-token" content="<?= e(csrf_token()) ?>">
<title><?= e($title) ?> — <?= e($app) ?></title>
<link rel="stylesheet" href="assets/admin.css?v=<?= APP_VERSION ?>">
<style><?= app_theme_css() ?></style>
</head>
<body class="<?= e($bodyClass) ?>" data-page="<?= e($active) ?>" data-title="<?= e($title . ' — ' . $app) ?>" data-admin="<?= is_admin($u) ? '1' : '0' ?>">
<header class="topbar">
  <button class="icon-btn menu-btn" type="button" aria-label="Menu" data-toggle-sidebar>☰</button>
  <a class="brand" href="index.php">
    <?php if ($logo): ?><img src="<?= e($logo) ?>" alt=""><?php else: ?><span class="brand-mark">●●●</span><?php endif; ?>
    <span><?= e($app) ?></span>
  </a>
  <div class="topbar-right">
    <button type="button" class="status-toggle <?= (int)$u['is_away'] ? 'is-away' : 'is-online' ?>" data-away-toggle aria-pressed="<?= (int)$u['is_away'] ? 'true' : 'false' ?>">
      <span class="dot"></span><span class="label"><?= (int)$u['is_away'] ? 'Away' : 'Online' ?></span>
    </button>
    <button type="button" class="icon-btn" data-mute-toggle aria-label="Mute sound" title="Sound on/off">🔔</button>
    <span class="who"><?= e($u['name']) ?> <small><?= e($u['role']) ?></small></span>
    <a class="btn ghost sm" href="logout.php">Log out</a>
  </div>
</header>
<div class="shell">
  <aside class="sidebar">
    <nav class="nav">
      <?php foreach ($nav as [$href, $key, $label]): ?>
        <a href="<?= $href ?>" class="<?= $active === $key ? 'active' : '' ?>"><?= e($label) ?><?php if ($key === 'inbox'): ?><span class="badge" data-badge-total hidden></span><?php endif; ?></a>
      <?php endforeach; ?>
    </nav>
    <div class="side-title">Inboxes</div>
    <nav class="nav projects">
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
  </aside>
  <main class="main">
    <?php if ($flash): ?><div class="alert <?= e($flash['type']) ?>"><?= e($flash['msg']) ?></div><?php endif; ?>
<?php
}

function layout_end(array $scripts = []): void
{
    ?>
  </main>
</div>
<?php foreach ($scripts as $s): ?><script><?= $s ?></script><?php endforeach; ?>
<script src="assets/admin.js?v=<?= APP_VERSION ?>"></script>
</body></html>
<?php
}
