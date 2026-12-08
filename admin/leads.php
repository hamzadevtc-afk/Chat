<?php
/**
 * Leads: everyone who left their details in one project's chat box (the form before the chat,
 * or name / email given later), as a sheet you can search, filter by date and download.
 *   GET project=<id>  q=<search>  from=YYYY-MM-DD  to=YYYY-MM-DD  p=<page>  format=csv
 * Chats moved to the Trash are left out.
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
$topicLabel = ($settings['prechat_topic_label'] ?? '') ?: 'Speciality';

$search = trim((string)($_GET['q'] ?? ''));
$from = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)($_GET['from'] ?? '')) ? (string)$_GET['from'] : '';
$to = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)($_GET['to'] ?? '')) ? (string)$_GET['to'] : '';
$csv = ($_GET['format'] ?? '') === 'csv';
$page = max(1, (int)($_GET['p'] ?? 1));

$where = ['c.project_id = ?', 'c.deleted_at IS NULL', "(c.visitor_email IS NOT NULL AND c.visitor_email <> '' OR c.visitor_phone IS NOT NULL AND c.visitor_phone <> '')"];
$args = [$pid];
if ($search !== '') {
    $where[] = '(c.visitor_name LIKE ? OR c.visitor_email LIKE ? OR c.visitor_phone LIKE ? OR c.visitor_topic LIKE ?)';
    $like = '%' . addcslashes($search, '%_\\') . '%';
    array_push($args, $like, $like, $like, $like);
}
// Dates are days in the project's time zone.
$utc = fn(string $d, string $t) => (new DateTime($d . ' ' . $t, $tz))->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d H:i:s');
if ($from !== '') {
    $where[] = 'c.created_at >= ?';
    $args[] = $utc($from, '00:00:00');
}
if ($to !== '') {
    $where[] = 'c.created_at <= ?';
    $args[] = $utc($to, '23:59:59');
}
$sqlWhere = implode(' AND ', $where);
$total = $pid ? (int)q("SELECT COUNT(*) FROM conversations c WHERE $sqlWhere", $args)->fetchColumn() : 0;
$limit = $csv ? 20000 : LEADS_PAGE;
$offset = $csv ? 0 : ($page - 1) * LEADS_PAGE;
$rows = $pid ? q("SELECT c.id, c.created_at, c.visitor_name, c.visitor_email, c.visitor_phone, c.visitor_topic, c.page_url, c.referrer,
                         c.ip_info, c.visitor_info, c.status, au.name AS assigned_name
                  FROM conversations c LEFT JOIN users au ON au.id = c.assigned_user_id
                  WHERE $sqlWhere ORDER BY c.created_at DESC, c.id DESC LIMIT $limit OFFSET $offset", $args)->fetchAll() : [];

$when = fn(string $t) => (new DateTime($t, new DateTimeZone('UTC')))->setTimezone($tz)->format('Y-m-d H:i');
$country = function (array $r): string {
    $i = json_decode((string)$r['ip_info'], true);
    return is_array($i) ? trim(implode(', ', array_filter([$i['city'] ?? '', $i['country'] ?? '']))) : '';
};
$source = function (array $r): string {
    $i = json_decode((string)$r['visitor_info'], true);
    $s = is_array($i) ? ($i['session'] ?? []) : [];
    if (!empty($s['utm']['source'])) {
        return $s['utm']['source'] . (!empty($s['utm']['medium']) ? ' (' . $s['utm']['medium'] . ')' : '');
    }
    $ref = (string)($s['ref'] ?? '') ?: (string)$r['referrer'];
    $host = $ref !== '' ? (string)parse_url($ref, PHP_URL_HOST) : '';
    if ($host === '' || ($r['page_url'] && $host === parse_url((string)$r['page_url'], PHP_URL_HOST))) {
        return 'Direct';
    }
    return preg_replace('/^www\./', '', $host);
};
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
    fputcsv($out, ['Date (' . $tz->getName() . ')', 'Name', 'Email', 'Phone', $topicLabel, 'Came from', 'Page', 'Location', 'Status', 'Assigned to', 'Chat']);
    foreach ($rows as $r) {
        fputcsv($out, array_map($cell, [$when($r['created_at']), (string)$r['visitor_name'], (string)$r['visitor_email'], (string)$r['visitor_phone'],
            (string)$r['visitor_topic'], $source($r), (string)$r['page_url'], $country($r), $r['status'], (string)$r['assigned_name'], '#' . $r['id']]));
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
    <input type="search" name="q" value="<?= e($search) ?>" placeholder="Name, email, phone or <?= e(mb_strtolower($topicLabel)) ?>">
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
        <th scope="col"><?= e($topicLabel) ?></th><th scope="col">Came from</th><th scope="col">Page</th><th scope="col">Location</th><th scope="col">Chat</th>
      </tr></thead>
      <tbody>
      <?php foreach ($rows as $r): ?>
        <tr>
          <td class="nowrap"><?= e($when($r['created_at'])) ?></td>
          <td><strong><?= e((string)$r['visitor_name']) ?: '<span class="muted">—</span>' ?></strong></td>
          <td><?= $r['visitor_email'] ? '<a href="mailto:' . e($r['visitor_email']) . '">' . e($r['visitor_email']) . '</a>' : '<span class="muted">—</span>' ?></td>
          <td class="nowrap"><?= $r['visitor_phone'] ? '<a href="tel:' . e(preg_replace('/[^\d+]/', '', $r['visitor_phone'])) . '">' . e($r['visitor_phone']) . '</a>' : '<span class="muted">—</span>' ?></td>
          <td><?= $r['visitor_topic'] ? '<span class="pill xs topic">' . e($r['visitor_topic']) . '</span>' : '<span class="muted">—</span>' ?></td>
          <td><?= e($source($r)) ?></td>
          <td class="leads-page"><?= $r['page_url'] ? '<a href="' . e($r['page_url']) . '" target="_blank" rel="noopener noreferrer" title="' . e($r['page_url']) . '">' . e($pagePath($r['page_url'])) . '</a>' : '' ?></td>
          <td><?= e($country($r)) ?: '<span class="muted">—</span>' ?></td>
          <td class="nowrap"><a class="btn ghost sm" href="inbox.php?c=<?= (int)$r['id'] ?>"><?= icon('message') ?><span>Open</span></a>
            <small class="muted d-block"><?= e($r['status'] === 'open' ? 'Open' : 'Closed') ?><?= $r['assigned_name'] ? ' · ' . e($r['assigned_name']) : '' ?></small></td>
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
