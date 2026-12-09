<?php
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';
require __DIR__ . '/../includes/auth.php';
require __DIR__ . '/../includes/layout.php';

/*
 * Live visitors: everyone on your websites right now, as a radar (rings = time on the site)
 * or a list, with their details, and a button to invite them to chat.
 */
$u = require_login();
$ids = user_project_ids($u);
$projects = $ids ? q('SELECT id, name, brand_color FROM projects WHERE id IN (' . in_placeholders($ids) . ') ORDER BY name', $ids)->fetchAll() : [];
// One project at a time: the one picked, else the first.
$pid = (int)($_GET['project'] ?? 0);
if (!$pid || !can_access_project($u, $pid)) {
    $pid = $projects ? (int)$projects[0]['id'] : 0;
}
layout_start('Live visitors', 'visitors', $u, 'page-visitors');
?>
<div class="live" data-live data-project="<?= $pid ?>" data-me="<?= e($u['name']) ?>" data-pinned="<?= isset($_GET['project']) ? 1 : 0 ?>">
  <header class="live-head">
    <div class="live-title">
      <h1>Live visitors</h1>
      <p class="live-sum" data-live-sum aria-live="polite">Looking for visitors…</p>
    </div>
    <div class="live-tools">
      <select data-live-project aria-label="Project">
        <?php foreach ($projects as $p): ?>
          <option value="<?= (int)$p['id'] ?>" <?= $pid === (int)$p['id'] ? 'selected' : '' ?>><?= e($p['name']) ?></option>
        <?php endforeach; ?>
      </select>
      <div class="seg" role="tablist" aria-label="View">
        <button type="button" role="tab" class="on" aria-selected="true" data-live-view="radar"><?= icon('radar') ?><span>Radar</span></button>
        <button type="button" role="tab" aria-selected="false" data-live-view="list"><?= icon('list') ?><span>List</span></button>
      </div>
    </div>
  </header>

  <ul class="live-legend" aria-label="Colours">
    <li><i class="lv-c chatting"></i>Chatting</li>
    <li><i class="lv-c invited"></i>Invited</li>
    <li><i class="lv-c browsing"></i>Browsing</li>
    <li><i class="lv-c idle"></i>Tab in background</li>
  </ul>

  <div class="live-body">
    <section class="live-main">
      <div class="radar-wrap" data-radar-wrap>
        <div class="radar" data-radar role="img" aria-label="Radar of visitors on your websites">
          <div class="radar-sweep" aria-hidden="true"></div>
          <div class="ring r4"><span>Under 1 min</span></div>
          <div class="ring r3"><span>1 – 5 min</span></div>
          <div class="ring r2"><span>5 – 15 min</span></div>
          <div class="ring r1"><span>15 min +</span></div>
          <div class="radar-core" aria-hidden="true"><?= icon('globe') ?></div>
          <div class="radar-dots" data-radar-dots></div>
        </div>
        <p class="radar-note">Rings show how long each person has been on the website. New arrivals appear on the outer ring and move towards the centre the longer they stay. Click someone to see who they are.</p>
      </div>
      <div class="live-table-wrap" data-live-list hidden>
        <table class="live-table">
          <thead><tr>
            <th scope="col">Visitor</th><th scope="col">Current page</th><th scope="col">On site</th>
            <th scope="col">Came from</th><th scope="col">Device</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Actions</span></th>
          </tr></thead>
          <tbody data-live-rows></tbody>
        </table>
      </div>
      <div class="live-empty" data-live-empty hidden>
        <?= icon('radar') ?>
        <h2>Nobody on your websites right now</h2>
        <p>People appear here the moment they open a page with your chat box, even if they never start a chat. This page updates on its own.</p>
      </div>
    </section>
    <aside class="live-side" data-live-side aria-label="Visitor details" hidden></aside>
  </div>
</div>

<dialog class="modal invite-modal" data-invite-modal aria-labelledby="inv-title">
  <form method="dialog" class="modal-box" data-invite-form>
    <h2 id="inv-title" data-invite-title>Invite to chat</h2>
    <p class="muted" data-invite-sub></p>
    <label class="field-label" for="inv-body">Your message</label>
    <textarea id="inv-body" data-invite-body rows="4" maxlength="500" required></textarea>
    <div class="inv-quick" data-invite-quick aria-label="Quick messages"></div>
    <p class="muted small">It pops up in their chat box with your name. If they answer, the chat comes to you.</p>
    <div class="modal-actions">
      <button type="button" class="btn ghost" data-invite-cancel>Cancel</button>
      <button type="submit" class="btn primary" data-invite-send><?= icon('send') ?><span>Send invite</span></button>
    </div>
  </form>
</dialog>
<?php layout_end();
