// Shared test harness: throwaway database, PHP built-in server, cookie-aware HTTP client.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TMP = join(ROOT, 'tests', '.tmp');

const DB = {
  host: process.env.LC_TEST_DB_HOST || '127.0.0.1',
  port: +(process.env.LC_TEST_DB_PORT || 3306),
  user: process.env.LC_TEST_DB_USER || 'lc',
  pass: process.env.LC_TEST_DB_PASS ?? 'lcpass',
};

/** Port of the fake push service the push tests run (api.test.mjs). */
export const PUSH_PORT = 8199;
/** Port of the fake ipapi.is + Cloudflare Turnstile service (api.test.mjs). */
export const FAKE_PORT = 8198;

export function writeConfig(name, dbName, port) {
  mkdirSync(TMP, { recursive: true });
  const file = join(TMP, name + '.php');
  writeFileSync(file, `<?php return ${phpArray({
    db_host: DB.host, db_port: DB.port, db_name: dbName, db_user: DB.user, db_pass: DB.pass,
    base_url: `http://127.0.0.1:${port}`, client_ip_header: 'HTTP_X_TEST_IP', debug: false,
    push_test_receiver: `http://127.0.0.1:${PUSH_PORT}/push/`,
    min_chat_seconds: 0,
    housekeeping_every: 1,
    push_min_interval: 0,
    ip_lookup_url: `http://127.0.0.1:${FAKE_PORT}/ipapi/`,
    turnstile_verify_url: `http://127.0.0.1:${FAKE_PORT}/turnstile`,
  })};\n`);
  return file;
}
function phpArray(o) {
  return '[' + Object.entries(o).map(([k, v]) => `'${k}' => ${typeof v === 'string' ? `'${v.replace(/'/g, "\\'")}'` : typeof v === 'boolean' ? v : v}`).join(', ') + ']';
}

/** Run SQL against the test database; returns rows (or {affected}). */
export function sql(cfg, query) {
  const out = execFileSync('php', [join(ROOT, 'tests', 'sql.php'), query], { env: { ...process.env, LC_CONFIG: cfg } }).toString();
  return JSON.parse(out);
}
export const one = (cfg, q) => sql(cfg, q)[0];

export async function startServer(cfg, port) {
  const proc = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', ROOT], { env: { ...process.env, LC_CONFIG: cfg, PHP_CLI_SERVER_WORKERS: '8' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const errors = [];
  proc.stderr.on('data', d => {
    for (const line of d.toString().split('\n')) if (/PHP (Fatal|Warning|Parse|Notice|Deprecated)/.test(line)) errors.push(line);
  });
  for (let i = 0; i < 50; i++) {
    try { await fetch(`http://127.0.0.1:${port}/`); break; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  return { proc, errors, url: `http://127.0.0.1:${port}`, stop: () => proc.kill() };
}

/** Minimal cookie-jar HTTP client (one per simulated browser/agent). */
export class Client {
  constructor(base, headers = {}) { this.base = base; this.cookies = {}; this.headers = headers; this.csrf = ''; }
  async req(path, { method = 'GET', form, headers = {} } = {}) {
    const h = { ...this.headers, ...headers };
    const ck = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (ck) h.cookie = ck;
    let body;
    if (form) { body = new URLSearchParams(form).toString(); h['content-type'] = 'application/x-www-form-urlencoded'; }
    const r = await fetch(this.base + path, { method, headers: h, body, redirect: 'manual' });
    for (const c of r.headers.getSetCookie?.() || []) {
      const [kv] = c.split(';'); const i = kv.indexOf('=');
      this.cookies[kv.slice(0, i)] = kv.slice(i + 1);
    }
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, text, json, headers: r.headers };
  }
  async page(path) {
    const r = await this.req(path);
    const m = r.text.match(/name="csrf-token" content="([^"]+)"/) || r.text.match(/name="_csrf" value="([^"]+)"/);
    if (m) this.csrf = m[1];
    return r;
  }
  async login(email, password) {
    await this.page('/admin/login.php');
    const r = await this.req('/admin/login.php', { method: 'POST', form: { _csrf: this.csrf, email, password } });
    await this.page('/admin/index.php');
    return r;
  }
  api(action, params = {}, method = 'GET') {
    if (method === 'GET') return this.req(`/admin/api.php?action=${action}&` + new URLSearchParams(params), { headers: { 'x-csrf-token': this.csrf } });
    return this.req(`/admin/api.php?action=${action}`, { method: 'POST', form: params, headers: { 'x-csrf-token': this.csrf } });
  }
}

/** Widget API client (a visitor on a given website origin). */
export class Visitor {
  constructor(base, key, origin, ip = '10.0.0.1') { this.base = base; this.key = key; this.origin = origin; this.ip = ip; this.token = ''; }
  call(action, data) {
    const headers = { origin: this.origin, 'x-test-ip': this.ip };
    if (!data) return fetch(`${this.base}/api/widget.php?action=${action}&key=${this.key}`, { headers }).then(async r => ({ status: r.status, json: await r.json() }));
    const body = new URLSearchParams({ key: this.key, ...data }).toString();
    return fetch(`${this.base}/api/widget.php?action=${action}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body })
      .then(async r => ({ status: r.status, json: await r.json() }));
  }
  async send(body, extra = {}) {
    // A new chat needs the signed pass the chat box gets with its settings.
    if (!this.token && !('pass' in extra)) this.pass = (await this.call('config')).json.pass || '';
    const r = await this.call('send', { token: this.token, body, name: 'Test Visitor', email: 'visitor@example.test', ...(this.token ? {} : { pass: this.pass }), ...extra });
    if (r.json?.ok) this.token = r.json.token;
    return r;
  }
  poll(extra = {}) { return this.call('poll', { token: this.token, after_id: 0, ...extra }); }
}

/** Fresh database + installer run + seed data. Returns everything a test needs. */
export async function freshInstall({ name = 'main', db = 'lc_t_main', port = 8095 } = {}) {
  const cfg = writeConfig(name, db, port);
  execFileSync('php', [join(ROOT, 'tests', 'sql.php'), '--create-db'], { env: { ...process.env, LC_CONFIG: cfg } });
  const server = await startServer(cfg, port);
  // Run the real installer (exercises install.php + migrations).
  const inst = new Client(server.url);
  await inst.page('/install.php');
  const r = await inst.req('/install.php', { method: 'POST', form: { _csrf: inst.csrf, app_name: 'Test Chat', name: 'Ada Admin', email: 'admin@example.test', password: 'adminpass123' } });
  if (!/Installed/.test(r.text)) throw new Error('installer failed: ' + r.text.slice(0, 500));
  const hash = execFileSync('php', ['-r', 'echo password_hash("agentpass123", PASSWORD_DEFAULT);']).toString();
  sql(cfg, `INSERT INTO users (name, email, password_hash, role, created_at) VALUES
    ('Sam Agent', 'sam@example.test', '${hash}', 'agent', UTC_TIMESTAMP()),
    ('Kim Agent', 'kim@example.test', '${hash}', 'agent', UTC_TIMESTAMP()),
    ('Olly Outsider', 'olly@example.test', '${hash}', 'agent', UTC_TIMESTAMP())`);
  const theme = JSON.stringify({ greeting_delay: 1, sound: 'on' });
  sql(cfg, `INSERT INTO projects (name, public_key, allowed_domains, brand_color, header_title, welcome_message, away_message, ask_details, position, theme_json, is_active, created_at) VALUES
    ('Alpha', 'pk_aaaaaaaaaaaaaaaaaaaaaaaa', 'example.test,127.0.0.1', '#6A36AE', 'Chat with Alpha', 'Hello from Alpha', 'We are away', 'optional', 'right', '${theme}', 1, UTC_TIMESTAMP()),
    ('Beta',  'pk_bbbbbbbbbbbbbbbbbbbbbbbb', 'beta.test', '#1D4ED8', 'Chat with Beta', 'Hello from Beta', 'Away', 'off', 'left', NULL, 1, UTC_TIMESTAMP())`);
  const ids = Object.fromEntries(sql(cfg, 'SELECT id, email FROM users').map(u => [u.email.split('@')[0], +u.id]));
  const pj = Object.fromEntries(sql(cfg, 'SELECT id, name FROM projects').map(p => [p.name, +p.id]));
  sql(cfg, `INSERT INTO project_users (project_id, user_id) VALUES (${pj.Alpha}, ${ids.sam}), (${pj.Alpha}, ${ids.kim}), (${pj.Beta}, ${ids.olly})`);
  return { cfg, server, ids, pj, keys: { Alpha: 'pk_aaaaaaaaaaaaaaaaaaaaaaaa', Beta: 'pk_bbbbbbbbbbbbbbbbbbbbbbbb' } };
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const exists = existsSync;
