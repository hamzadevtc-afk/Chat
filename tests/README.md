# Automated tests

Two suites, both run against a real PHP server and a real MySQL/MariaDB database
(each run creates its own throw-away databases named `lc_t_*`).

| Suite | What it covers |
|---|---|
| `api.test.mjs` | HTTP API: auth, RBAC, CSRF, idempotent sends, conflicts, assignment, presence, activity log, soft delete / restore / purge, retention, paging, login throttling, v1 → v2 auto-migration |
| `e2e.test.mjs` | Real Chromium (Playwright): greeting bubble, multi-agent alerts (one per agent across tabs), presence/typing/Seen, offline retry, delete → Undo → purge, responsive matrix 320–1920 px, console errors. Screenshots go to `tests/artifacts/` |

## Requirements

- PHP 8.1+ CLI with `pdo_mysql` (the suites start `php -S` themselves)
- MySQL 8 / MariaDB 10.4+ and a user that may create databases matching `lc_t%`:

  ```sql
  CREATE USER 'lc'@'localhost' IDENTIFIED BY 'choose-a-password';
  GRANT ALL ON `lc\_t%`.* TO 'lc'@'localhost';
  ```
- Node 18+; Playwright with Chromium for the e2e suite (`npm i -D playwright && npx playwright install chromium`)

## Configuration (environment variables)

`LC_TEST_DB_HOST` (default `127.0.0.1`), `LC_TEST_DB_PORT` (3306), `LC_TEST_DB_USER` (`lc`), `LC_TEST_DB_PASS`.

The tests never touch your `config.php`: they write their own config under `tests/.tmp/`
and point the app at it with the `LC_CONFIG` environment variable.

## Run

```bash
node --test --test-concurrency=1 tests/api.test.mjs tests/e2e.test.mjs
```

`tests/.htaccess` blocks web access to this folder; you can also simply not upload `tests/` to production.
