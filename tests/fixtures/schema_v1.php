<?php
/** Database schema (spec section 5) + a settings table for dashboard branding. */
return [
"CREATE TABLE IF NOT EXISTS users (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name          VARCHAR(100) NOT NULL,
  email         VARCHAR(190) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role          ENUM('admin','agent') NOT NULL DEFAULT 'agent',
  is_away       TINYINT(1) NOT NULL DEFAULT 0,
  last_seen_at  DATETIME NULL,
  created_at    DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",

"CREATE TABLE IF NOT EXISTS projects (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name             VARCHAR(100) NOT NULL,
  public_key       CHAR(27) NOT NULL UNIQUE,
  allowed_domains  VARCHAR(500) NOT NULL DEFAULT '',
  brand_color      CHAR(7) NOT NULL DEFAULT '#6A36AE',
  header_title     VARCHAR(100) NOT NULL,
  welcome_message  VARCHAR(500) NOT NULL,
  away_message     VARCHAR(500) NOT NULL,
  ask_details      ENUM('off','optional','required') NOT NULL DEFAULT 'optional',
  position         ENUM('right','left') NOT NULL DEFAULT 'right',
  theme_json       TEXT NULL,
  is_active        TINYINT(1) NOT NULL DEFAULT 1,
  created_at       DATETIME NOT NULL,
  updated_at       DATETIME NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",

"CREATE TABLE IF NOT EXISTS project_users (
  project_id INT UNSIGNED NOT NULL,
  user_id    INT UNSIGNED NOT NULL,
  PRIMARY KEY (project_id, user_id),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id)    REFERENCES users(id)    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",

"CREATE TABLE IF NOT EXISTS conversations (
  id                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  project_id          INT UNSIGNED NOT NULL,
  visitor_token       CHAR(64) NOT NULL,
  visitor_name        VARCHAR(100) NULL,
  visitor_email       VARCHAR(190) NULL,
  page_url            VARCHAR(1000) NULL,
  referrer            VARCHAR(1000) NULL,
  ip_address          VARCHAR(45) NULL,
  user_agent          VARCHAR(255) NULL,
  status              ENUM('open','closed') NOT NULL DEFAULT 'open',
  assigned_user_id    INT UNSIGNED NULL,
  unread_for_agent    SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  unread_for_visitor  SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  last_message_at     DATETIME NOT NULL,
  created_at          DATETIME NOT NULL,
  UNIQUE KEY uq_visitor (project_id, visitor_token),
  KEY idx_inbox (project_id, status, last_message_at),
  KEY idx_ip (project_id, ip_address, created_at),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",

"CREATE TABLE IF NOT EXISTS messages (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  conversation_id  INT UNSIGNED NOT NULL,
  sender           ENUM('visitor','agent','system') NOT NULL,
  user_id          INT UNSIGNED NULL,
  body             TEXT NOT NULL,
  created_at       DATETIME NOT NULL,
  KEY idx_thread (conversation_id, id),
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",

"CREATE TABLE IF NOT EXISTS login_attempts (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  email       VARCHAR(190) NOT NULL,
  ip_address  VARCHAR(45) NOT NULL,
  created_at  DATETIME NOT NULL,
  KEY idx_lookup (email, ip_address, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",

"CREATE TABLE IF NOT EXISTS settings (
  name   VARCHAR(64) NOT NULL PRIMARY KEY,
  value  TEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
];
