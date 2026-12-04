<?php
/**
 * Test helper: run one SQL statement against the database in LC_CONFIG and
 * print the rows as JSON. CLI only; never reachable from the web.
 *   LC_CONFIG=tests/.tmp/config.php php tests/sql.php "SELECT 1"
 *   php tests/sql.php --create-db   (drops and recreates the configured database)
 */
declare(strict_types=1);
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}
$cfg = require getenv('LC_CONFIG');
$dsn = "mysql:host={$cfg['db_host']};port={$cfg['db_port']};charset=utf8mb4";
$pdo = new PDO($dsn, $cfg['db_user'], $cfg['db_pass'], [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]);
if (($argv[1] ?? '') === '--create-db') {
    $db = str_replace('`', '', $cfg['db_name']);
    $pdo->exec("DROP DATABASE IF EXISTS `$db`");
    $pdo->exec("CREATE DATABASE `$db` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
    echo '[]';
    exit;
}
if (($argv[1] ?? '') === '--schema-v1') {
    // Creates the ORIGINAL v1 tables only (to test the automatic upgrade).
    $pdo->exec("USE `{$cfg['db_name']}`");
    foreach (require __DIR__ . '/fixtures/schema_v1.php' as $sql) {
        $pdo->exec($sql);
    }
    echo '[]';
    exit;
}
$pdo->exec("USE `{$cfg['db_name']}`");
$pdo->exec("SET time_zone = '+00:00'");
$st = $pdo->query($argv[1]);
echo json_encode($st->columnCount() ? $st->fetchAll() : ['affected' => $st->rowCount()]);
