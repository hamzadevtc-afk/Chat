<?php
/**
 * Download conversations.
 *   GET ids=1,2,3   (max 500)   format=txt (readable transcript) | csv (one row per message, for Excel / Sheets)
 *   tz=<IANA zone>  optional, the browser's time zone (times are shown in it; default UTC)
 * Only chats in the user's projects; chats in the Trash only for admins. Recorded in the audit log.
 */
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';
require __DIR__ . '/../includes/auth.php';

$u = require_login();
session_write_close();
$format = ($_GET['format'] ?? 'txt') === 'csv' ? 'csv' : 'txt';
$ids = array_slice(array_values(array_unique(array_filter(array_map('intval', explode(',', (string)($_GET['ids'] ?? '')))))), 0, 500);
$tzName = (string)($_GET['tz'] ?? 'UTC');
$tz = in_array($tzName, timezone_identifiers_list(), true) ? new DateTimeZone($tzName) : new DateTimeZone('UTC');

$convs = $ids ? q('SELECT c.*, p.name AS project_name, au.name AS assigned_name
                   FROM conversations c JOIN projects p ON p.id = c.project_id LEFT JOIN users au ON au.id = c.assigned_user_id
                   WHERE c.id IN (' . in_placeholders($ids) . ') ORDER BY c.id', $ids)->fetchAll() : [];
$convs = array_values(array_filter($convs, fn($c) => can_access_project($u, (int)$c['project_id']) && ($c['deleted_at'] === null || is_admin($u))));
if (!$convs) {
    http_response_code(404);
    header('Content-Type: text/plain; charset=utf-8');
    exit('Nothing to export: these conversations do not exist or you cannot see them.');
}

$when = function (?string $utc) use ($tz): string {
    if (!$utc) {
        return '';
    }
    return (new DateTime($utc, new DateTimeZone('UTC')))->setTimezone($tz)->format('Y-m-d H:i');
};
$visitorLabel = fn(array $c): string => $c['visitor_name'] ?: 'Visitor #' . $c['id'];
// Spreadsheet apps run cells that start with = + - @ as formulas: make them plain text.
$cell = fn(string $v): string => preg_match('/^[=+\-@\t\r]/', $v) ? "'" . $v : $v;

$stamp = (new DateTime('now', $tz))->format('Y-m-d');
$file = count($convs) === 1 ? 'chat-' . $convs[0]['id'] . '-' . $stamp : 'chats-' . count($convs) . '-' . $stamp;
header('Content-Type: ' . ($format === 'csv' ? 'text/csv' : 'text/plain') . '; charset=utf-8');
header('Content-Disposition: attachment; filename="' . $file . '.' . $format . '"');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

$out = fopen('php://output', 'w');
if ($format === 'csv') {
    fwrite($out, "\xEF\xBB\xBF"); // BOM: Excel then reads the file as UTF-8
    fputcsv($out, ['Conversation', 'Project', 'Visitor', 'Visitor email', 'Visitor phone', 'Practice name', 'Speciality', 'Status', 'Assigned to', 'Time (' . $tz->getName() . ')', 'From', 'Message']);
}
$msgStmt = db()->prepare('SELECT m.sender, m.body, m.created_at, us.name AS agent_name FROM messages m LEFT JOIN users us ON us.id = m.user_id
                          WHERE m.conversation_id = ? ORDER BY m.id');
foreach ($convs as $i => $c) {
    $msgStmt->execute([$c['id']]);
    if ($format === 'txt') {
        if ($i > 0) {
            fwrite($out, "\n\n" . str_repeat('=', 60) . "\n\n");
        }
        $head = [
            'Conversation #' . $c['id'] . ' — ' . $c['project_name'],
            'Visitor:   ' . $visitorLabel($c) . ($c['visitor_email'] ? ' <' . $c['visitor_email'] . '>' : ''),
            ...(!empty($c['visitor_phone']) ? ['Phone:     ' . $c['visitor_phone']] : []),
            ...(!empty($c['visitor_practice']) ? ['Practice:  ' . $c['visitor_practice']] : []),
            ...(!empty($c['visitor_topic']) ? ['Topic:     ' . $c['visitor_topic']] : []),
            'Started:   ' . $when($c['created_at']) . ' (' . $tz->getName() . ')',
            'Status:    ' . $c['status'] . ($c['deleted_at'] ? ' (in Trash)' : '') . ($c['assigned_name'] ? ' · assigned to ' . $c['assigned_name'] : ''),
        ];
        fwrite($out, implode("\n", $head) . "\n" . str_repeat('-', 60) . "\n");
    }
    while ($m = $msgStmt->fetch()) {
        $from = $m['sender'] === 'visitor' ? $visitorLabel($c) : ($m['sender'] === 'agent' ? ($m['agent_name'] ?: 'Agent') : 'System');
        if ($format === 'csv') {
            fputcsv($out, array_map($cell, [(string)$c['id'], $c['project_name'], $visitorLabel($c), (string)$c['visitor_email'], (string)($c['visitor_phone'] ?? ''), (string)($c['visitor_practice'] ?? ''), (string)($c['visitor_topic'] ?? ''), $c['status'],
                (string)$c['assigned_name'], $when($m['created_at']), $from, (string)$m['body']]));
        } else {
            fwrite($out, '[' . $when($m['created_at']) . '] ' . $from . ":\n" . preg_replace('/^/m', '  ', (string)$m['body']) . "\n");
        }
    }
}
fclose($out);
audit($u, 'export', 'conversations:' . count($convs), strtoupper($format) . ' ids ' . implode(',', array_column($convs, 'id')));
