<?php
/**
 * Copy this file to config.php and fill in your details.
 * config.php is blocked from the web by .htaccess.
 */
return [
    // Hostinger: hPanel → Databases → MySQL Databases
    'db_host' => 'localhost',
    'db_port' => 3306,
    'db_name' => 'u123456789_chat',
    'db_user' => 'u123456789_chat',
    'db_pass' => 'change-me',

    // Public address of this folder, no trailing slash.
    'base_url' => 'https://chat.yourdomain.com',

    // If the chat subdomain is behind Cloudflare, set this to
    // 'HTTP_CF_CONNECTING_IP' so rate limits see the real visitor IP.
    'client_ip_header' => '',

    // Never true on the live site.
    'debug' => false,
];
