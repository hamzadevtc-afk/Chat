<?php
/**
 * Loaded first by every entry point: error handling, config, DB, helpers.
 */
declare(strict_types=1);

define('APP_ROOT', dirname(__DIR__));
define('APP_VERSION', '2.8.0');

ini_set('display_errors', '0');
ini_set('log_errors', '1');
if (!is_dir(APP_ROOT . '/logs')) {
    @mkdir(APP_ROOT . '/logs', 0750, true);
}
ini_set('error_log', APP_ROOT . '/logs/php-error.log');
date_default_timezone_set('UTC');
mb_internal_encoding('UTF-8');

// LC_CONFIG lets the automated tests point at a throwaway database (see tests/README.md).
$cfgFile = getenv('LC_CONFIG') ?: APP_ROOT . '/config.php';
define('CONFIG_FILE', $cfgFile);
if (is_file($cfgFile)) {
    $GLOBALS['CONFIG'] = require $cfgFile;
} elseif (defined('LC_INSTALLER')) {
    $GLOBALS['CONFIG'] = []; // install.php asks for the database details and writes config.php
} else {
    http_response_code(503);
    exit('Not set up yet. Open install.php in your browser to finish setup.');
}
if (!empty($GLOBALS['CONFIG']['debug'])) {
    ini_set('display_errors', '1');
    error_reporting(E_ALL);
}

require __DIR__ . '/db.php';
require __DIR__ . '/helpers.php';
require __DIR__ . '/migrate.php';
require __DIR__ . '/chat.php';
require __DIR__ . '/push.php';
require __DIR__ . '/visitor.php';
require __DIR__ . '/transfer.php';
require __DIR__ . '/images.php';
require __DIR__ . '/live.php';
require __DIR__ . '/leads.php';

// Upgrade the database automatically after new files are uploaded.
if (!empty($GLOBALS['CONFIG']['db_name']) && !defined('LC_INSTALLER')) {
    ensure_schema();
}
