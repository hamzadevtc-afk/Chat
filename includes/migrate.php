<?php
/**
 * Versioned, idempotent schema migrations.
 *
 * Existing installs upgrade themselves automatically on the first request
 * after new files are uploaded (see bootstrap.php). Each step checks what is
 * already there, so re-running is harmless.
 */
declare(strict_types=1);

const SCHEMA_VERSION = 12;

/**
 * Called on every request: one primary-key lookup. (No file cache: a cached
 * flag goes stale when a database is restored from an old backup.)
 */
function ensure_schema(): void
{
    try {
        $v = db()->query("SELECT value FROM settings WHERE name = 'schema_version'")->fetchColumn();
        if ($v !== false && (int)$v >= SCHEMA_VERSION) {
            return;
        }
    } catch (Throwable $e) {
        // settings table missing: not installed yet, or a very old install — migrate() decides.
    }
    try {
        migrate();
    } catch (Throwable $e) {
        error_log('migrate: ' . $e->getMessage());
        // Keep serving; the next request will retry.
    }
}

function column_exists(string $table, string $column): bool
{
    return (bool)q('SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
        [$table, $column])->fetchColumn();
}

function index_exists(string $table, string $index): bool
{
    return (bool)q('SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?',
        [$table, $index])->fetchColumn();
}

function table_exists(string $table): bool
{
    return (bool)q('SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [$table])->fetchColumn();
}

function current_schema_version(): int
{
    if (!table_exists('settings')) {
        return 0;
    }
    $v = q("SELECT value FROM settings WHERE name = 'schema_version'")->fetchColumn();
    return $v === false ? 1 : (int)$v;
}

function migrate(): void
{
    if (!table_exists('users')) {
        return; // not installed yet
    }
    $pdo = db();
    $got = (int)$pdo->query("SELECT GET_LOCK('lc_migrate', 15)")->fetchColumn();
    if (!$got) {
        return;
    }
    try {
        $v = current_schema_version();
        if ($v < 2) {
            migrate_v2();
            q("INSERT INTO settings (name, value) VALUES ('schema_version', '2') ON DUPLICATE KEY UPDATE value = '2'");
        }
        if ($v < 3) {
            migrate_v3();
            q("INSERT INTO settings (name, value) VALUES ('schema_version', '3') ON DUPLICATE KEY UPDATE value = '3'");
        }
        if ($v < 4) {
            migrate_v4();
            q("INSERT INTO settings (name, value) VALUES ('schema_version', '4') ON DUPLICATE KEY UPDATE value = '4'");
        }
        if ($v < 5) {
            migrate_v5();
            q("INSERT INTO settings (name, value) VALUES ('schema_version', '5') ON DUPLICATE KEY UPDATE value = '5'");
        }
        if ($v < 6) {
            migrate_v6();
            q("INSERT INTO settings (name, value) VALUES ('schema_version', '6') ON DUPLICATE KEY UPDATE value = '6'");
        }
        if ($v < 7) {
            migrate_v7();
            q("INSERT INTO settings (name, value) VALUES ('schema_version', '7') ON DUPLICATE KEY UPDATE value = '7'");
        }
        if ($v < 8) {
            migrate_v8();
            q("INSERT INTO settings (name, value) VALUES ('schema_version', '8') ON DUPLICATE KEY UPDATE value = '8'");
        }
        if ($v < 9) {
            migrate_v9();
            q("INSERT INTO settings (name, value) VALUES ('schema_version', '9') ON DUPLICATE KEY UPDATE value = '9'");
        }
        if ($v < 10) {
            migrate_v10();
            q("INSERT INTO settings (name, value) VALUES ('schema_version', '10') ON DUPLICATE KEY UPDATE value = '10'");
        }
        if ($v < 11) {
            migrate_v11();
            q("INSERT INTO settings (name, value) VALUES ('schema_version', '11') ON DUPLICATE KEY UPDATE value = '11'");
        }
        if ($v < 12) {
            migrate_v12();
            q("INSERT INTO settings (name, value) VALUES ('schema_version', '12') ON DUPLICATE KEY UPDATE value = '12'");
        }
    } finally {
        $pdo->query("SELECT RELEASE_LOCK('lc_migrate')");
    }
}

/**
 * v2: soft delete, activity log, presence, read receipts, idempotent sends,
 * per-user notification preferences.
 */
function migrate_v2(): void
{
    $add = function (string $table, string $col, string $ddl) {
        if (!column_exists($table, $col)) {
            db()->exec("ALTER TABLE `$table` ADD COLUMN $ddl");
        }
    };
    $idx = function (string $table, string $name, string $ddl) {
        if (!index_exists($table, $name)) {
            db()->exec("ALTER TABLE `$table` ADD $ddl");
        }
    };

    // conversations
    $add('conversations', 'deleted_at', 'deleted_at DATETIME NULL');
    $add('conversations', 'deleted_by', 'deleted_by INT UNSIGNED NULL');
    $add('conversations', 'updated_at', 'updated_at DATETIME NULL');
    $add('conversations', 'last_visitor_message_id', 'last_visitor_message_id BIGINT UNSIGNED NOT NULL DEFAULT 0');
    $add('conversations', 'agent_read_id', 'agent_read_id BIGINT UNSIGNED NOT NULL DEFAULT 0');
    $add('conversations', 'visitor_read_id', 'visitor_read_id BIGINT UNSIGNED NOT NULL DEFAULT 0');
    $idx('conversations', 'idx_active', 'KEY idx_active (project_id, deleted_at, last_message_at)');
    $idx('conversations', 'idx_deleted', 'KEY idx_deleted (deleted_at)');

    // messages: idempotency key for retries
    $add('messages', 'client_id', 'client_id VARCHAR(40) NULL');
    $idx('messages', 'uq_client', 'UNIQUE KEY uq_client (conversation_id, client_id)');

    // users: notification preferences (shared across devices)
    $add('users', 'prefs_json', 'prefs_json TEXT NULL');

    // login throttling per IP (password spraying)
    $idx('login_attempts', 'idx_ip', 'KEY idx_ip (ip_address, created_at)');

    db()->exec("CREATE TABLE IF NOT EXISTS conversation_events (
        id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        conversation_id INT UNSIGNED NOT NULL,
        user_id         INT UNSIGNED NULL,
        actor_name      VARCHAR(100) NULL,
        type            VARCHAR(32) NOT NULL,
        detail          VARCHAR(255) NULL,
        created_at      DATETIME NOT NULL,
        KEY idx_conv (conversation_id, id),
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

    db()->exec("CREATE TABLE IF NOT EXISTS conversation_viewers (
        conversation_id INT UNSIGNED NOT NULL,
        user_id         INT UNSIGNED NOT NULL,
        joined_at       DATETIME NOT NULL,
        last_seen_at    DATETIME NOT NULL,
        typing_at       DATETIME NULL,
        PRIMARY KEY (conversation_id, user_id),
        KEY idx_seen (last_seen_at),
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

    // Lets a retried first message find the conversation it already created.
    $idx('messages', 'idx_client', 'KEY idx_client (client_id)');

    // Who deleted / restored / purged what. Kept even after a purge.
    db()->exec("CREATE TABLE IF NOT EXISTS audit_log (
        id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        user_id     INT UNSIGNED NULL,
        actor_name  VARCHAR(100) NULL,
        action      VARCHAR(40) NOT NULL,
        target      VARCHAR(60) NOT NULL,
        detail      VARCHAR(500) NULL,
        created_at  DATETIME NOT NULL,
        KEY idx_created (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

    // Backfill from existing data
    db()->exec("UPDATE conversations c SET
        updated_at = COALESCE(updated_at, last_message_at),
        last_visitor_message_id = COALESCE((SELECT MAX(m.id) FROM messages m WHERE m.conversation_id = c.id AND m.sender = 'visitor'), 0)");
    db()->exec("UPDATE conversations c SET agent_read_id = COALESCE((SELECT MAX(m.id) FROM messages m WHERE m.conversation_id = c.id), 0)
                WHERE unread_for_agent = 0 AND agent_read_id = 0");
    db()->exec("UPDATE conversations c SET visitor_read_id = COALESCE((SELECT MAX(m.id) FROM messages m WHERE m.conversation_id = c.id), 0)
                WHERE unread_for_visitor = 0 AND visitor_read_id = 0");
}

/**
 * v3: v1 stored "Chat closed by <agent>" as visible system messages; move them into
 * the internal activity log. Indexes for the heartbeat's unread/alert queries.
 */
function migrate_v3(): void
{
    $rows = q("SELECT m.id, m.conversation_id, m.user_id, m.body, m.created_at, u.name
               FROM messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.sender = 'system'")->fetchAll();
    foreach ($rows as $r) {
        $type = stripos((string)$r['body'], 'reopen') !== false ? 'reopened' : (stripos((string)$r['body'], 'closed') !== false ? 'closed' : null);
        $actor = $r['name'] ?? (preg_match('/ by (.+)$/', (string)$r['body'], $mm) ? mb_substr($mm[1], 0, 100) : null);
        db()->beginTransaction(); // move = insert + delete, all or nothing
        q('INSERT INTO conversation_events (conversation_id, user_id, actor_name, type, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            [$r['conversation_id'], $r['user_id'], $actor, $type ?? 'note', $type ? null : mb_substr((string)$r['body'], 0, 255), $r['created_at']]);
        q('DELETE FROM messages WHERE id = ?', [$r['id']]);
        db()->commit();
    }
    if (!index_exists('conversations', 'idx_alert')) {
        db()->exec('ALTER TABLE conversations ADD KEY idx_alert (project_id, deleted_at, last_visitor_message_id)');
    }
    if (!index_exists('conversations', 'idx_unread')) {
        db()->exec('ALTER TABLE conversations ADD KEY idx_unread (project_id, deleted_at, unread_for_agent)');
    }
}

/** v4: push notifications (phones and closed browsers). One row per browser / phone that turned them on. */
function migrate_v4(): void
{
    db()->exec("CREATE TABLE IF NOT EXISTS push_subscriptions (
        id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        user_id       INT UNSIGNED NOT NULL,
        endpoint_hash CHAR(64) NOT NULL,
        endpoint      VARCHAR(1000) NOT NULL,
        p256dh        VARCHAR(120) NOT NULL,
        auth          VARCHAR(40) NOT NULL,
        user_agent    VARCHAR(255) NULL,
        fail_count    SMALLINT UNSIGNED NOT NULL DEFAULT 0,
        created_at    DATETIME NOT NULL,
        updated_at    DATETIME NOT NULL,
        last_push_at  DATETIME NULL,
        UNIQUE KEY uq_endpoint (endpoint_hash),
        KEY idx_user (user_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
}

/** v5: visitor details (journey, IP facts, bot-check result), block list, IP lookup cache. */
function migrate_v5(): void
{
    foreach ([
        'visitor_info'    => 'visitor_info MEDIUMTEXT NULL',
        'visitor_seen_at' => 'visitor_seen_at DATETIME NULL',
        'ip_info'         => 'ip_info TEXT NULL',
        'trust_json'      => 'trust_json TEXT NULL',
    ] as $col => $ddl) {
        if (!column_exists('conversations', $col)) {
            db()->exec("ALTER TABLE conversations ADD COLUMN $ddl");
        }
    }
    db()->exec("CREATE TABLE IF NOT EXISTS blocklist (
        id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        kind            ENUM('ip','email') NOT NULL,
        value           VARCHAR(190) NOT NULL,
        reason          VARCHAR(255) NULL,
        created_by      INT UNSIGNED NULL,
        created_by_name VARCHAR(100) NULL,
        created_at      DATETIME NOT NULL,
        UNIQUE KEY uq_block (kind, value)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    db()->exec("CREATE TABLE IF NOT EXISTS ip_cache (
        ip         VARCHAR(45) NOT NULL PRIMARY KEY,
        data       TEXT NOT NULL,
        fetched_at DATETIME NOT NULL,
        KEY idx_fetched (fetched_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    // Websites and caches may serve the previous chat box (without the pass) for a while after
    // an upgrade: accept its chats for 3 days, marked in the visitor panel, so no lead is lost.
    db()->prepare("INSERT IGNORE INTO settings (name, value) VALUES ('pass_grace_until', ?)")->execute([(string)(time() + 3 * 86400)]);
}

/**
 * v6: chat handovers. An "offer" hands a chat to a colleague, who must accept it; a "request"
 * asks the agent who owns a chat to hand it over. Until accepted, the owner keeps the chat.
 */
function migrate_v6(): void
{
    db()->exec("CREATE TABLE IF NOT EXISTS chat_transfers (
        id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        conversation_id INT UNSIGNED NOT NULL,
        kind            ENUM('offer','request') NOT NULL,
        from_user_id    INT UNSIGNED NULL,
        to_user_id      INT UNSIGNED NOT NULL,
        created_by      INT UNSIGNED NOT NULL,
        decider_id      INT UNSIGNED NOT NULL,
        status          ENUM('pending','accepted','declined','cancelled','expired') NOT NULL DEFAULT 'pending',
        note            VARCHAR(255) NULL,
        created_at      DATETIME NOT NULL,
        decided_at      DATETIME NULL,
        decided_by      INT UNSIGNED NULL,
        KEY idx_conv (conversation_id, status),
        KEY idx_decider (decider_id, status),
        KEY idx_creator (created_by, decided_at),
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    // Rate limits count IPv6 visitors per /64 network; pushes are throttled per conversation.
    if (!column_exists('conversations', 'ip_bucket')) {
        db()->exec('ALTER TABLE conversations ADD COLUMN ip_bucket VARCHAR(64) NULL, ADD KEY idx_bucket (project_id, ip_bucket, created_at)');
        db()->exec('UPDATE conversations SET ip_bucket = ip_address WHERE ip_address NOT LIKE \'%:%\'');
    }
    if (!column_exists('conversations', 'last_push_at')) {
        db()->exec('ALTER TABLE conversations ADD COLUMN last_push_at DATETIME NULL');
    }
}

/**
 * v7: images uploaded for the chat box (avatar / logo, launcher picture). Kept in the database,
 * not as files, so a redeploy never loses them and nothing uploaded can ever run as code.
 */
function migrate_v7(): void
{
    db()->exec("CREATE TABLE IF NOT EXISTS images (
        id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        token      CHAR(24) NOT NULL,
        mime       VARCHAR(20) NOT NULL,
        width      SMALLINT UNSIGNED NOT NULL,
        height     SMALLINT UNSIGNED NOT NULL,
        data       MEDIUMBLOB NOT NULL,
        created_by INT UNSIGNED NULL,
        created_at DATETIME NOT NULL,
        UNIQUE KEY uq_token (token)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
}

/**
 * v8: "Keep me signed in". One row per device; the cookie holds a selector and a secret whose
 * SHA-256 is stored here, so a copy of the database cannot be used to sign in.
 */
function migrate_v8(): void
{
    db()->exec("CREATE TABLE IF NOT EXISTS remember_tokens (
        id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        user_id        INT UNSIGNED NOT NULL,
        selector       CHAR(24) NOT NULL,
        validator_hash CHAR(64) NOT NULL,
        pwv            CHAR(20) NOT NULL,
        created_at     DATETIME NOT NULL,
        last_used_at   DATETIME NOT NULL,
        expires_at     DATETIME NOT NULL,
        UNIQUE KEY uq_selector (selector),
        KEY idx_user (user_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
}

/**
 * v9: form before the chat (phone, speciality, the form message itself) and whether the
 * visitor has the chat box open / has left the website.
 */
function migrate_v9(): void
{
    if (!column_exists('conversations', 'visitor_phone')) {
        db()->exec('ALTER TABLE conversations ADD COLUMN visitor_phone VARCHAR(40) NULL, ADD COLUMN visitor_topic VARCHAR(100) NULL,
                    ADD COLUMN widget_open TINYINT(1) NULL, ADD COLUMN visitor_left_at DATETIME NULL');
    }
    if (!column_exists('messages', 'kind')) {
        db()->exec('ALTER TABLE messages ADD COLUMN kind VARCHAR(16) NULL');
    }
}

/**
 * v10: Live visitors. One row per browser per website, kept up to date by the chat box's light
 * check-in (every 25-60 s), so the team can see who is on the site now and invite them to chat.
 * Rows a day old are removed.
 */
function migrate_v10(): void
{
    db()->exec("CREATE TABLE IF NOT EXISTS live_visitors (
        id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        project_id      INT UNSIGNED NOT NULL,
        vid             CHAR(24) NOT NULL,
        conversation_id INT UNSIGNED NULL,
        ip_address      VARCHAR(45) NULL,
        ip_bucket       VARCHAR(45) NULL,
        user_agent      VARCHAR(255) NULL,
        page_url        VARCHAR(1000) NULL,
        page_title      VARCHAR(160) NULL,
        info_json       MEDIUMTEXT NULL,
        geo_json        VARCHAR(600) NULL,
        widget_open     TINYINT(1) NOT NULL DEFAULT 0,
        tab_hidden      TINYINT(1) NOT NULL DEFAULT 0,
        arrived_at      DATETIME NOT NULL,
        created_at      DATETIME NOT NULL,
        seen_at         DATETIME NOT NULL,
        left_at         DATETIME NULL,
        invite_body     VARCHAR(500) NULL,
        invite_by       INT UNSIGNED NULL,
        invite_at       DATETIME NULL,
        invite_state    VARCHAR(10) NULL,
        UNIQUE KEY uq_vid (project_id, vid),
        KEY idx_seen (project_id, seen_at),
        KEY idx_bucket (ip_bucket, created_at),
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
}

/** v11: leads get their own table, so deleting a chat never loses its lead. */
function migrate_v11(): void
{
    db()->exec("CREATE TABLE IF NOT EXISTS leads (
        id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        project_id      INT UNSIGNED NOT NULL,
        conversation_id INT UNSIGNED NULL,
        name            VARCHAR(100) NULL,
        email           VARCHAR(190) NULL,
        phone           VARCHAR(40) NULL,
        topic           VARCHAR(100) NULL,
        source          VARCHAR(190) NULL,
        page_url        VARCHAR(1000) NULL,
        location        VARCHAR(190) NULL,
        created_at      DATETIME NOT NULL,
        updated_at      DATETIME NOT NULL,
        UNIQUE KEY uq_conv (conversation_id),
        KEY idx_project (project_id, created_at),
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    migrate_v12(); // the practice name columns, which lead_sync() reads
    // Every chat that already has details becomes a lead, including chats in the Trash.
    $ids = q("SELECT id FROM conversations WHERE (visitor_email IS NOT NULL AND visitor_email <> '') OR (visitor_phone IS NOT NULL AND visitor_phone <> '') ORDER BY id")
        ->fetchAll(PDO::FETCH_COLUMN);
    foreach ($ids as $id) {
        lead_sync((int)$id);
    }
}

/** v12: the form asks for a practice name (typed by the visitor) instead of a speciality drop-down. */
function migrate_v12(): void
{
    if (!column_exists('conversations', 'visitor_practice')) {
        db()->exec('ALTER TABLE conversations ADD COLUMN visitor_practice VARCHAR(150) NULL AFTER visitor_topic');
    }
    if (!column_exists('leads', 'practice')) {
        db()->exec('ALTER TABLE leads ADD COLUMN practice VARCHAR(150) NULL AFTER topic');
    }
}
