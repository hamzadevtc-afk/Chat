<?php
/**
 * Pictures uploaded for the chat box: avatar / logo and launcher image.
 *
 * Every upload is checked to be a real PNG, JPEG, GIF or WebP picture, then redrawn at no more
 * than 256 x 256 pixels (when the server has GD), which drops anything hidden in the file and
 * keeps it small. Stored in the `images` table and served by api/image.php with a long cache,
 * so each visitor's browser downloads it once.
 */
declare(strict_types=1);

const IMAGE_MAX_UPLOAD = 5 * 1024 * 1024;  // bytes accepted from the browser
const IMAGE_MAX_STORED = 600 * 1024;       // bytes kept when the server cannot redraw it
const IMAGE_MAX_SIDE = 256;                // stored size, pixels
const IMAGE_MAX_SOURCE_PIXELS = 25000000;  // refuse giant pictures (memory) before decoding

const IMAGE_TYPES = [IMAGETYPE_PNG => 'image/png', IMAGETYPE_JPEG => 'image/jpeg', IMAGETYPE_GIF => 'image/gif', IMAGETYPE_WEBP => 'image/webp'];

function image_url(string $token): string
{
    return base_url('api/image.php') . '?i=' . $token;
}

/**
 * Store one uploaded file ($_FILES entry). Returns ['url' => …] or ['error' => code]:
 * no_file, too_large, not_an_image.
 */
function image_store(array $file, ?int $userId): array
{
    if (($file['error'] ?? UPLOAD_ERR_NO_FILE) === UPLOAD_ERR_INI_SIZE || ($file['error'] ?? 0) === UPLOAD_ERR_FORM_SIZE) {
        return ['error' => 'too_large'];
    }
    if (($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK || !is_uploaded_file((string)($file['tmp_name'] ?? ''))) {
        return ['error' => 'no_file'];
    }
    $size = (int)filesize($file['tmp_name']);
    if ($size <= 0 || $size > IMAGE_MAX_UPLOAD) {
        return ['error' => 'too_large'];
    }
    $raw = (string)file_get_contents($file['tmp_name']);
    $info = @getimagesizefromstring($raw);
    if (!$info || !isset(IMAGE_TYPES[$info[2]]) || $info[0] < 1 || $info[1] < 1 || $info[0] * $info[1] > IMAGE_MAX_SOURCE_PIXELS) {
        return ['error' => 'not_an_image'];
    }
    [$data, $mime, $w, $h] = image_redraw($raw, (int)$info[0], (int)$info[1]) ?? [$raw, IMAGE_TYPES[$info[2]], (int)$info[0], (int)$info[1]];
    if ($data === $raw && strlen($raw) > IMAGE_MAX_STORED) {
        return ['error' => 'too_large']; // no GD on this server and the picture is big
    }
    $token = bin2hex(random_bytes(12));
    q('INSERT INTO images (token, mime, width, height, data, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())',
        [$token, $mime, min($w, 65535), min($h, 65535), $data, $userId]);
    image_cleanup();
    return ['url' => image_url($token), 'width' => $w, 'height' => $h];
}

/** Redraw at most 256 px on the longest side, as WebP (or PNG). Null when GD is missing or fails. */
function image_redraw(string $raw, int $w, int $h): ?array
{
    if (!function_exists('imagecreatefromstring')) {
        return null;
    }
    $src = @imagecreatefromstring($raw);
    if (!$src) {
        return null;
    }
    $scale = min(1, IMAGE_MAX_SIDE / max($w, $h));
    $nw = max(1, (int)round($w * $scale));
    $nh = max(1, (int)round($h * $scale));
    $dst = imagecreatetruecolor($nw, $nh);
    imagealphablending($dst, false);
    imagesavealpha($dst, true);
    imagefill($dst, 0, 0, imagecolorallocatealpha($dst, 0, 0, 0, 127));
    imagecopyresampled($dst, $src, 0, 0, 0, 0, $nw, $nh, $w, $h);
    ob_start();
    $ok = function_exists('imagewebp') ? imagewebp($dst, null, 90) : imagepng($dst, null, 9);
    $out = (string)ob_get_clean();
    imagedestroy($src);
    imagedestroy($dst);
    if (!$ok || $out === '') {
        return null;
    }
    return [$out, function_exists('imagewebp') ? 'image/webp' : 'image/png', $nw, $nh];
}

/** Forget uploads older than a day that no project and no setting uses (e.g. replaced pictures). */
function image_cleanup(): void
{
    $old = q('SELECT token FROM images WHERE created_at < (UTC_TIMESTAMP() - INTERVAL 1 DAY) LIMIT 200')->fetchAll(PDO::FETCH_COLUMN);
    if (!$old) {
        return;
    }
    $used = implode("\n", q('SELECT theme_json FROM projects')->fetchAll(PDO::FETCH_COLUMN))
        . implode("\n", q('SELECT value FROM settings')->fetchAll(PDO::FETCH_COLUMN));
    $drop = array_values(array_filter($old, fn($t) => !str_contains($used, (string)$t)));
    if ($drop) {
        q('DELETE FROM images WHERE token IN (' . in_placeholders($drop) . ')', $drop);
    }
}
