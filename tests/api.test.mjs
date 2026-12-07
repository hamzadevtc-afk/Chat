// API / backend tests. Run: node --test tests/api.test.mjs   (see tests/README.md)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import { freshInstall, Client, Visitor, sql, one, sleep, writeConfig, startServer, ROOT, PUSH_PORT } from './lib.mjs';

let E, admin, sam, kim, olly, base;
const ORIGIN = 'https://www.example.test';

before(async () => {
  E = await freshInstall();
  base = E.server.url;
  admin = new Client(base); sam = new Client(base); kim = new Client(base); olly = new Client(base);
  await admin.login('admin@example.test', 'adminpass123');
  await sam.login('sam@example.test', 'agentpass123');
  await kim.login('kim@example.test', 'agentpass123');
  await olly.login('olly@example.test', 'agentpass123');
});
after(() => {
  E.server.stop();
  assert.deepEqual(E.server.errors, [], 'PHP warnings/errors during the run');
});

/* ---------------- install + schema ---------------- */
test('installer ran migrations to the latest schema', () => {
  assert.equal(one(E.cfg, "SELECT value FROM settings WHERE name='schema_version'").value, '4');
  for (const t of ['conversation_events', 'conversation_viewers', 'audit_log']) {
    assert.equal(sql(E.cfg, `SHOW TABLES LIKE '${t}'`).length, 1, t);
  }
});
test('installer refuses to run twice', async () => {
  const r = await new Client(base).req('/install.php');
  assert.equal(r.status, 403);
});

/* ---------------- widget API: access control ---------------- */
test('widget config: allowed origin, foreign origin and suffix spoof', async () => {
  assert.equal((await new Visitor(base, E.keys.Alpha, ORIGIN).call('config')).status, 200);
  assert.equal((await new Visitor(base, E.keys.Alpha, 'https://evil.test').call('config')).status, 403);
  assert.equal((await new Visitor(base, E.keys.Alpha, 'https://example.test.evil.com').call('config')).status, 403);
  assert.equal((await new Visitor(base, 'pk_cccccccccccccccccccccccc', ORIGIN).call('config')).status, 404);
  const cfg = (await new Visitor(base, E.keys.Alpha, ORIGIN).call('config')).json.config;
  assert.equal(cfg.greeting_enabled, 'on');
  assert.match(cfg.greeting_text, /We're here to help/);
});

/* ---------------- persistence + idempotency ---------------- */
test('send is idempotent: a retried client_id stores the message once', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.1.0.1');
  const a = await v.send('first message', { client_id: 'retry-test-0001' });
  assert.equal(a.status, 200);
  // Retry before the visitor got its token (response lost): same conversation, same message.
  const tokenless = new Visitor(base, E.keys.Alpha, ORIGIN, '10.1.0.1');
  const b = await tokenless.send('first message', { client_id: 'retry-test-0001' });
  assert.equal(b.json.duplicate, true);
  assert.equal(b.json.token, a.json.token);
  assert.equal(b.json.message.id, a.json.message.id);
  // Retry with the token.
  const c = await v.send('first message', { client_id: 'retry-test-0001' });
  assert.equal(c.json.message.id, a.json.message.id);
  const n = one(E.cfg, "SELECT COUNT(*) n FROM messages WHERE client_id='retry-test-0001'").n;
  assert.equal(+n, 1);
  // Concurrent identical retries.
  const rs = await Promise.all([1, 2, 3, 4].map(() => v.send('burst', { client_id: 'retry-burst-0002' })));
  assert.ok(rs.every(r => r.status === 200));
  assert.equal(new Set(rs.map(r => r.json.message.id)).size, 1);
  assert.equal(+one(E.cfg, "SELECT COUNT(*) n FROM messages WHERE client_id='retry-burst-0002'").n, 1);
});

test('rejects malformed client ids, empty and oversized messages', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.1.0.2');
  assert.equal((await v.send('x', { client_id: 'bad id!' })).status, 422);
  assert.equal((await v.send('   ')).status, 422);
  assert.equal((await v.send('x'.repeat(2001))).status, 422);
});

test('history: latest page of 50, older pages on demand, nothing lost', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.1.0.3');
  await v.send('m0');
  const cid = one(E.cfg, `SELECT conversation_id c FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.visitor_token='${v.token}' LIMIT 1`).c;
  sql(E.cfg, `INSERT INTO messages (conversation_id, sender, body, created_at) WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < 64) SELECT ${cid}, 'visitor', CONCAT('bulk ', n), UTC_TIMESTAMP() FROM s`);
  const p = await v.poll();
  assert.equal(p.json.messages.length, 50);
  assert.equal(p.json.has_more, true);
  const h = await v.call('history', { token: v.token, before_id: p.json.messages[0].id });
  assert.equal(h.json.messages.length, 15);
  assert.equal(h.json.has_more, false);
  const all = [...h.json.messages, ...p.json.messages].map(m => m.id);
  assert.equal(new Set(all).size, 65);
  // Dashboard paging too
  const d1 = await admin.api('messages', { conversation_id: cid });
  assert.equal(d1.json.messages.length, 50);
  assert.equal(d1.json.has_more_before, true);
  const d2 = await admin.api('messages', { conversation_id: cid, before_id: d1.json.messages[0].id });
  assert.equal(d2.json.messages.length, 15);
});

test('rate limits still apply (20 msgs/min per chat, 5 new chats/hour per IP)', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.9.9');
  for (let i = 0; i < 20; i++) assert.equal((await v.send('spam ' + i)).status, 200);
  assert.equal((await v.send('spam 21')).status, 429);
  for (let i = 0; i < 4; i++) assert.equal((await new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.9.9').send('new ' + i)).status, 200);
  assert.equal((await new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.9.9').send('sixth')).status, 429);
});

/* ---------------- dashboard API: auth + RBAC ---------------- */
test('dashboard API requires login, CSRF and the right method', async () => {
  assert.equal((await new Client(base).api('heartbeat', {}, 'POST')).status, 401);
  const noCsrf = await admin.req('/admin/api.php?action=heartbeat', { method: 'POST', form: {} });
  assert.equal(noCsrf.status, 403);
  assert.equal((await admin.api('reply', {})).status, 405);
  assert.equal((await admin.api('nope')).status, 400);
});

test('agents only reach their projects (missing and forbidden look the same)', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.2.0.1');
  await v.send('alpha visitor');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  assert.equal((await olly.api('messages', { conversation_id: cid })).status, 404);
  assert.equal((await olly.api('messages', { conversation_id: 999999 })).status, 404);
  assert.equal((await olly.api('reply', { conversation_id: cid, body: 'hi' }, 'POST')).status, 404);
  const list = await olly.api('conversations', { status: 'all' });
  assert.ok(list.json.conversations.every(c => c.project_id === E.pj.Beta));
  assert.equal((await olly.api('conversations', { project_id: E.pj.Alpha })).status, 404);
});

/* ---------------- notifications ---------------- */
test('heartbeat alerts: baseline, then exactly the new visitor message', async () => {
  const hb0 = await sam.api('heartbeat', {}, 'POST');
  const base0 = hb0.json.latest_visitor_id;
  assert.deepEqual(hb0.json.alerts, []); // first call: no backlog flood
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.3.0.1');
  const s = await v.send('Need help with billing');
  const hb1 = await sam.api('heartbeat', { since: base0 }, 'POST');
  const a = hb1.json.alerts.find(x => x.message_id === s.json.message.id);
  assert.ok(a, 'alert for the new message');
  assert.equal(a.preview, 'Need help with billing');
  // Another agent on the same project gets it too; an agent without access does not.
  assert.ok((await kim.api('heartbeat', { since: base0 }, 'POST')).json.alerts.some(x => x.message_id === s.json.message.id));
  assert.ok(!(await olly.api('heartbeat', { since: base0 }, 'POST')).json.alerts.some(x => x.message_id === s.json.message.id));
  // Already-alerted id → nothing new.
  assert.equal((await sam.api('heartbeat', { since: hb1.json.latest_visitor_id }, 'POST')).json.alerts.length, 0);
  assert.ok(hb1.json.unread_chats >= 1);
});

test('notification preferences are validated and stored per user', async () => {
  const r = await sam.api('set_prefs', { sound: 0, volume: 150, tone: 'siren', desktop: 1, only_mine: 1, repeat: 0 }, 'POST');
  assert.deepEqual(r.json.prefs, { sound: false, volume: 100, tone: 'chime', desktop: true, only_mine: true, repeat: false });
  assert.equal((await kim.api('heartbeat', {}, 'POST')).json.prefs.repeat, true, '"keep ringing until read" is on by default');
  const hb = await sam.api('heartbeat', {}, 'POST');
  assert.equal(hb.json.prefs.volume, 100);
  assert.equal((await kim.api('heartbeat', {}, 'POST')).json.prefs.volume, 70, 'other users keep defaults');
  await sam.api('set_prefs', { sound: 1, volume: 70, only_mine: 0, repeat: 1 }, 'POST');
});

/* ---------------- presence, activity log, typing, read receipts ---------------- */
test('presence + activity log: joined, typing, left — no duplicate events', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.4.0.1');
  await v.send('hello?');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  await Promise.all([1, 2, 3].map(() => sam.api('heartbeat', { viewing: cid }, 'POST'))); // parallel tabs
  const m = await kim.api('messages', { conversation_id: cid });
  assert.deepEqual(m.json.viewers.map(x => x.name), ['Sam Agent']);
  assert.equal(m.json.events.filter(e => e.type === 'joined' && e.actor === 'Sam Agent').length, 1);
  // typing is visible to other agents and (anonymously) to the visitor
  await sam.api('heartbeat', { viewing: cid, typing: 1 }, 'POST');
  assert.equal((await kim.api('messages', { conversation_id: cid })).json.viewers[0].typing, true);
  assert.equal((await v.poll()).json.typing, true);
  // a hidden tab (no `viewing` param) does not make Sam leave
  await sam.api('heartbeat', {}, 'POST');
  assert.equal((await kim.api('messages', { conversation_id: cid })).json.viewers.length, 1);
  // another tab / page reporting a different (or no) conversation does not make Sam leave this one
  await sam.api('heartbeat', { viewing: 0 }, 'POST');
  assert.equal((await kim.api('messages', { conversation_id: cid })).json.viewers.length, 1);
  // explicit leave logs "left" exactly once, even when sent twice (e.g. beacon + fetch)
  await Promise.all([sam.api('leave', { conversation_id: cid }, 'POST'), sam.api('leave', { conversation_id: cid }, 'POST')]);
  const ev = (await kim.api('messages', { conversation_id: cid })).json.events;
  assert.equal(ev.filter(e => e.type === 'left' && e.actor === 'Sam Agent').length, 1);
  assert.equal((await v.poll()).json.typing, false);
});

/* ---------------- round 2 findings ---------------- */
test('Trash is admin-only through the API too', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.0.1');
  await v.send('trash me');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  assert.equal((await admin.api('delete_conversation', { conversation_id: cid }, 'POST')).status, 200);
  assert.equal((await sam.api('conversations', { status: 'trash' })).status, 403);
  assert.equal((await sam.api('messages', { conversation_id: cid })).status, 409);
  assert.equal((await admin.api('messages', { conversation_id: cid })).status, 200);
});

test('replying over a colleague\'s assignment needs force; retries after delete return the stored reply', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.0.2');
  await v.send('who helps me?');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  assert.equal((await sam.api('reply', { conversation_id: cid, body: 'Sam here', client_id: 'r2-sam-0001' }, 'POST')).status, 200);
  const r = await kim.api('reply', { conversation_id: cid, body: 'Kim too', client_id: 'r2-kim-0001' }, 'POST');
  assert.equal(r.status, 409);
  assert.equal(r.json.assigned_to, 'Sam Agent');
  assert.equal((await kim.api('reply', { conversation_id: cid, body: 'Kim too', client_id: 'r2-kim-0001', force: 1 }, 'POST')).status, 200);
  await admin.api('delete_conversation', { conversation_id: cid }, 'POST');
  const again = await sam.api('reply', { conversation_id: cid, body: 'Sam here', client_id: 'r2-sam-0001' }, 'POST');
  assert.equal(again.status, 200);
  assert.equal(again.json.duplicate, true);
  assert.equal(+one(E.cfg, `SELECT COUNT(*) n FROM messages WHERE conversation_id=${cid} AND sender='agent'`).n, 2);
});

test('owner warning: not for admins, once per acknowledgement, not when the owner is away', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.0.5');
  await v.send('owner rules');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  await sam.api('reply', { conversation_id: cid, body: 'mine now', client_id: 'r3-sam-0001' }, 'POST');
  assert.equal((await admin.api('reply', { conversation_id: cid, body: 'admin note', client_id: 'r3-adm-0001' }, 'POST')).status, 200);
  assert.equal((await kim.api('reply', { conversation_id: cid, body: 'k1', client_id: 'r3-kim-0001' }, 'POST')).status, 409);
  assert.equal((await kim.api('reply', { conversation_id: cid, body: 'k1', client_id: 'r3-kim-0001', ack_owner: 1 }, 'POST')).status, 200);
  assert.equal((await kim.api('reply', { conversation_id: cid, body: 'k2', client_id: 'r3-kim-0002', ack_owner: 1 }, 'POST')).status, 200);
  sql(E.cfg, "UPDATE users SET is_away=1 WHERE name='Sam Agent'");
  assert.equal((await kim.api('reply', { conversation_id: cid, body: 'k3', client_id: 'r3-kim-0003' }, 'POST')).status, 200);
  sql(E.cfg, "UPDATE users SET is_away=0 WHERE name='Sam Agent'");
});

test('a lost first-send response retried after an agent replied finds the same conversation', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.0.6');
  const r1 = await v.send('lost response', { client_id: 'r3-lost-0001' });
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${r1.json.token}'`).id;
  await sam.api('reply', { conversation_id: cid, body: 'hello?', client_id: 'r3-sam-0002' }, 'POST');
  const retry = new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.0.6'); // never got the token
  const r2 = await retry.send('lost response', { client_id: 'r3-lost-0001' });
  assert.equal(r2.json.duplicate, true);
  assert.equal(r2.json.token, r1.json.token);
  assert.equal(+one(E.cfg, "SELECT COUNT(*) n FROM messages WHERE client_id='r3-lost-0001'").n, 1);
});

test('removing an agent from a project releases their conversations', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.0.3');
  await v.send('assign me');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  const kimId = +one(E.cfg, "SELECT id FROM users WHERE name='Kim Agent'").id;
  const alpha = +one(E.cfg, "SELECT id FROM projects WHERE name='Alpha'").id;
  await kim.api('assign', { conversation_id: cid, user_id: kimId }, 'POST');
  sql(E.cfg, `DELETE FROM project_users WHERE user_id=${kimId} AND project_id=${alpha}`);
  // any users/projects save runs the release; call it the way the admin UI does
  execFileSync('php', ['-r', `require '${join(ROOT, 'includes', 'bootstrap.php')}'; echo release_orphaned_assignments(null);`], { env: { ...process.env, LC_CONFIG: E.cfg } });
  assert.equal(one(E.cfg, `SELECT assigned_user_id a FROM conversations WHERE id=${cid}`).a, null);
  const ev = (await admin.api('messages', { conversation_id: cid })).json.events;
  assert.ok(ev.some(e => e.type === 'unassigned' && /Kim Agent/.test(e.detail)));
  sql(E.cfg, `INSERT INTO project_users (project_id, user_id) VALUES (${alpha}, ${kimId})`);
});

test('concurrent retries of a first message (no token) create one conversation', async () => {
  const mk = () => new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.0.4');
  const a = mk(), b = mk(), c = mk();
  const res = await Promise.all([a, b, c].map(x => x.send('only once', { client_id: 'r2-first-0001' })));
  const tokens = new Set(res.map(r => r.json.token));
  assert.equal(tokens.size, 1);
  assert.equal(+one(E.cfg, "SELECT COUNT(*) n FROM messages WHERE client_id='r2-first-0001'").n, 1);
});

test('stale viewers are pruned and logged as left', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.4.0.2');
  await v.send('stale test');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  await kim.api('heartbeat', { viewing: cid }, 'POST');
  sql(E.cfg, `UPDATE conversation_viewers SET last_seen_at = UTC_TIMESTAMP() - INTERVAL 5 MINUTE WHERE conversation_id=${cid}`);
  await sam.api('heartbeat', {}, 'POST');
  const ev = (await admin.api('messages', { conversation_id: cid })).json.events;
  assert.equal(ev.filter(e => e.type === 'left').length, 1);
  assert.equal(+one(E.cfg, `SELECT COUNT(*) n FROM conversation_viewers WHERE conversation_id=${cid}`).n, 0);
});

test('read receipts: agent read → visitor sees Seen; visitor read → agent sees Seen', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.4.0.3');
  const s = await v.send('can you read me');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  assert.ok((await v.poll()).json.agent_read_id < s.json.message.id);
  await sam.api('messages', { conversation_id: cid });
  assert.ok((await v.poll()).json.agent_read_id >= s.json.message.id);
  const r = await sam.api('reply', { conversation_id: cid, body: 'yes', client_id: 'readrcpt-0001' }, 'POST');
  assert.ok((await sam.api('messages', { conversation_id: cid })).json.conversation.visitor_read_id < r.json.message.id);
  await v.poll({ seen: 1 });
  assert.ok((await sam.api('messages', { conversation_id: cid })).json.conversation.visitor_read_id >= r.json.message.id);
});

/* ---------------- replies: idempotency, conflicts, assignment ---------------- */
test('agent reply is idempotent and refuses to answer over a colleague', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.5.0.1');
  await v.send('who will answer?');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  const m0 = await kim.api('messages', { conversation_id: cid });
  const seenId = m0.json.messages.at(-1).id;
  const r1 = await sam.api('reply', { conversation_id: cid, body: 'Sam here', client_id: 'samreply-0001', last_seen_id: seenId }, 'POST');
  const r1b = await sam.api('reply', { conversation_id: cid, body: 'Sam here', client_id: 'samreply-0001', last_seen_id: seenId }, 'POST');
  assert.equal(r1b.json.duplicate, true);
  assert.equal(r1b.json.message.id, r1.json.message.id);
  // Kim composed against an older view → conflict, not a double answer
  const k = await kim.api('reply', { conversation_id: cid, body: 'Kim here', client_id: 'kimreply-0001', last_seen_id: seenId }, 'POST');
  assert.equal(k.status, 409);
  assert.deepEqual(k.json.replied_by, ['Sam Agent']);
  assert.equal(+one(E.cfg, `SELECT COUNT(*) n FROM messages WHERE client_id='kimreply-0001'`).n, 0);
  const kf = await kim.api('reply', { conversation_id: cid, body: 'Kim here', client_id: 'kimreply-0001', last_seen_id: seenId, force: 1 }, 'POST');
  assert.equal(kf.status, 200);
  // first reply auto-assigns + logs events
  const d = (await admin.api('messages', { conversation_id: cid })).json;
  assert.equal(d.conversation.assigned_to, 'Sam Agent');
  assert.ok(d.events.some(e => e.type === 'assigned' && e.detail === 'Sam Agent'));
  assert.equal(d.events.filter(e => e.type === 'replied').length, 2); // Sam + Kim, once each
});

test('assignment rules: agents take or release only; admins assign; stale changes refused', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.5.0.2');
  await v.send('assign me');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  assert.equal((await sam.api('assign', { conversation_id: cid, user_id: E.ids.sam, expect: 0 }, 'POST')).status, 200);
  assert.equal((await kim.api('assign', { conversation_id: cid, user_id: E.ids.kim }, 'POST')).status, 403);
  assert.equal((await kim.api('assign', { conversation_id: cid, user_id: 0 }, 'POST')).status, 403);
  assert.equal((await admin.api('assign', { conversation_id: cid, user_id: E.ids.kim, expect: 0 }, 'POST')).status, 409);
  assert.equal((await admin.api('assign', { conversation_id: cid, user_id: E.ids.olly }, 'POST')).status, 422, 'olly has no access to Alpha');
  assert.equal((await admin.api('assign', { conversation_id: cid, user_id: E.ids.kim, expect: E.ids.sam }, 'POST')).status, 200);
  assert.equal((await kim.api('assign', { conversation_id: cid, user_id: 0 }, 'POST')).status, 200);
  const ev = (await admin.api('messages', { conversation_id: cid })).json.events.map(e => e.type + ':' + (e.detail || ''));
  assert.deepEqual(ev.filter(x => /assigned/.test(x)), ['assigned:Sam Agent', 'assigned:Kim Agent', 'unassigned:Kim Agent']);
  const mine = await sam.api('conversations', { status: 'unassigned', project_id: E.pj.Alpha });
  assert.ok(mine.json.conversations.some(c => c.id === cid));
});

test('close/reopen are activity events, not visitor-visible system messages', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.5.0.3');
  await v.send('close me');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  await sam.api('set_status', { conversation_id: cid, status: 'closed' }, 'POST');
  await sam.api('set_status', { conversation_id: cid, status: 'closed' }, 'POST'); // no-op, no duplicate event
  const p = await v.poll();
  assert.equal(p.json.status, 'closed');
  assert.ok(p.json.messages.every(m => m.sender !== 'system'));
  const ev = (await admin.api('messages', { conversation_id: cid })).json.events;
  assert.equal(ev.filter(e => e.type === 'closed').length, 1);
  await v.send('back again'); // visitor writing reopens it
  assert.equal((await v.poll()).json.status, 'open');
});

/* ---------------- soft delete / undo / purge ---------------- */
test('delete is soft, restorable, audited; purge needs trash + typed confirmation', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.6.0.1');
  await v.send('please keep my history');
  await v.send('second message');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  assert.equal((await sam.api('delete_conversation', { conversation_id: cid }, 'POST')).status, 403);
  const del = await admin.api('delete_conversation', { conversation_id: cid }, 'POST');
  assert.equal(del.status, 200);
  assert.equal(del.json.retention_days, 30);
  // data preserved
  assert.equal(+one(E.cfg, `SELECT COUNT(*) n FROM messages WHERE conversation_id=${cid}`).n, 2);
  // hidden from inbox + visitor + agents' replies
  assert.ok(!(await admin.api('conversations', { status: 'all' })).json.conversations.some(c => c.id === cid));
  assert.ok((await admin.api('conversations', { status: 'trash' })).json.conversations.some(c => c.id === cid && c.deleted_by === 'Ada Admin'));
  assert.equal((await v.poll()).status, 404);
  assert.equal((await sam.api('reply', { conversation_id: cid, body: 'x' }, 'POST')).status, 409);
  // undo
  assert.equal((await admin.api('restore_conversation', { conversation_id: cid }, 'POST')).status, 200);
  assert.equal((await v.poll()).json.messages.length, 2);
  const ev = (await admin.api('messages', { conversation_id: cid })).json.events.map(e => e.type);
  assert.ok(ev.includes('deleted') && ev.includes('restored'));
  // purge rules
  assert.equal((await admin.api('purge_conversation', { conversation_id: cid, confirm: 'DELETE' }, 'POST')).status, 409, 'not in trash');
  await admin.api('delete_conversation', { conversation_id: cid }, 'POST');
  assert.equal((await admin.api('purge_conversation', { conversation_id: cid }, 'POST')).status, 422);
  assert.equal((await sam.api('purge_conversation', { conversation_id: cid, confirm: 'DELETE' }, 'POST')).status, 403);
  assert.equal((await admin.api('purge_conversation', { conversation_id: cid, confirm: 'DELETE' }, 'POST')).status, 200);
  assert.equal(sql(E.cfg, `SELECT id FROM conversations WHERE id=${cid}`).length, 0);
  const audit = sql(E.cfg, `SELECT action, actor_name FROM audit_log WHERE target='conversation:${cid}' ORDER BY id`).map(a => a.action);
  assert.deepEqual(audit, ['delete', 'restore', 'delete', 'purge']);
  // visitor writing after a delete starts a NEW conversation; the deleted one stays deleted
});

test('visitor writing to a trashed conversation starts a new one', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.6.0.2');
  await v.send('one');
  const old = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  await admin.api('delete_conversation', { conversation_id: old }, 'POST');
  const r = await v.send('two');
  assert.equal(r.status, 200);
  assert.notEqual(r.json.token, undefined);
  const now = +one(E.cfg, `SELECT conversation_id c FROM messages WHERE id=${r.json.message.id}`).c;
  assert.notEqual(now, old);
  assert.ok(one(E.cfg, `SELECT deleted_at FROM conversations WHERE id=${old}`).deleted_at);
});

test('trash retention purges expired conversations and records it', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.6.0.3');
  await v.send('old');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  await admin.api('delete_conversation', { conversation_id: cid }, 'POST');
  sql(E.cfg, `UPDATE conversations SET deleted_at = UTC_TIMESTAMP() - INTERVAL 40 DAY WHERE id=${cid}`);
  sql(E.cfg, `DELETE FROM settings WHERE name='last_trash_purge'`);
  await admin.api('heartbeat', {}, 'POST');
  assert.equal(sql(E.cfg, `SELECT id FROM conversations WHERE id=${cid}`).length, 0);
  assert.equal(one(E.cfg, `SELECT action FROM audit_log WHERE target='conversation:${cid}' ORDER BY id DESC LIMIT 1`).action, 'purge_expired');
});

/* ---------------- push notifications (phone Home Screen app, closed browsers) ---------------- */
// A fake push service stands in for Apple's / Google's: it records each request, and the test
// decrypts it with the "phone's" private key exactly as the real phone would (RFC 8291).
function fakePhone(name) {
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return {
    name, ecdh, auth,
    endpoint: `http://127.0.0.1:${PUSH_PORT}/push/${name}`,
    sub() { return { endpoint: this.endpoint, p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') }; },
    decrypt(buf) {
      const hk = (salt, ikm, info, n) => crypto.createHmac('sha256', crypto.createHmac('sha256', salt).update(ikm).digest()).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, n);
      const salt = buf.subarray(0, 16), idlen = buf[20], asPub = buf.subarray(21, 21 + idlen), ct = buf.subarray(21 + idlen);
      const ikm = hk(auth, ecdh.computeSecret(asPub), Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), asPub]), 32);
      const d = crypto.createDecipheriv('aes-128-gcm', hk(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hk(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12));
      d.setAuthTag(ct.subarray(-16));
      const plain = Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]);
      assert.equal(plain.at(-1), 2, 'last-record delimiter');
      return JSON.parse(plain.subarray(0, -1).toString());
    },
  };
}
const pushInbox = [];
let pushServer, pushStatus = {};
const phones = { admin: fakePhone('admin'), sam: fakePhone('sam'), kim: fakePhone('kim'), olly: fakePhone('olly') };
async function pushesFor(fn) {
  pushInbox.length = 0;
  await fn();
  await sleep(150);
  const out = {};
  for (const p of pushInbox) (out[p.name] ||= []).push(p);
  return out;
}

test('push: setup fake push service', async () => {
  pushServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const name = req.url.split('/').pop();
      pushInbox.push({ name, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(pushStatus[name] || 201); res.end();
    });
  });
  await new Promise(r => pushServer.listen(PUSH_PORT, '127.0.0.1', r));
});

test('push: server key is stable; subscriptions are validated', async () => {
  const a = await sam.api('push_key'), b = await kim.api('push_key');
  assert.equal(a.status, 200);
  assert.match(a.json.key, /^[A-Za-z0-9_-]{87}$/);
  assert.equal(a.json.key, b.json.key);
  assert.equal((await new Client(base).api('push_key')).status, 401);
  const good = phones.sam.sub();
  assert.equal((await sam.req('/admin/api.php?action=push_subscribe', { method: 'POST', form: good })).status, 403, 'CSRF required');
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://evil.test/push', 'https://push.apple.com.evil.test/x', 'file:///etc/passwd']) {
    const r = await sam.api('push_subscribe', { ...good, endpoint }, 'POST');
    assert.equal(r.json.error, 'bad_endpoint', endpoint);
  }
  assert.equal((await sam.api('push_subscribe', { ...good, p256dh: 'AAAA' }, 'POST')).json.error, 'bad_keys');
  assert.equal((await sam.api('push_subscribe', { ...good, auth: '' }, 'POST')).json.error, 'bad_keys');
  // Real Apple / Google endpoints are accepted.
  const apple = await sam.api('push_subscribe', { ...good, endpoint: 'https://web.push.apple.com/QGx1yZ' }, 'POST');
  assert.equal(apple.status, 200);
  assert.equal((await sam.api('push_unsubscribe', { endpoint: 'https://web.push.apple.com/QGx1yZ' }, 'POST')).status, 200);
  assert.equal(one(E.cfg, "SELECT COUNT(*) n FROM push_subscriptions").n, 0);
});

test('push: a visitor message reaches every team member of that project, encrypted and signed', async () => {
  for (const [who, c] of [['admin', admin], ['sam', sam], ['kim', kim], ['olly', olly]]) {
    assert.equal((await c.api('push_subscribe', phones[who].sub(), 'POST')).status, 200);
  }
  const key = (await sam.api('push_key')).json.key;
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.77.0.1');
  const got = await pushesFor(() => v.send('Hello, is anyone there?', { name: 'Paula Push' }));
  assert.deepEqual(Object.keys(got).sort(), ['admin', 'kim', 'sam'], 'Alpha team only (not Olly, who works on Beta)');
  const cid = +one(E.cfg, "SELECT id FROM conversations WHERE visitor_name = 'Paula Push'").id;
  for (const [who, [p]] of Object.entries(got)) {
    assert.equal(p.headers['content-encoding'], 'aes128gcm');
    assert.equal(p.headers.urgency, 'high');
    assert.ok(+p.headers.ttl > 0);
    const msg = phones[who].decrypt(p.body);
    assert.equal(msg.title, 'Paula Push · Alpha');
    assert.equal(msg.body, 'Hello, is anyone there?');
    assert.equal(msg.url, 'inbox.php?c=' + cid);
    assert.ok(msg.badge >= 1);
    // VAPID: a JWT for this push service, signed with the key browsers subscribed with.
    const m = p.headers.authorization.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
    assert.ok(m, p.headers.authorization);
    assert.equal(m[4], key);
    const claims = JSON.parse(Buffer.from(m[2], 'base64url'));
    assert.equal(claims.aud, `http://127.0.0.1:${PUSH_PORT}`);
    assert.ok(claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 24 * 3600);
    assert.match(claims.sub, /^(mailto:|https:)/);
    const pub = Buffer.from(key, 'base64url');
    const jwk = { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') };
    assert.ok(crypto.verify('sha256', Buffer.from(m[1] + '.' + m[2]), { key: crypto.createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url')), 'JWT signature');
  }
});

test('push: no push to whoever is looking at the chat; "Only my chats" is honoured', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.77.0.2');
  await pushesFor(() => v.send('first', { name: 'Vera Viewer' }));
  const cid = +one(E.cfg, "SELECT id FROM conversations WHERE visitor_name = 'Vera Viewer'").id;
  // Sam has the chat open on screen.
  await sam.api('heartbeat', { viewing: cid, since: 0 }, 'POST');
  let got = await pushesFor(() => v.send('second'));
  assert.deepEqual(Object.keys(got).sort(), ['admin', 'kim']);
  // Kim only wants her own chats; this one goes to Sam.
  await sam.api('leave', { conversation_id: cid }, 'POST');
  await kim.api('set_prefs', { only_mine: 1 }, 'POST');
  await sam.api('assign', { conversation_id: cid, user_id: E.ids.sam }, 'POST');
  got = await pushesFor(() => v.send('third'));
  assert.deepEqual(Object.keys(got).sort(), ['admin', 'sam']);
  await kim.api('set_prefs', { only_mine: 0 }, 'POST');
});

test('push: a phone the push service no longer knows (410) is forgotten', async () => {
  pushStatus.kim = 410;
  await pushesFor(() => new Visitor(base, E.keys.Alpha, ORIGIN, '10.77.0.3').send('anyone?'));
  delete pushStatus.kim;
  assert.equal(one(E.cfg, `SELECT COUNT(*) n FROM push_subscriptions WHERE user_id = ${E.ids.kim}`).n, 0);
  assert.equal(one(E.cfg, `SELECT COUNT(*) n FROM push_subscriptions WHERE user_id = ${E.ids.sam}`).n, 1);
});

test('push: test notification goes to this device only; log out stops this device', async () => {
  const got = await pushesFor(async () => {
    const r = await sam.api('push_test', { endpoint: phones.sam.endpoint }, 'POST');
    assert.equal(r.json.sent, 1);
  });
  assert.deepEqual(Object.keys(got), ['sam']);
  assert.match(phones.sam.decrypt(got.sam[0].body).title, /Notifications are on/);
  assert.equal((await kim.api('push_test', {}, 'POST')).json.error, 'no_devices');
  // Another user's device can't be removed by someone else.
  await kim.api('push_unsubscribe', { endpoint: phones.sam.endpoint }, 'POST');
  assert.equal(one(E.cfg, `SELECT COUNT(*) n FROM push_subscriptions WHERE user_id = ${E.ids.sam}`).n, 1);
  // Logging out on a device (the dashboard sends that device's endpoint along) stops it.
  const c = new Client(base);
  await c.login('sam@example.test', 'agentpass123');
  await c.req('/admin/logout.php', { method: 'POST', form: { _csrf: c.csrf, push_endpoint: phones.sam.endpoint } });
  assert.equal(one(E.cfg, `SELECT COUNT(*) n FROM push_subscriptions WHERE user_id = ${E.ids.sam}`).n, 0);
  // A device moves to whoever subscribes it next (shared phone, new log in).
  await kim.api('push_subscribe', phones.admin.sub(), 'POST');
  assert.equal(one(E.cfg, `SELECT user_id FROM push_subscriptions WHERE endpoint = '${phones.admin.endpoint}'`).user_id, E.ids.kim);
  sql(E.cfg, 'DELETE FROM push_subscriptions');
  pushServer.close();
});

test('installable app: manifest, icons, service worker; login returns to the tapped chat', async () => {
  const m = await new Client(base).req('/admin/manifest.php');
  assert.equal(m.status, 200);
  assert.match(m.headers.get('content-type'), /application\/manifest\+json/);
  assert.equal(m.json.display, 'standalone');
  assert.equal(m.json.name, 'Test Chat');
  for (const ic of m.json.icons) assert.equal((await fetch(base + '/admin/' + ic.src)).status, 200, ic.src);
  assert.equal((await fetch(base + '/admin/sw.js')).status, 200);
  const login = await new Client(base).req('/admin/login.php');
  assert.match(login.text, /rel="manifest"/);
  assert.match(login.text, /rel="apple-touch-icon"/);
  // Tapping a notification while logged out: log in, then land on that chat.
  const c = new Client(base);
  assert.equal((await c.req('/admin/inbox.php?c=5')).headers.get('location'), 'login.php');
  await c.page('/admin/login.php');
  const r = await c.req('/admin/login.php', { method: 'POST', form: { _csrf: c.csrf, email: 'sam@example.test', password: 'agentpass123' } });
  assert.equal(r.headers.get('location'), 'inbox.php?c=5');
});

/* ---------------- auth hardening ---------------- */
test('logout needs POST + CSRF; GET does not log you out', async () => {
  const c = new Client(base);
  await c.login('kim@example.test', 'agentpass123');
  await c.req('/admin/logout.php');
  assert.equal((await c.api('heartbeat', {}, 'POST')).status, 200);
  await c.req('/admin/logout.php', { method: 'POST', form: { _csrf: c.csrf } });
  assert.equal((await c.api('heartbeat', {}, 'POST')).status, 401);
});

test('dashboard pages send anti-framing headers', async () => {
  const r = await admin.req('/admin/inbox.php');
  assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.match(r.headers.get('content-security-policy') || '', /frame-ancestors 'self'/);
});

test('login is throttled per IP across different emails (spraying)', async () => {
  const ip = { 'x-test-ip': '10.66.0.1' };
  for (let i = 0; i < 20; i++) {
    const c = new Client(base, ip);
    await c.page('/admin/login.php');
    await c.req('/admin/login.php', { method: 'POST', form: { _csrf: c.csrf, email: `nobody${i}@example.test`, password: 'wrong' } });
  }
  const c = new Client(base, ip);
  await c.page('/admin/login.php');
  const r = await c.req('/admin/login.php', { method: 'POST', form: { _csrf: c.csrf, email: 'admin@example.test', password: 'adminpass123' } });
  assert.match(r.text, /Too many failed attempts/);
  const other = new Client(base, { 'x-test-ip': '10.66.0.2' });
  await other.login('admin@example.test', 'adminpass123');
  assert.equal((await other.api('heartbeat', {}, 'POST')).status, 200);
});

/* ---------------- upgrade path from v1 ---------------- */
test('an existing v1 database upgrades itself on the first request, idempotently', async () => {
  const cfg = writeConfig('v1', 'lc_t_v1', 8096);
  const env = { ...process.env, LC_CONFIG: cfg };
  execFileSync('php', [join(ROOT, 'tests', 'sql.php'), '--create-db'], { env });
  execFileSync('php', [join(ROOT, 'tests', 'sql.php'), '--schema-v1'], { env });
  sql(cfg, `INSERT INTO projects (name, public_key, header_title, welcome_message, away_message, created_at) VALUES ('Old', 'pk_dddddddddddddddddddddddd', 'h', 'w', 'a', UTC_TIMESTAMP())`);
  sql(cfg, `INSERT INTO conversations (project_id, visitor_token, status, last_message_at, created_at) VALUES (1, REPEAT('a',64), 'open', UTC_TIMESTAMP(), UTC_TIMESTAMP())`);
  sql(cfg, `INSERT INTO messages (conversation_id, sender, body, created_at) VALUES (1, 'visitor', 'legacy hello', UTC_TIMESTAMP())`);
  // v1 put agent activity in the visible thread, with the agent's real name
  sql(cfg, `INSERT INTO messages (conversation_id, sender, body, created_at) VALUES (1, 'system', 'Chat closed by Old Agent', UTC_TIMESTAMP())`);
  const srv = await startServer(cfg, 8096);
  try {
    const v = new Visitor(srv.url, 'pk_dddddddddddddddddddddddd', 'https://anything.test');
    v.token = 'a'.repeat(64);
    const p = await v.poll();
    assert.equal(p.status, 200);
    assert.equal(p.json.messages[0].body, 'legacy hello');
    assert.equal(p.json.messages.length, 1, 'system line is no longer shown to the visitor');
    const ev = one(cfg, "SELECT type, actor_name FROM conversation_events WHERE conversation_id=1");
    assert.deepEqual([ev.type, ev.actor_name], ['closed', 'Old Agent']);
    assert.equal(one(cfg, "SELECT value FROM settings WHERE name='schema_version'").value, '4');
    assert.equal(+one(cfg, 'SELECT last_visitor_message_id x FROM conversations WHERE id=1').x, 1);
    // run the migration again from scratch: no errors, no duplicate indexes
    sql(cfg, "DELETE FROM settings WHERE name='schema_version'");
    assert.equal((await v.poll()).status, 200);
    assert.equal(sql(cfg, "SHOW INDEX FROM messages WHERE Key_name='uq_client'").length, 2);
    assert.deepEqual(srv.errors, []);
  } finally { srv.stop(); }
});
