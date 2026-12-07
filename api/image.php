<?php
/**
 * Serves a picture uploaded for the chat box (see includes/images.php).
 *   GET ?i=<token>
 * A picture never changes (a new upload gets a new address), so browsers keep it for a year.
 */
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';

$token = (string)($_GET['i'] ?? '');
header('X-Content-Type-Options: nosniff');
header("Content-Security-Policy: default-src 'none'; sandbox");
header('Cross-Origin-Resource-Policy: cross-origin');
if (!preg_match('/^[a-f0-9]{24}$/', $token)) {
    http_response_code(404);
    exit;
}
$etag = '"' . $token . '"';
if (trim((string)($_SERVER['HTTP_IF_NONE_MATCH'] ?? '')) === $etag) {
    header('Cache-Control: public, max-age=31536000, immutable');
    header('ETag: ' . $etag);
    http_response_code(304);
    exit;
}
$img = q('SELECT mime, data FROM images WHERE token = ?', [$token])->fetch();
if (!$img || !in_array($img['mime'], IMAGE_TYPES, true)) {
    header('Cache-Control: no-store');
    http_response_code(404);
    exit;
}
header('Content-Type: ' . $img['mime']);
header('Content-Length: ' . strlen($img['data']));
header('Cache-Control: public, max-age=31536000, immutable');
header('ETag: ' . $etag);
echo $img['data'];
