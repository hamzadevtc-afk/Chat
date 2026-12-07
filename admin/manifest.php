<?php
/**
 * Web app manifest: lets the dashboard be added to a phone's Home Screen as an
 * app (own icon, full screen, no browser bars). On iPhone, push notifications
 * only work for a dashboard opened from the Home Screen.
 * Served by PHP because .htaccess blocks *.json files, and so the name and
 * colour follow Settings → branding.
 */
declare(strict_types=1);
require __DIR__ . '/../includes/bootstrap.php';

$name = app_setting('app_name') ?: 'Live Chat';
$color = valid_color(app_setting('primary_color')) ? app_setting('primary_color') : '#6A36AE';

header('Content-Type: application/manifest+json; charset=utf-8');
header('Cache-Control: no-cache');
echo json_encode([
    'id'               => './',
    'name'             => $name,
    'short_name'       => mb_substr($name, 0, 12),
    'description'      => 'Read and answer website chats.',
    'start_url'        => './index.php',
    'scope'            => './',
    'display'          => 'standalone',
    'orientation'      => 'any',
    'background_color' => '#ffffff',
    'theme_color'      => $color,
    'icons'            => [
        ['src' => 'assets/icons/icon-192.png', 'sizes' => '192x192', 'type' => 'image/png', 'purpose' => 'any'],
        ['src' => 'assets/icons/icon-512.png', 'sizes' => '512x512', 'type' => 'image/png', 'purpose' => 'any'],
        ['src' => 'assets/icons/icon-maskable-512.png', 'sizes' => '512x512', 'type' => 'image/png', 'purpose' => 'maskable'],
    ],
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
