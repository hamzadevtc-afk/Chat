<?php
/**
 * Leads: everyone who left their details in one project's chat box (the form before the chat,
 * or name / email given later), as a sheet you can search, filter by date and download.
 *   GET project=<id>  q=<search>  from=YYYY-MM-DD  to=YYYY-MM-DD  p=<page>  format=csv
 * Leads have their own table (includes/leads.php): they stay when their chat is moved to the
 * Trash or deleted forever.
 */
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';
require __DIR__ . '/../includes/auth.php';
require __DIR__ . '/../includes/layout.php';

const LEADS_PAGE = 50;

$u = require_login();
$ids = user_project_ids($u);
$projects = $ids ? q('SELECT id, name, brand_color, theme_json FROM projects WHERE id IN (' . in_placeholders($ids) . ') ORDER BY name', $ids)->fetchAll() : [];
$byId = array_column($projects, null, 'id');
// The project picked, else the one looked at last time, else the first.
$pid = (int)($_GET['project'] ?? ($_COOKIE['lc_leads_project'] ?? 0));
if (!isset($byId[$pid])) {
    $pid = $projects ? (int)$projects[0]['id'] : 0;
}
if ($pid && ($_GET['format'] ?? '') !== 'csv') {
    setcookie('lc_leads_project', (string)$pid, ['expires' => time() + 31536000, 'path' => '/', 'secure' => !empty($_SERVER['HTTPS']), 'httponly' => true, 'samesite' => 'Lax']);
}
$project = $byId[$pid] ?? null;
$settings = $project ? project_widget_settings($project) : [];
try {
    $tz = new DateTimeZone(($settings['hours_tz'] ?? '') ?: 'UTC');
} catch (Throwable $e) {
    $tz = new DateTimeZone('UTC');
}
$practiceLabel = ($settings['prechat_practice_label'] ?? '') ?: 'Practice name';

$search = trim((string)($_GET['q'] ?? ''));
$from = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)($_GET['from'] ?? '')) ? (string)$_GET['from'] : '';
$to = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)($_GET['to'] ?? '')) ? (string)$_GET['to'] : '';
$csv = ($_GET['format'] ?? '') === 'csv';
$page = max(1, (int)($_GET['p'] ?? 1));

$where = ['l.project_id = ?'];
$args = [$pid];
if ($search !== '') {
    $where[] = '(l.name LIKE ? OR l.email LIKE ? OR l.phone LIKE ? OR l.practice LIKE ? OR l.topic LIKE ?)';
    $like = '%' . addcslashes($search, '%_\\') . '%';
    array_push($args, $like, $like, $like, $like, $like);
}
// Dates are days in the project's time zone.
$utc = fn(string $d, string $t) => (new DateTime($d . ' ' . $t, $tz))->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d H:i:s');
if ($from !== '') {
    $where[] = 'l.created_at >= ?';
    $args[] = $utc($from, '00:00:00');
}
if ($to !== '') {
    $where[] = 'l.created_at <= ?';
    $args[] = $utc($to, '23:59:59');
}
$sqlWhere = implode(' AND ', $where);
$total = $pid ? (int)q("SELECT COUNT(*) FROM leads l WHERE $sqlWhere", $args)->fetchColumn() : 0;
$limit = $csv ? 20000 : LEADS_PAGE;
$offset = $csv ? 0 : ($page - 1) * LEADS_PAGE;
// The chat, while it still exists: 'open' / 'closed', 'trash' when it is in the Trash, 'deleted' once it is gone.
$rows = $pid ? q("SELECT l.*, c.id AS conv_id, c.status AS conv_status, c.deleted_at, au.name AS assigned_name
                  FROM leads l
                  LEFT JOIN conversations c ON c.id = l.conversation_id
                  LEFT JOIN users au ON au.id = c.assigned_user_id
                  WHERE $sqlWhere ORDER BY l.created_at DESC, l.id DESC LIMIT $limit OFFSET $offset", $args)->fetchAll() : [];
$chatState = fn(array $r): string => !$r['conv_id'] ? 'deleted' : ($r['deleted_at'] !== null ? 'trash' : (string)$r['conv_status']);
$chatText = fn(array $r): string => ['open' => 'Open', 'closed' => 'Closed', 'trash' => 'In Trash', 'deleted' => 'Chat deleted'][$chatState($r)] ?? '';

$when = fn(string $t) => (new DateTime($t, new DateTimeZone('UTC')))->setTimezone($tz)->format('Y-m-d H:i');
$pagePath = function (?string $u): string {
    if (!$u) {
        return '';
    }
    $p = (string)parse_url($u, PHP_URL_PATH);
    $q = (string)parse_url($u, PHP_URL_QUERY);
    return ($p ?: '/') . ($q !== '' ? '?' . $q : '');
};

if ($csv) {
    session_write_close();
    $cell = fn(string $v): string => preg_match('/^[=+\-@\t\r]/', $v) ? "'" . $v : $v;
    $name = preg_replace('/[^A-Za-z0-9]+/', '-', (string)$project['name']);
    header('Content-Type: text/csv; charset=utf-8');
    header('Content-Disposition: attachment; filename="leads-' . trim($name, '-') . '-' . (new DateTime('now', $tz))->format('Y-m-d') . '.csv"');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    $out = fopen('php://output', 'w');
    fwrite($out, "\xEF\xBB\xBF");
    fputcsv($out, ['Date (' . $tz->getName() . ')', 'Name', 'Email', 'Phone', $practiceLabel, 'Speciality', 'Came from', 'Page', 'Location', 'Chat status', 'Assigned to', 'Chat']);
    foreach ($rows as $r) {
        fputcsv($out, array_map($cell, [$when($r['created_at']), (string)$r['name'], (string)$r['email'], (string)$r['phone'],
            (string)$r['practice'], (string)$r['topic'], (string)$r['source'], (string)$r['page_url'], (string)$r['location'], $chatText($r), (string)$r['assigned_name'],
            $r['conv_id'] ? '#' . $r['conv_id'] : '']));
    }
    fclose($out);
    audit($u, 'export_leads', 'project:' . $pid, count($rows) . ' leads');
    exit;
}

$qs = fn(array $over) => 'leads.php?' . http_build_query(array_filter(array_merge(['project' => $pid, 'q' => $search, 'from' => $from, 'to' => $to], $over), fn($v) => $v !== '' && $v !== null && $v !== 0));
$pages = max(1, (int)ceil($total / LEADS_PAGE));
layout_start('Leads', 'leads', $u, 'page-leads');
?>
<div class="page-head leads-head">
  <div>
    <h1>Leads</h1>
    <p class="muted leads-sub"><?= $project ? 'Everyone who left their details in the ' . e($project['name']) . ' chat box' : 'No projects yet' ?></p>
  </div>
  <?php if ($project): ?>
    <a class="btn primary" href="<?= e($qs(['format' => 'csv'])) ?>" download><?= icon('download') ?><span>Download sheet (CSV)</span></a>
  <?php endif; ?>
</div>

<?php if ($project): ?>
<form class="card leads-filters" method="get" action="leads.php" role="search">
  <label class="lf"><span>Project</span>
    <select name="project" data-autosubmit>
      <?php foreach ($projects as $p): ?>
        <option value="<?= (int)$p['id'] ?>" <?= (int)$p['id'] === $pid ? 'selected' : '' ?>><?= e($p['name']) ?></option>
      <?php endforeach; ?>
    </select>
  </label>
  <label class="lf grow"><span>Search</span>
    <input type="search" name="q" value="<?= e($search) ?>" placeholder="Name, email, phone or <?= e(mb_strtolower($practiceLabel)) ?>">
  </label>
  <label class="lf"><span>From</span><input type="date" name="from" value="<?= e($from) ?>"></label>
  <label class="lf"><span>To</span><input type="date" name="to" value="<?= e($to) ?>"></label>
  <div class="lf-btns">
    <button class="btn primary sm" type="submit"><?= icon('search') ?><span>Filter</span></button>
    <?php if ($search !== '' || $from !== '' || $to !== ''): ?><a class="btn ghost sm" href="<?= e('leads.php?project=' . $pid) ?>">Clear</a><?php endif; ?>
  </div>
</form>

<div class="card leads-card">
  <p class="leads-count"><strong><?= number_format($total) ?></strong> <?= $total === 1 ? 'lead' : 'leads' ?><?= $search !== '' || $from !== '' || $to !== '' ? ' match' : '' ?> · times in <?= e($tz->getName()) ?></p>
  <?php if (!$rows): ?>
    <div class="leads-empty"><?= icon('user') ?><p><?= $total === 0 && $search === '' && $from === '' && $to === '' ? 'No leads yet. When a visitor fills in the form before the chat (or gives their email), they appear here.' : 'No leads match these filters.' ?></p></div>
  <?php else: ?>
  <div class="table-wrap">
    <table class="table leads-table">
      <thead><tr>
        <th scope="col">Date</th><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Phone</th>
        <th scope="col"><?= e($practiceLabel) ?></th><th scope="col">Came from</th><th scope="col">Page</th><th scope="col">Location</th><th scope="col">Chat</th>
      </tr></thead>
      <tbody>
      <?php foreach ($rows as $r): ?>
        <tr>
          <td class="nowrap"><?= e($when($r['created_at'])) ?></td>
          <td><strong><?= e((string)$r['name']) ?: '<span class="muted">—</span>' ?></strong></td>
          <td><?= $r['email'] ? '<a href="mailto:' . e($r['email']) . '">' . e($r['email']) . '</a>' : '<span class="muted">—</span>' ?></td>
          <td class="nowrap"><?= $r['phone'] ? '<a href="tel:' . e(preg_replace('/[^\d+]/', '', $r['phone'])) . '">' . e($r['phone']) . '</a>' : '<span class="muted">—</span>' ?></td>
          <td><?= $r['practice'] ? e($r['practice']) : ($r['topic'] ? '' : '<span class="muted">—</span>') ?>
            <?php if ($r['topic']): // chats from before the practice name field ?><small class="muted d-block">Speciality: <?= e($r['topic']) ?></small><?php endif; ?></td>
          <td><?= e((string)$r['source']) ?: '<span class="muted">—</span>' ?></td>
          <td class="leads-page"><?= $r['page_url'] ? '<a href="' . e($r['page_url']) . '" target="_blank" rel="noopener noreferrer" title="' . e($r['page_url']) . '">' . e($pagePath($r['page_url'])) . '</a>' : '' ?></td>
          <td><?= e((string)$r['location']) ?: '<span class="muted">—</span>' ?></td>
          <td class="nowrap">
            <?php $st = $chatState($r); if ($st === 'open' || $st === 'closed' || ($st === 'trash' && is_admin($u))): ?>
              <a class="btn ghost sm" href="inbox.php?c=<?= (int)$r['conv_id'] ?>"><?= icon('message') ?><span>Open</span></a>
            <?php endif; ?>
            <small class="muted d-block"><?= e($chatText($r)) ?><?= $st !== 'deleted' && $r['assigned_name'] ? ' · ' . e($r['assigned_name']) : '' ?></small></td>
        </tr>
      <?php endforeach; ?>
      </tbody>
    </table>
  </div>
  <?php if ($pages > 1): ?>
    <nav class="pager" aria-label="Pages">
      <?php if ($page > 1): ?><a class="btn ghost sm" href="<?= e($qs(['p' => $page - 1])) ?>">← Newer</a><?php endif; ?>
      <span class="muted">Page <?= $page ?> of <?= $pages ?></span>
      <?php if ($page < $pages): ?><a class="btn ghost sm" href="<?= e($qs(['p' => $page + 1])) ?>">Older →</a><?php endif; ?>
    </nav>
  <?php endif; ?>
  <?php endif; ?>
</div>
<?php endif; ?>
<?php layout_end();
