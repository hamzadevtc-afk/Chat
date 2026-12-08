<?php
/**
 * Add / edit a project: every widget option, live preview, embed code,
 * agents, disable / delete / regenerate key.
 */
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';
require __DIR__ . '/../includes/auth.php';
require __DIR__ . '/../includes/layout.php';

$u = require_admin();
$id = (int)($_GET['id'] ?? 0);
$project = $id ? q('SELECT * FROM projects WHERE id = ?', [$id])->fetch() : null;
if ($id && !$project) {
    http_response_code(404);
    exit('Project not found.');
}
$fields = widget_fields();
$errors = [];

/* ------------------------------------------------------------ POST */
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    verify_csrf_form();
    $do = (string)($_POST['do'] ?? 'save');

    if ($project && $do === 'toggle') {
        q('UPDATE projects SET is_active = 1 - is_active, updated_at = UTC_TIMESTAMP() WHERE id = ?', [$id]);
        flash((int)$project['is_active'] ? 'Project disabled — the widget is hidden on its website.' : 'Project enabled.');
        redirect('project.php?id=' . $id);
    }
    if ($project && $do === 'regenerate') {
        q('UPDATE projects SET public_key = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [new_project_key(), $id]);
        flash('New key created. Update the embed code on the website — the old one has stopped working.', 'warning');
        redirect('project.php?id=' . $id . '#embed');
    }
    if ($project && $do === 'delete') {
        if (trim((string)($_POST['confirm_name'] ?? '')) !== $project['name']) {
            flash('Type the project name exactly to delete it.', 'error');
            redirect('project.php?id=' . $id . '#danger');
        }
        $n = (int)q('SELECT COUNT(*) FROM conversations WHERE project_id = ?', [$id])->fetchColumn();
        q('DELETE FROM projects WHERE id = ?', [$id]);
        audit($u, 'delete_project', 'project:' . $id, $project['name'] . ", $n conversations");
        flash('Project "' . $project['name'] . '" and all its chats were deleted.');
        redirect('index.php');
    }

    // save
    $name = clean_line($_POST['name'] ?? '', 100);
    $domains = normalise_domains((string)($_POST['allowed_domains'] ?? ''));
    if ($name === '') {
        $errors[] = 'Project name is required.';
    }
    if (strlen($domains) > 500) {
        $errors[] = 'Too many allowed domains.';
    }
    [$cols, $themeJson] = widget_settings_from_input((array)($_POST['w'] ?? []));
    $agentIds = array_map('intval', (array)($_POST['agents'] ?? []));

    if (!$errors) {
        $pdo = db();
        $pdo->beginTransaction();
        try {
        $params = [$name, $domains, $cols['brand_color'], $cols['header_title'], $cols['welcome_message'], $cols['away_message'],
            $cols['ask_details'], $cols['position'], $themeJson];
        if ($project) {
            q('UPDATE projects SET name = ?, allowed_domains = ?, brand_color = ?, header_title = ?, welcome_message = ?, away_message = ?,
                  ask_details = ?, position = ?, theme_json = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [...$params, $id]);
        } else {
            q('INSERT INTO projects (name, allowed_domains, brand_color, header_title, welcome_message, away_message, ask_details, position, theme_json, public_key, is_active, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, UTC_TIMESTAMP())', [...$params, new_project_key()]);
            $id = (int)$pdo->lastInsertId();
        }
        q('DELETE FROM project_users WHERE project_id = ?', [$id]);
        if ($agentIds) {
            $valid = q("SELECT id FROM users WHERE role = 'agent' AND id IN (" . in_placeholders($agentIds) . ')', $agentIds)->fetchAll(PDO::FETCH_COLUMN);
            foreach ($valid as $aid) {
                q('INSERT INTO project_users (project_id, user_id) VALUES (?, ?)', [$id, $aid]);
            }
        }
        $pdo->commit();
        } catch (Throwable $ex) {
            $pdo->rollBack();
            throw $ex;
        }
        release_orphaned_assignments($u);
        flash($project ? 'Project saved. Changes show on the website within a page load.' : 'Project created. Copy the embed code below into the website.');
        redirect('project.php?id=' . $id . ($project ? '' : '#embed'));
    }
    // re-show the form with submitted values
    $project = array_merge($project ?: [], ['name' => $name, 'allowed_domains' => $domains], $cols, ['theme_json' => $themeJson]);
}

/* ------------------------------------------------------------ view data */
$settings = project_widget_settings($project ?: []);
$agents = q("SELECT id, name, email FROM users WHERE role = 'agent' ORDER BY name")->fetchAll();
$assigned = $id ? array_map('intval', q('SELECT user_id FROM project_users WHERE project_id = ?', [$id])->fetchAll(PDO::FETCH_COLUMN)) : [];

// "Copy design from" – settings of the other projects
$others = [];
foreach (q('SELECT * FROM projects ORDER BY name')->fetchAll() as $o) {
    if ((int)$o['id'] !== $id) {
        $others[] = ['id' => (int)$o['id'], 'name' => $o['name'], 'settings' => project_widget_settings($o)];
    }
}
$groups = [];
foreach ($fields as $k => $f) {
    $groups[$f['group']][$k] = $f;
}
$isNew = !$id;
layout_start($isNew ? 'Add project' : 'Edit ' . $project['name'], 'home', $u, 'page-project');

function render_field(string $k, array $f, $val): void
{
    $name = 'w[' . $k . ']';
    $idAttr = 'f_' . $k;
    $type = $f['type'] ?? 'text';
    echo '<div class="field field-' . e($type) . '"><label for="' . $idAttr . '">' . e($f['label']) . '</label>';
    switch ($type) {
        case 'color':
            echo '<div class="color-row"><input type="color" data-color-for="' . $idAttr . '" value="' . e($val ?: '#000000') . '">'
                . '<input type="text" id="' . $idAttr . '" name="' . $name . '" value="' . e($val) . '" maxlength="7" pattern="#[0-9a-fA-F]{6}" placeholder="' . (!empty($f['optional']) ? 'none' : '#RRGGBB') . '" data-w="' . $k . '">'
                . (!empty($f['optional']) ? '<button type="button" class="btn ghost sm" data-clear="' . $idAttr . '">Clear</button>' : '')
                . '</div>';
            break;
        case 'select':
            echo '<select id="' . $idAttr . '" name="' . $name . '" data-w="' . $k . '">';
            foreach ($f['options'] as $ov => $ol) {
                echo '<option value="' . e($ov) . '"' . ((string)$val === (string)$ov ? ' selected' : '') . '>' . e($ol) . '</option>';
            }
            echo '</select>';
            break;
        case 'int':
            echo '<input type="number" id="' . $idAttr . '" name="' . $name . '" value="' . (int)$val . '" min="' . $f['min'] . '" max="' . $f['max'] . '" data-w="' . $k . '">';
            break;
        case 'textarea':
        case 'css':
            echo '<textarea id="' . $idAttr . '" name="' . $name . '" rows="' . ($type === 'css' ? 6 : 3) . '" maxlength="' . $f['max'] . '" data-w="' . $k . '"' . ($type === 'css' ? ' class="mono" spellcheck="false"' : '') . '>' . e($val) . '</textarea>';
            break;
        case 'url':
            echo '<input type="url" id="' . $idAttr . '" name="' . $name . '" value="' . e($val) . '" placeholder="https://…" data-w="' . $k . '">';
            break;
        case 'hours':
            $h = hours_parse((string)$val);
            $names = ['mon' => 'Monday', 'tue' => 'Tuesday', 'wed' => 'Wednesday', 'thu' => 'Thursday', 'fri' => 'Friday', 'sat' => 'Saturday', 'sun' => 'Sunday'];
            echo '<input type="hidden" id="' . $idAttr . '" name="' . $name . '" value="' . e($val) . '" data-w="' . $k . '">'
                . '<div class="hours-grid" data-hours-for="' . $idAttr . '" role="group" aria-label="Working hours">';
            foreach ($names as $d => $label) {
                $on = isset($h[$d]);
                [$from, $to] = $h[$d] ?? ['09:00', '17:00'];
                echo '<div class="hours-row' . ($on ? '' : ' off') . '" data-day="' . $d . '">'
                    . '<label class="check"><input type="checkbox"' . ($on ? ' checked' : '') . ' data-h="on"><span>' . $label . '</span></label>'
                    . '<input type="time" value="' . e($from) . '" data-h="from" aria-label="' . $label . ' from"' . ($on ? '' : ' disabled') . '>'
                    . '<span class="muted" aria-hidden="true">–</span>'
                    . '<input type="time" value="' . e($to === '24:00' ? '23:59' : $to) . '" data-h="to" aria-label="' . $label . ' until"' . ($on ? '' : ' disabled') . '>'
                    . '<span class="hours-closed muted small">Away all day</span></div>';
            }
            echo '<div class="hours-tools"><button type="button" class="btn ghost sm" data-hours-copy>Copy Monday to all weekdays</button></div></div>';
            break;
        case 'tz':
            echo '<div class="color-row"><select id="' . $idAttr . '" name="' . $name . '" data-w="' . $k . '">';
            foreach (timezone_identifiers_list() as $z) {
                echo '<option' . ($z === $val ? ' selected' : '') . '>' . e($z) . '</option>';
            }
            echo '</select><button type="button" class="btn ghost sm" data-tz-mine="' . $idAttr . '">Use my time zone</button></div>';
            try {
                $now = new DateTimeImmutable('now', new DateTimeZone((string)$val ?: 'UTC'));
                echo '<small class="help">Time there now: ' . e($now->format('l H:i')) . '</small>';
            } catch (Throwable $e) {
            }
            break;
        case 'image':
            echo '<div class="image-field" data-image-field>'
                . '<span class="image-thumb" aria-hidden="true">' . ($val ? '<img src="' . e($val) . '" alt="">' : '') . '</span>'
                . '<div class="image-ctl"><div class="color-row">'
                . '<label class="btn ghost sm upload-btn">Upload picture<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-upload-for="' . $idAttr . '" class="file-input"></label>'
                . '<button type="button" class="btn ghost sm" data-clear="' . $idAttr . '"' . ($val ? '' : ' hidden') . '>Remove</button></div>'
                . '<input type="url" id="' . $idAttr . '" name="' . $name . '" value="' . e($val) . '" placeholder="…or paste a picture address (https://…)" data-w="' . $k . '">'
                . '<small class="upload-msg" aria-live="polite"></small></div></div>';
            break;
        default:
            echo '<input type="text" id="' . $idAttr . '" name="' . $name . '" value="' . e($val) . '" maxlength="' . ($f['max'] ?? 200) . '" data-w="' . $k . '">';
    }
    if (!empty($f['help'])) {
        echo '<small class="help">' . e($f['help']) . '</small>';
    }
    echo '</div>';
}
?>
<div class="page-head">
  <h1><?= $isNew ? 'Add project' : e($project['name']) ?></h1>
  <?php if (!$isNew): ?>
    <span class="pill <?= (int)$project['is_active'] ? 'success' : 'muted' ?>"><?= (int)$project['is_active'] ? 'Active' : 'Disabled' ?></span>
    <a class="btn ghost sm" href="inbox.php?project=<?= $id ?>">Open inbox</a>
    <?= project_delete_form($project, 'Delete project') ?>
  <?php endif; ?>
</div>
<?php foreach ($errors as $er): ?><div class="alert error"><?= e($er) ?></div><?php endforeach; ?>

<div class="project-layout">
  <form method="post" class="project-form" id="projectForm">
    <?= csrf_field() ?>
    <input type="hidden" name="do" value="save">

    <section class="card">
      <h2>Basics</h2>
      <div class="field"><label for="f_name">Project name</label>
        <input id="f_name" name="name" required maxlength="100" value="<?= e($project['name'] ?? '') ?>" placeholder="e.g. TransDontics">
        <small class="help">Internal name, shown in the dashboard.</small></div>
      <div class="field"><label for="f_domains">Allowed domains</label>
        <input id="f_domains" name="allowed_domains" maxlength="500" value="<?= e(str_replace(',', ', ', $project['allowed_domains'] ?? '')) ?>" placeholder="example.com, shop.example.com">
        <small class="help">Comma-separated; subdomains are allowed automatically. Leave empty to allow any site (testing only).</small></div>
      <?php if ($others): ?>
      <div class="field"><label for="copyFrom">Copy design from another project</label>
        <div class="color-row"><select id="copyFrom"><option value="">— choose —</option>
          <?php foreach ($others as $o): ?><option value="<?= $o['id'] ?>"><?= e($o['name']) ?></option><?php endforeach; ?>
        </select><button type="button" class="btn ghost sm" id="copyBtn">Copy</button></div>
        <small class="help">Fills every option below; texts included. Review, then save.</small></div>
      <?php endif; ?>
    </section>

    <?php foreach ($groups as $g => $gfields): ?>
      <section class="card collapsible <?= $g === 'Advanced' ? 'collapsed' : '' ?>">
        <h2 data-collapse><?= e($g) ?><span class="chev">▾</span></h2>
        <div class="grid-fields <?= $g === 'Colours' || $g === 'Layout' ? 'cols-2' : '' ?>">
          <?php if ($g === 'Availability' && !$isNew): $isOn = project_online($id, $settings); ?>
            <div class="avail-now full <?= $isOn ? 'on' : 'off' ?>" role="status"><i aria-hidden="true"></i>
              <span>Right now visitors see <strong><?= $isOn ? e($settings['online_title'] ?? 'Online') : e($settings['away_title'] ?? 'Away') ?></strong> (as last saved).</span></div>
          <?php endif; ?>
          <?php if ($g === 'Colours'): ?>
            <div class="presets full"><span class="muted small">Quick presets:</span>
              <button type="button" class="preset" data-preset="purple" style="--a:#6A36AE;--b:#B44FD1"></button>
              <button type="button" class="preset" data-preset="ocean" style="--a:#1D4ED8;--b:#06B6D4"></button>
              <button type="button" class="preset" data-preset="forest" style="--a:#15803D;--b:#7CB342"></button>
              <button type="button" class="preset" data-preset="sunset" style="--a:#EA580C;--b:#DB2777"></button>
              <button type="button" class="preset" data-preset="mono" style="--a:#111827;--b:#111827"></button>
              <button type="button" class="preset" data-preset="dark" style="--a:#0F0B1A;--b:#8B5CF6"></button>
            </div>
          <?php endif; ?>
          <?php foreach ($gfields as $k => $f) {
              render_field($k, $f, $settings[$k]);
          } ?>
        </div>
      </section>
    <?php endforeach; ?>

    <section class="card">
      <h2>Agents</h2>
      <p class="muted small">Admins always see every project. Tick the agents who can see this project's chats.</p>
      <?php if (!$agents): ?><p class="muted small">No agents yet — add them under <a href="users.php">Team</a>.</p><?php endif; ?>
      <div class="checks">
        <?php foreach ($agents as $a): ?>
          <label class="check"><input type="checkbox" name="agents[]" value="<?= (int)$a['id'] ?>" <?= in_array((int)$a['id'], $assigned, true) ? 'checked' : '' ?>>
            <span><?= e($a['name']) ?> <small class="muted"><?= e($a['email']) ?></small></span></label>
        <?php endforeach; ?>
      </div>
    </section>

    <div class="sticky-save">
      <button class="btn primary"><?= $isNew ? 'Create project' : 'Save changes' ?></button>
      <a class="btn ghost" href="index.php">Cancel</a>
    </div>
  </form>

  <aside class="project-side">
    <div class="card preview-card">
      <div class="preview-head">
        <h2>Live preview</h2>
        <div class="seg" role="group" aria-label="Preview status">
          <button type="button" class="on" data-preview-online="1">Online</button>
          <button type="button" data-preview-online="0">Away</button>
        </div>
      </div>
      <iframe id="previewFrame" title="Widget preview" class="preview-frame"></iframe>
      <small class="muted">Updates as you type. Nothing is saved until you press Save.</small>
    </div>

    <?php if (!$isNew): ?>
    <div class="card" id="embed">
      <h2>Embed code</h2>
      <p class="small">Paste just before <code>&lt;/body&gt;</code> on every page of the website.</p>
      <pre class="snippet" id="snippet"><?= e(embed_snippet($project)) ?></pre>
      <button type="button" class="btn primary sm" data-copy="#snippet">Copy embed code</button>
      <details class="small install-notes"><summary>Install notes</summary>
        <ul>
          <li><strong>Elementor Pro:</strong> Elementor → Custom Code → Add new → location “&lt;body&gt; – End”.</li>
          <li><strong>WPCode plugin:</strong> Code Snippets → Header &amp; Footer → paste into Footer.</li>
          <li><strong>Theme:</strong> paste before <code>&lt;/body&gt;</code> in <code>footer.php</code> (use a child theme).</li>
          <li><strong>Plain HTML:</strong> paste before <code>&lt;/body&gt;</code> in every page.</li>
          <li>Caching plugins / Cloudflare: purge the site cache after adding it.</li>
        </ul>
      </details>
      <p class="small muted">Public key: <code><?= e($project['public_key']) ?></code></p>
    </div>

    <div class="card danger-zone" id="danger">
      <h2>Manage &amp; delete</h2>
      <form method="post" class="inline-form">
        <?= csrf_field() ?><input type="hidden" name="do" value="toggle">
        <button class="btn ghost sm"><?= (int)$project['is_active'] ? 'Disable widget' : 'Enable widget' ?></button>
        <small class="muted"><?= (int)$project['is_active'] ? 'Hides the chat on the website; history is kept.' : 'Shows the chat on the website again.' ?></small>
      </form>
      <form method="post" class="inline-form" data-danger data-confirm-ok="Regenerate key" data-confirm="Create a new key? The current embed code will stop working until you replace it on the website.">
        <?= csrf_field() ?><input type="hidden" name="do" value="regenerate">
        <button class="btn ghost sm">Regenerate key</button>
      </form>
      <div class="stack delete-form">
        <small class="muted">Deleting removes the project, its widget and all its chats for good.</small>
        <?= project_delete_form($project, 'Delete project', 'btn danger sm') ?>
      </div>
    </div>
    <?php endif; ?>
  </aside>
</div>
<?php
$boot = 'window.LC_PROJECT=' . json_encode([
    'widgetUrl' => '../widget.js?v=' . APP_VERSION,
    'others'    => $others,
    'defaults'  => array_map(fn($f) => $f['default'], $fields),
], JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) . ';';
layout_end([$boot]);
