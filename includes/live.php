<?php
/**
 * Live visitors: who is on each website right now, and inviting them to chat.
 *
 * The chat box checks in lightly ("ping"): on arrival, every 25 s while the tab is shown,
 * every 60 s in the background, when the chat opens or closes, and once more when the page
 * closes. One small row per browser per website, kept only while they are on the website:
 * it is deleted soon after they leave (see live_purge()), so the table never grows.
 *
 * An invite is a message an agent sends to someone who is browsing. It pops up in their chat
 * box; when they answer, a chat starts with the invite as its first message, owned by the
 * agent who sent it.
 */

const LIVE_GONE_SECONDS = 150;       // no check-in for this long: left the website (row deleted)
const LIVE_LEFT_GRACE_SECONDS = 60;  // a closed page is kept this long, so moving to another page keeps the visit and its invite
const LIVE_MAX_PER_NETWORK = 120;    // browsers on the websites at once from one network (stops fake-visitor floods)
const INVITE_VALID_SECONDS = 3600;   // an unanswered invite expires after an hour

/** Validated id the chat box keeps for this browser, or '' */
function live_vid($v): string
{
    $v = (string)$v;
    return preg_match('/^[a-f0-9]{24}$/', $v) ? $v : '';
}

/** The pending invite in the shape the chat box shows, or null. */
function live_invite_out(array $row, array $settings): ?array
{
    if (empty($row['invite_at']) || !in_array($row['invite_state'], ['sent', 'seen'], true) || !empty($row['conversation_id'])) {
        return null;
    }
    $at = strtotime($row['invite_at'] . ' UTC');
    if ($at < time() - INVITE_VALID_SECONDS) {
        return null;
    }
    $name = $row['invite_by'] ? q('SELECT name FROM users WHERE id = ?', [(int)$row['invite_by']])->fetchColumn() : null;
    return ['id' => $at, 'body' => $row['invite_body'], 'name' => visible_agent_name($settings, $name ?: null)];
}

/**
 * The chat box checked in. Returns the pending invite (if any) for the chat box to show.
 * Silently does nothing for a flood of new "visitors" from one network.
 */
function live_ping(int $pid, array $in, array $settings): ?array
{
    $vid = live_vid($in['vid'] ?? '');
    if ($vid === '') {
        return null;
    }
    $ip = client_ip();
    $left = ($in['left'] ?? '') === '1';
    $open = ($in['open'] ?? '') === '1' ? 1 : 0;
    $hidden = ($in['hidden'] ?? '') === '1' ? 1 : 0;
    $page = clean_url($in['page'] ?? '', 1000) ?: null;
    $title = mb_substr(clean_line((string)($in['title'] ?? ''), 160), 0, 160) ?: null;
    $info = clean_visitor_info($in['info'] ?? null);
    $ua = mb_substr((string)($_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 255) ?: null;
    $conv = !empty($in['token']) ? find_live_conversation($pid, (string)$in['token']) : null;
    // When this visit began (from the chat box's own record), else now.
    $start = $info && $info['session']['start'] ? (int)floor($info['session']['start'] / 1000) : 0;
    $arrived = $start > time() - 86400 && $start <= time() + 60 ? gmdate('Y-m-d H:i:s', min($start, time())) : null;

    $row = q('SELECT * FROM live_visitors WHERE project_id = ? AND vid = ?', [$pid, $vid])->fetch();
    if (!$row) {
        if ($left) {
            return null;
        }
        $bucket = ip_bucket($ip);
        $n = (int)q('SELECT COUNT(*) FROM live_visitors WHERE ip_bucket = ?', [$bucket])->fetchColumn();
        if ($n >= LIVE_MAX_PER_NETWORK) {
            return null;
        }
        q('INSERT IGNORE INTO live_visitors (project_id, vid, conversation_id, ip_address, ip_bucket, user_agent, page_url, page_title, info_json,
               widget_open, tab_hidden, arrived_at, created_at, seen_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, UTC_TIMESTAMP()), UTC_TIMESTAMP(), UTC_TIMESTAMP())',
            [$pid, $vid, $conv['id'] ?? null, $ip, $bucket, $ua, $page, $title, $info ? json_encode($info) : null, $open, $hidden, $arrived]);
        $id = (int)db()->lastInsertId();
        if ($id) {
            after_response(fn() => live_geo($id));
        }
        return null;
    }

    // A new visit (back after a long break): the clock starts again and an old invite is dropped.
    $newVisit = $row['left_at'] !== null || strtotime($row['seen_at'] . ' UTC') < time() - 1800;
    q('UPDATE live_visitors SET seen_at = UTC_TIMESTAMP(), left_at = ?, widget_open = ?, tab_hidden = ?,
            page_url = COALESCE(?, page_url), page_title = CASE WHEN ? IS NULL THEN page_title ELSE ? END,
            info_json = COALESCE(?, info_json), conversation_id = COALESCE(?, conversation_id),
            ip_address = ?, user_agent = COALESCE(?, user_agent),
            arrived_at = CASE WHEN ? IS NOT NULL THEN ? WHEN ? THEN UTC_TIMESTAMP() ELSE arrived_at END
        WHERE id = ?',
        [$left ? gmdate('Y-m-d H:i:s') : null, $left ? 0 : $open, $hidden, $page, $page, $title, $info ? json_encode($info) : null, $conv['id'] ?? null,
         $ip, $ua, $arrived, $arrived, $newVisit && !$left ? 1 : 0, (int)$row['id']]);
    if ($ip !== $row['ip_address']) {
        after_response(fn() => live_geo((int)$row['id']));
    }

    // The chat box tells us it showed, or the visitor closed, the invite.
    $ack = (string)($in['inv_state'] ?? '');
    if ($row['invite_at'] && (int)($in['inv'] ?? 0) === strtotime($row['invite_at'] . ' UTC') && in_array($ack, ['seen', 'dismissed'], true)
        && in_array($row['invite_state'], ['sent', 'seen'], true)) {
        q('UPDATE live_visitors SET invite_state = ? WHERE id = ?', [$ack, (int)$row['id']]);
        $row['invite_state'] = $ack;
    }
    if ($conv) {
        $row['conversation_id'] = $conv['id'];
    }
    if (random_int(1, 10) === 1) {
        after_response('live_purge');
    }
    return $left ? null : live_invite_out($row, $settings);
}

/**
 * Deletes everyone who has left: closed the page over a minute ago, or stopped checking in.
 * Runs on one check-in in ten (after the response) and whenever the Live visitors page loads.
 */
function live_purge(): int
{
    return q('DELETE FROM live_visitors WHERE seen_at < (UTC_TIMESTAMP() - INTERVAL ' . LIVE_GONE_SECONDS . ' SECOND)
                 OR left_at < (UTC_TIMESTAMP() - INTERVAL ' . LIVE_LEFT_GRACE_SECONDS . ' SECOND)')->rowCount();
}

function find_live_conversation(int $pid, string $token): ?array
{
    if (!preg_match('/^[a-f0-9]{64}$/', $token)) {
        return null;
    }
    $c = q('SELECT id FROM conversations WHERE project_id = ? AND visitor_token = ? AND deleted_at IS NULL', [$pid, $token])->fetch();
    return $c ?: null;
}

/** Country / city for the visitor's address (cached lookups only; run after the response). */
function live_geo(int $id): void
{
    $r = q('SELECT ip_address FROM live_visitors WHERE id = ?', [$id])->fetch();
    if (!$r || !$r['ip_address']) {
        return;
    }
    $d = ip_lookup((string)$r['ip_address']);
    if (!$d || !empty($d['private'])) {
        return;
    }
    $geo = ['cc' => $d['cc'] ?? '', 'country' => $d['country'] ?? '', 'city' => $d['city'] ?? '', 'region' => $d['region'] ?? '',
            'org' => $d['org'] ?? '', 'vpn' => !empty($d['vpn']) || !empty($d['proxy']) || !empty($d['tor']) || !empty($d['datacenter']) || !empty($d['hosting_guess'])];
    q('UPDATE live_visitors SET geo_json = ? WHERE id = ?', [json_encode($geo), $id]);
}

/**
 * The visitor answered an invite: check it is real and still open. Returns the row or null.
 * Called inside the transaction that creates the chat.
 */
function live_invite_for_send(int $pid, array $in): ?array
{
    $vid = live_vid($in['vid'] ?? '');
    $inv = (int)($in['invite'] ?? 0);
    if ($vid === '' || $inv <= 0) {
        return null;
    }
    $row = q("SELECT * FROM live_visitors WHERE project_id = ? AND vid = ? AND invite_state IN ('sent', 'seen') AND conversation_id IS NULL FOR UPDATE",
        [$pid, $vid])->fetch();
    if (!$row || strtotime($row['invite_at'] . ' UTC') !== $inv || $inv < time() - INVITE_VALID_SECONDS) {
        return null;
    }
    return $row;
}

/** Where the person is now, in one word for the dashboard. */
function live_status(array $r): string
{
    $seen = strtotime($r['seen_at'] . ' UTC');
    if ($r['left_at'] !== null || $seen < time() - LIVE_GONE_SECONDS) {
        return 'left';
    }
    if (!empty($r['conversation_id']) && ($r['conv_status'] ?? '') === 'open') {
        return 'chatting';
    }
    if (in_array($r['invite_state'], ['sent', 'seen'], true) && strtotime((string)$r['invite_at'] . ' UTC') >= time() - INVITE_VALID_SECONDS) {
        return 'invited';
    }
    return (int)$r['tab_hidden'] === 1 ? 'idle' : 'browsing';
}

/** Everyone on the given websites right now, for the dashboard. People who left are not listed. */
function live_list(array $pids): array
{
    if (!$pids) {
        return [];
    }
    $rows = q('SELECT lv.*, p.name AS project_name, p.brand_color, c.visitor_name, c.visitor_email, c.status AS conv_status,
                      c.assigned_user_id, au.name AS assigned_name, iu.name AS invite_by_name
               FROM live_visitors lv
               JOIN projects p ON p.id = lv.project_id
               LEFT JOIN conversations c ON c.id = lv.conversation_id AND c.deleted_at IS NULL
               LEFT JOIN users au ON au.id = c.assigned_user_id
               LEFT JOIN users iu ON iu.id = lv.invite_by
               WHERE lv.project_id IN (' . in_placeholders($pids) . ')
                 AND lv.left_at IS NULL AND lv.seen_at >= (UTC_TIMESTAMP() - INTERVAL ' . LIVE_GONE_SECONDS . ' SECOND)
               ORDER BY lv.arrived_at ASC LIMIT 500', $pids)->fetchAll();
    $out = [];
    foreach ($rows as $r) {
        $info = json_decode((string)$r['info_json'], true);
        $s = is_array($info) ? ($info['session'] ?? []) : [];
        $status = live_status($r);
        $out[] = [
            'id'           => (int)$r['id'],
            'project_id'   => (int)$r['project_id'],
            'project_name' => $r['project_name'],
            'brand_color'  => $r['brand_color'],
            'label'        => 'Visitor ' . strtoupper(substr($r['vid'], -4)),
            'name'         => $r['visitor_name'] ?: null,
            'email'        => $r['visitor_email'] ?: null,
            'conversation_id' => $r['conversation_id'] && $r['conv_status'] !== null ? (int)$r['conversation_id'] : null,
            'assigned_to'  => $r['assigned_name'],
            'status'       => $status,
            'chat_open'    => (int)$r['widget_open'] === 1 && $status !== 'left',
            'page_url'     => $r['page_url'],
            'page_title'   => $r['page_title'],
            'arrived_at'   => iso($r['arrived_at']),
            'seen_at'      => iso($r['seen_at']),
            'left_at'      => $status === 'left' ? iso($r['left_at'] ?? $r['seen_at']) : null,
            'geo'          => json_decode((string)$r['geo_json'], true),
            'ip'           => $r['ip_address'],
            'user_agent'   => $r['user_agent'],
            'visits'       => is_array($info) ? (int)($info['visits'] ?? 1) : 1,
            'pages'        => is_array($s['pages'] ?? null) ? count($s['pages']) : 0,
            'page_list'    => is_array($s['pages'] ?? null) ? array_slice($s['pages'], -15) : [],
            'ref'          => $s['ref'] ?? '',
            'utm'          => $s['utm'] ?? new stdClass(),
            'device'       => is_array($info) ? ($info['device'] ?? null) : null,
            'invite'       => $r['invite_at'] ? ['state' => $r['invite_state'], 'by' => $r['invite_by_name'], 'at' => iso($r['invite_at']), 'body' => $r['invite_body']] : null,
        ];
    }
    return $out;
}

/** An agent invites a visitor to chat. Returns an error code or null. */
function live_invite(array $u, int $id, string $body): ?string
{
    $r = q('SELECT lv.*, c.status AS conv_status FROM live_visitors lv LEFT JOIN conversations c ON c.id = lv.conversation_id AND c.deleted_at IS NULL WHERE lv.id = ?', [$id])->fetch();
    if (!$r || !can_access_project($u, (int)$r['project_id'])) {
        return 'not_found';
    }
    if (live_status($r) === 'left') {
        return 'visitor_left';
    }
    if ($r['conversation_id'] && $r['conv_status'] !== null) {
        return 'already_chatting';
    }
    q("UPDATE live_visitors SET invite_body = ?, invite_by = ?, invite_at = UTC_TIMESTAMP(), invite_state = 'sent', conversation_id = NULL WHERE id = ?",
        [$body, (int)$u['id'], $id]);
    audit($u, 'invite', 'project:' . $r['project_id'], 'live visitor ' . $id);
    return null;
}
