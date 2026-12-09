// API / backend tests. Run: node --test tests/api.test.mjs   (see tests/README.md)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import { freshInstall, Client, Visitor, sql, one, sleep, writeConfig, startServer, ROOT, PUSH_PORT, FAKE_PORT } from './lib.mjs';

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
  assert.equal(one(E.cfg, "SELECT value FROM settings WHERE name='schema_version'").value, '12');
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

test('only the assigned agent can reply; retries after delete return the stored reply', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.0.2');
  await v.send('who helps me?');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  assert.equal((await sam.api('reply', { conversation_id: cid, body: 'Sam here', client_id: 'r2-sam-0001' }, 'POST')).status, 200);
  for (const [who, c] of [[kim, kim], [admin, admin]]) {
    const r = await who.api('reply', { conversation_id: cid, body: 'me too', client_id: 'r2-x-' + Math.random().toString(36).slice(2, 8), force: 1, ack_owner: 1 }, 'POST');
    assert.equal(r.status, 423, 'locked even with force');
    assert.equal(r.json.error, 'assigned_to_other');
    assert.equal(r.json.assigned_to, 'Sam Agent');
  }
  const k = (await kim.api('messages', { conversation_id: cid })).json.conversation;
  assert.equal(k.can_reply, false);
  assert.equal((await sam.api('messages', { conversation_id: cid })).json.conversation.can_reply, true);
  await admin.api('delete_conversation', { conversation_id: cid }, 'POST');
  const again = await sam.api('reply', { conversation_id: cid, body: 'Sam here', client_id: 'r2-sam-0001' }, 'POST');
  assert.equal(again.status, 200);
  assert.equal(again.json.duplicate, true);
  assert.equal(+one(E.cfg, `SELECT COUNT(*) n FROM messages WHERE conversation_id=${cid} AND sender='agent'`).n, 1);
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
  // Kim composed against an older view → refused: Sam's first reply made it his chat
  const k = await kim.api('reply', { conversation_id: cid, body: 'Kim here', client_id: 'kimreply-0001', last_seen_id: seenId }, 'POST');
  assert.equal(k.status, 409);
  assert.deepEqual(k.json.replied_by, ['Sam Agent']);
  assert.equal((await kim.api('reply', { conversation_id: cid, body: 'Kim here', client_id: 'kimreply-0001', last_seen_id: seenId, force: 1 }, 'POST')).status, 423);
  assert.equal(+one(E.cfg, `SELECT COUNT(*) n FROM messages WHERE client_id='kimreply-0001'`).n, 0);
  // first reply auto-assigns + logs events
  const d = (await admin.api('messages', { conversation_id: cid })).json;
  assert.equal(d.conversation.assigned_to, 'Sam Agent');
  assert.ok(d.events.some(e => e.type === 'assigned' && e.detail === 'Sam Agent'));
  assert.equal(d.events.filter(e => e.type === 'replied').length, 1);
});

test('assignment rules: take or release directly; giving a chat to someone is a handover', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.5.0.2');
  await v.send('assign me');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  assert.equal((await sam.api('assign', { conversation_id: cid, user_id: E.ids.sam, expect: 0 }, 'POST')).status, 200);
  assert.equal((await kim.api('assign', { conversation_id: cid, user_id: E.ids.kim }, 'POST')).status, 403);
  assert.equal((await kim.api('assign', { conversation_id: cid, user_id: 0 }, 'POST')).status, 403);
  assert.equal((await admin.api('assign', { conversation_id: cid, user_id: E.ids.kim, expect: 0 }, 'POST')).status, 409);
  assert.equal((await admin.api('assign', { conversation_id: cid, user_id: E.ids.kim, expect: E.ids.sam }, 'POST')).json.error, 'use_transfer');
  assert.equal((await admin.api('transfer', { conversation_id: cid, user_id: E.ids.olly }, 'POST')).status, 422, 'olly has no access to Alpha');
  assert.equal((await sam.api('assign', { conversation_id: cid, user_id: 0 }, 'POST')).status, 200);
  const ev = (await admin.api('messages', { conversation_id: cid })).json.events.map(e => e.type + ':' + (e.detail || ''));
  assert.deepEqual(ev.filter(x => /assigned/.test(x)), ['assigned:Sam Agent', 'unassigned:Sam Agent']);
  const mine = await sam.api('conversations', { status: 'unassigned', project_id: E.pj.Alpha });
  assert.ok(mine.json.conversations.some(c => c.id === cid));
});

test('handover offer: the owner keeps the chat until the colleague accepts', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.5.1.1');
  await v.send('hand me over');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  await sam.api('reply', { conversation_id: cid, body: 'Sam has it', client_id: 'ho-sam-0001' }, 'POST');
  assert.equal((await kim.api('transfer', { conversation_id: cid, user_id: E.ids.kim }, 'POST')).status, 403, 'not the owner');
  assert.equal((await sam.api('transfer', { conversation_id: cid, user_id: E.ids.sam }, 'POST')).status, 422, 'to yourself');
  const o = await sam.api('transfer', { conversation_id: cid, user_id: E.ids.kim, note: 'billing question' }, 'POST');
  assert.equal(o.status, 200);
  assert.equal((await sam.api('transfer', { conversation_id: cid, user_id: E.ids.kim }, 'POST')).json.error, 'transfer_pending');
  // still Sam's: Kim can't reply yet; Sam can
  assert.equal((await kim.api('reply', { conversation_id: cid, body: 'early', client_id: 'ho-kim-0001' }, 'POST')).status, 423);
  assert.equal((await sam.api('reply', { conversation_id: cid, body: 'still me', client_id: 'ho-sam-0002' }, 'POST')).status, 200);
  // Kim is told (heartbeat), Sam sees it waiting
  const hb = (await kim.api('heartbeat', {}, 'POST')).json;
  const t = hb.transfers.find(x => x.conversation_id === cid);
  assert.equal(t.kind, 'offer'); assert.equal(t.by, 'Sam Agent'); assert.equal(t.note, 'billing question'); assert.equal(t.can_answer, true);
  const sv = (await sam.api('messages', { conversation_id: cid })).json.conversation.transfer;
  assert.equal(sv.to, 'Kim Agent'); assert.equal(sv.by_me, true); assert.equal(sv.can_answer, false);
  assert.equal((await sam.api('transfer_answer', { id: t.id, accept: 1 }, 'POST')).status, 403, 'only Kim can accept');
  assert.equal((await kim.api('transfer_answer', { id: t.id, accept: 1 }, 'POST')).json.status, 'accepted');
  assert.equal(+one(E.cfg, `SELECT assigned_user_id a FROM conversations WHERE id=${cid}`).a, E.ids.kim);
  assert.equal((await kim.api('transfer_answer', { id: t.id, accept: 1 }, 'POST')).json.error, 'not_pending');
  assert.equal((await kim.api('reply', { conversation_id: cid, body: 'Kim now', client_id: 'ho-kim-0002' }, 'POST')).status, 200);
  assert.equal((await sam.api('reply', { conversation_id: cid, body: 'old owner', client_id: 'ho-sam-0003' }, 'POST')).status, 423);
  const upd = (await sam.api('heartbeat', {}, 'POST')).json.transfer_updates;
  assert.ok(upd.some(x => x.id === t.id && x.status === 'accepted' && x.decided_by === 'Kim Agent'));
  const ev = (await admin.api('messages', { conversation_id: cid })).json.events.map(e => e.type + ':' + (e.detail || ''));
  assert.ok(ev.includes('transfer_offered:Kim Agent'));
  assert.ok(ev.includes('transferred:Sam Agent → Kim Agent'));
  // a declined offer leaves the chat where it was
  const o2 = await kim.api('transfer', { conversation_id: cid, user_id: E.ids.sam }, 'POST');
  assert.equal((await sam.api('transfer_answer', { id: o2.json.transfer_id, accept: 0 }, 'POST')).json.status, 'declined');
  assert.equal(+one(E.cfg, `SELECT assigned_user_id a FROM conversations WHERE id=${cid}`).a, E.ids.kim);
});

test('handover request: a colleague asks, the owner (or an admin) decides; withdraw and stale cases', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.5.1.2');
  await v.send('may I have Kim?');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  assert.equal((await kim.api('request_chat', { conversation_id: cid }, 'POST')).json.error, 'unassigned');
  await sam.api('reply', { conversation_id: cid, body: 'Sam', client_id: 'rq-sam-0001' }, 'POST');
  assert.equal((await sam.api('request_chat', { conversation_id: cid }, 'POST')).json.error, 'already_yours');
  assert.equal((await olly.api('request_chat', { conversation_id: cid }, 'POST')).status, 404, 'no access to the project');
  const r = await kim.api('request_chat', { conversation_id: cid }, 'POST');
  assert.equal(r.status, 200);
  const t = (await sam.api('heartbeat', {}, 'POST')).json.transfers.find(x => x.conversation_id === cid);
  assert.equal(t.kind, 'request'); assert.equal(t.by, 'Kim Agent');
  // withdraw, then ask again
  assert.equal((await sam.api('transfer_cancel', { id: t.id }, 'POST')).status, 403, 'only who asked (or an admin)');
  assert.equal((await kim.api('transfer_cancel', { id: t.id }, 'POST')).json.status, 'cancelled');
  assert.equal((await sam.api('heartbeat', {}, 'POST')).json.transfers.filter(x => x.conversation_id === cid).length, 0);
  const r2 = await kim.api('request_chat', { conversation_id: cid }, 'POST');
  // an admin may approve on the owner's behalf
  assert.equal((await admin.api('transfer_answer', { id: r2.json.transfer_id, accept: 1 }, 'POST')).json.status, 'accepted');
  assert.equal(+one(E.cfg, `SELECT assigned_user_id a FROM conversations WHERE id=${cid}`).a, E.ids.kim);
  // stale: the chat changes hands before the answer
  const r3 = await sam.api('request_chat', { conversation_id: cid }, 'POST');
  assert.equal((await admin.api('take_over', { conversation_id: cid }, 'POST')).status, 200);
  assert.equal(one(E.cfg, `SELECT status FROM chat_transfers WHERE id=${r3.json.transfer_id}`).status, 'expired');
  assert.equal((await kim.api('transfer_answer', { id: r3.json.transfer_id, accept: 1 }, 'POST')).json.error, 'not_pending');
  assert.equal((await kim.api('take_over', { conversation_id: cid }, 'POST')).status, 403, 'admins only');
  const ev = (await admin.api('messages', { conversation_id: cid })).json.events.map(e => e.type);
  assert.ok(['transfer_requested', 'transfer_cancelled', 'transferred', 'taken_over'].every(x => ev.includes(x)));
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
  assert.deepEqual(Object.keys(got).sort(), ['sam'], 'an assigned chat rings only its owner');
  await kim.api('set_prefs', { only_mine: 0 }, 'POST');
});

test('push: a phone the push service no longer knows (410) is forgotten', async () => {
  pushStatus.kim = 410;
  await pushesFor(() => new Visitor(base, E.keys.Alpha, ORIGIN, '10.77.0.3').send('anyone?'));
  delete pushStatus.kim;
  assert.equal(one(E.cfg, `SELECT COUNT(*) n FROM push_subscriptions WHERE user_id = ${E.ids.kim}`).n, 0);
  assert.equal(one(E.cfg, `SELECT COUNT(*) n FROM push_subscriptions WHERE user_id = ${E.ids.sam}`).n, 1);
});

test('handover notifications reach the person asked, on their phone', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.5.1.3');
  await kim.api('push_subscribe', phones.kim.sub(), 'POST'); // Kim's phone was forgotten by the 410 test
  await v.send('push me', { name: 'Hanna Handover' });
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  await sam.api('reply', { conversation_id: cid, body: 'Sam', client_id: 'hp-sam-0001' }, 'POST');
  let got = await pushesFor(() => sam.api('transfer', { conversation_id: cid, user_id: E.ids.kim }, 'POST'));
  assert.deepEqual(Object.keys(got), ['kim']);
  const msg = phones.kim.decrypt(got.kim[0].body);
  assert.equal(msg.title, 'Chat assigned to you');
  assert.match(msg.body, /Sam Agent wants to hand you the chat with Hanna Handover/);
  assert.equal(msg.url, 'inbox.php?c=' + cid);
  const id = (await kim.api('heartbeat', {}, 'POST')).json.transfers.find(x => x.conversation_id === cid).id;
  got = await pushesFor(() => kim.api('transfer_answer', { id, accept: 1 }, 'POST'));
  assert.deepEqual(Object.keys(got), ['sam']);
  assert.match(phones.sam.decrypt(got.sam[0].body).body, /Kim Agent accepted the chat with Hanna Handover/);
  // a visitor message in an assigned chat rings only the owner
  got = await pushesFor(() => v.send('are you there?'));
  assert.deepEqual(Object.keys(got), ['kim']);
  sql(E.cfg, `DELETE FROM push_subscriptions WHERE user_id = ${E.ids.kim}`);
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
  // A chat that already has an email (so the upgrade turns it into a lead).
  sql(cfg, `INSERT INTO conversations (project_id, visitor_token, visitor_name, visitor_email, status, last_message_at, created_at) VALUES (1, REPEAT('b',64), 'Old Lead', 'old@lead.example', 'closed', UTC_TIMESTAMP(), UTC_TIMESTAMP())`);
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
    assert.equal(one(cfg, "SELECT value FROM settings WHERE name='schema_version'").value, '12');
    assert.equal(one(cfg, "SELECT COUNT(*) n FROM leads WHERE email = 'old@lead.example' AND name = 'Old Lead'").n, 1, 'existing chats with details become leads');
    assert.equal(+one(cfg, 'SELECT last_visitor_message_id x FROM conversations WHERE id=1').x, 1);
    // run the migration again from scratch: no errors, no duplicate indexes
    sql(cfg, "DELETE FROM settings WHERE name='schema_version'");
    assert.equal((await v.poll()).status, 200);
    assert.equal(sql(cfg, "SHOW INDEX FROM messages WHERE Key_name='uq_client'").length, 2);
    assert.deepEqual(srv.errors, []);
  } finally { srv.stop(); }
});

/* ---------------- visitor authenticity ---------------- */
let fake, ipCalls = [];
const IPAPI = {
  '8.8.4.4': { ip: '8.8.4.4', is_vpn: true, is_proxy: false, is_tor: false, is_datacenter: true, is_mobile: false, is_abuser: false, is_crawler: false,
    vpn: { service: 'NordVPN' }, company: { name: 'M247 Europe', type: 'hosting' }, asn: { asn: 9009, org: 'M247' },
    location: { country: 'Netherlands', country_code: 'NL', state: 'North Holland', city: 'Amsterdam', latitude: 52.37, longitude: 4.89, timezone: 'Europe/Amsterdam' } },
  '1.0.0.1': { ip: '1.0.0.1', company: { name: 'Comcast Cable', type: 'isp' }, asn: { asn: 7922, org: 'Comcast' },
    location: { country: 'United States', country_code: 'US', state: 'Texas', city: 'Austin', timezone: 'America/Chicago' } },
};
test('visitor checks: setup fake ipapi.is and Cloudflare', async () => {
  fake = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      let out;
      if (u.pathname.startsWith('/ipapi')) { ipCalls.push(u.searchParams.get('q')); out = IPAPI[u.searchParams.get('q')] || { ip: u.searchParams.get('q') }; }
      else { const f = new URLSearchParams(Buffer.concat(chunks).toString()); out = { success: f.get('secret') === 'sekret' && f.get('response') === 'good' }; }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out));
    });
  });
  await new Promise(r => fake.listen(FAKE_PORT, '127.0.0.1', r));
});

test('a new chat needs a real pass from the chat box, and an empty trap field', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.1.1');
  const cfg = await v.call('config');
  assert.match(cfg.json.pass, /^\d+\.\d+\.[a-f0-9]{12}\.[a-f0-9]{32}$/);
  assert.equal(cfg.json.turnstile, '');
  assert.equal((await v.send('hi', { pass: '' })).json.error, 'bad_pass');
  // An older chat box sends no pass at all: accepted only during the upgrade grace period.
  sql(E.cfg, "UPDATE settings SET value = '0' WHERE name = 'pass_grace_until'");
  const legacy = await v.call('send', { body: 'old widget', client_id: 'legacy00001' });
  assert.equal(legacy.json.error, 'bad_pass');
  sql(E.cfg, `UPDATE settings SET value = '${Math.floor(Date.now() / 1000) + 3600}' WHERE name = 'pass_grace_until'`);
  const lv = new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.1.2');
  const ok1 = await lv.call('send', { body: 'old widget', client_id: 'legacy00002' });
  assert.equal(ok1.status, 200);
  const lc = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${ok1.json.token}'`).id;
  assert.ok((await sam.api('messages', { conversation_id: lc })).json.conversation.trust.reasons.some(r => /older copy/.test(r.text)));
  sql(E.cfg, "UPDATE settings SET value = '0' WHERE name = 'pass_grace_until'");
  const [pid, ts, n] = cfg.json.pass.split('.');
  assert.equal((await v.send('hi', { pass: `${pid}.${ts - 100}.${n}.${'0'.repeat(32)}` })).json.error, 'bad_pass', 'forged');
  const other = await new Visitor(base, E.keys.Beta, 'https://beta.example.test', '10.9.1.1').call('config');
  assert.equal((await v.send('hi', { pass: other.json.pass })).json.error, 'bad_pass', 'pass of another website');
  assert.equal((await v.send('hi', { hp: 'http://spam.test' })).status, 422);
  assert.equal(+one(E.cfg, "SELECT COUNT(*) n FROM conversations WHERE ip_address='10.9.1.1'").n, 0);
  const ok = await v.send('hi');
  assert.equal(ok.status, 200);
  assert.equal((await v.send('second message needs no pass', { pass: '' })).status, 200);
});

test('Cloudflare check: config shares the site key; bad tokens are refused', async () => {
  sql(E.cfg, "INSERT INTO settings (name, value) VALUES ('turnstile_site_key', '1x00000000000000000000AA'), ('turnstile_secret', 'sekret') ON DUPLICATE KEY UPDATE value = VALUES(value)");
  try {
    const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.0.2');
    assert.equal((await v.call('config')).json.turnstile, '1x00000000000000000000AA');
    assert.equal((await v.send('hi')).json.error, 'bot_check_failed', 'no token');
    assert.equal((await v.send('hi', { cf: 'bad' })).json.error, 'bot_check_failed');
    const r = await v.send('hi', { cf: 'good' });
    assert.equal(r.status, 200);
    const t = JSON.parse(one(E.cfg, `SELECT trust_json t FROM conversations WHERE visitor_token='${v.token}'`).t);
    assert.equal(t.bot, 'passed');
    const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
    const c = (await admin.api('messages', { conversation_id: cid })).json.conversation;
    assert.ok(c.trust.reasons.some(x => x.good && /bot check/.test(x.text)));
  } finally {
    sql(E.cfg, "DELETE FROM settings WHERE name IN ('turnstile_site_key', 'turnstile_secret')");
  }
});

const journey = (extra = {}) => JSON.stringify({
  visits: 3, first: Date.now() - 86400000 * 5, total_time: 1500, total_pages: 14,
  session: { start: Date.now() - 600000, ref: 'https://www.google.com/', land: 'https://www.example.test/pricing?utm_source=news',
    utm: { source: 'news', medium: 'email', evil: 'x' }, pages: [
      { u: 'https://www.example.test/pricing#top', t: 'Pricing', at: Date.now() - 600000, s: 125 },
      { u: 'https://www.example.test/contact', t: 'Contact <b>us</b>', at: Date.now() - 60000, s: 40 },
      { u: 'javascript:alert(1)', t: 'x', at: 0, s: 1 }] },
  prev: [{ start: Date.now() - 86400000, ref: '', land: 'https://www.example.test/', pages: 4, s: 300 }],
  device: { sw: 390, sh: 844, vw: 390, vh: 700, dpr: 3, lang: 'en-US', langs: 'en-US, en', tz: 'America/New_York', tzo: -300, touch: true, platform: 'iOS', model: '', mobile: true },
  ...extra,
});

test('journey, location and VPN show in the visitor panel', async () => {
  ipCalls = [];
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '8.8.4.4');
  assert.equal((await v.send('hello', { info: journey() })).status, 200);
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  let c;
  for (let i = 0; i < 20; i++) { c = (await sam.api('messages', { conversation_id: cid })).json.conversation; if (c.visitor.ip) break; await sleep(100); }
  const vi = c.visitor.info;
  assert.equal(vi.visits, 3);
  assert.equal(vi.session.pages.length, 2, 'unsafe URL dropped');
  assert.equal(vi.session.pages[0].u, 'https://www.example.test/pricing', 'fragment dropped');
  assert.equal(vi.session.ref, 'https://www.google.com/');
  assert.deepEqual(vi.session.utm, { source: 'news', medium: 'email' });
  assert.equal(vi.device.tz, 'America/New_York');
  assert.equal(c.visitor.online, true);
  assert.equal(c.visitor.ip.city, 'Amsterdam');
  assert.equal(c.visitor.ip.cc, 'NL');
  assert.equal(c.visitor.ip.vpn, true);
  assert.equal(c.visitor.ip.vpn_service, 'NordVPN');
  assert.equal(c.trust.level, 'warn');
  const texts = c.trust.reasons.map(r => r.text).join(' | ');
  assert.match(texts, /VPN \(NordVPN\)/);
  assert.match(texts, /America\/New_York.*Europe\/Amsterdam/);
  assert.match(texts, /Returning visitor/);
  assert.deepEqual(ipCalls, ['8.8.4.4']);

  // poll / track keep it current; bad input is ignored, not stored
  await v.poll({ info: journey({ total_time: 1600 }) });
  assert.equal(JSON.parse(one(E.cfg, `SELECT visitor_info i FROM conversations WHERE id=${cid}`).i).total_time, 1600);
  assert.equal((await v.call('track', { token: v.token, info: journey({ total_time: 1700 }) })).status, 200);
  assert.equal(JSON.parse(one(E.cfg, `SELECT visitor_info i FROM conversations WHERE id=${cid}`).i).total_time, 1700);
  await v.call('track', { token: v.token, info: '{not json' });
  await v.call('track', { token: v.token, info: 'x'.repeat(30000) });
  assert.equal(JSON.parse(one(E.cfg, `SELECT visitor_info i FROM conversations WHERE id=${cid}`).i).total_time, 1700);
  assert.equal((await v.call('track', { token: 'f'.repeat(64), info: journey() })).status, 404);

  // a second chat from the same IP uses the cached look-up
  await new Visitor(base, E.keys.Alpha, ORIGIN, '8.8.4.4').send('again');
  await sleep(200);
  assert.deepEqual(ipCalls, ['8.8.4.4']);
});

test('keyless look-up: home ISP with matching timezone looks genuine', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '1.0.0.1');
  await v.send('hi', { info: journey({ device: { tz: 'America/Chicago' } }) });
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  let c;
  for (let i = 0; i < 20; i++) { c = (await sam.api('messages', { conversation_id: cid })).json.conversation; if (c.visitor.ip) break; await sleep(100); }
  assert.equal(c.visitor.ip.full, false);
  assert.equal(c.visitor.ip.vpn, null);
  assert.equal(c.visitor.ip.hosting_guess, false);
  assert.equal(c.trust.level, 'ok');
  assert.ok(!c.trust.reasons.some(r => /Started chatting/.test(r.text)), 'they read pages first, so a quick first message is fine');
  assert.ok(c.trust.reasons.some(r => r.good && /timezone matches/.test(r.text)));
});

test('location look-up can be turned off; private IPs are never sent', async () => {
  ipCalls = [];
  await new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.0.9').send('hi');
  sql(E.cfg, "INSERT INTO settings (name, value) VALUES ('ip_lookup', '0') ON DUPLICATE KEY UPDATE value = '0'");
  await new Visitor(base, E.keys.Alpha, ORIGIN, '9.9.9.9').send('hi');
  await sleep(300);
  sql(E.cfg, "DELETE FROM settings WHERE name = 'ip_lookup'");
  assert.deepEqual(ipCalls, []);
});

test('disposable email is flagged', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.0.3');
  await v.send('hi', { email: 'someone@sub.mailinator.com' });
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  const c = (await sam.api('messages', { conversation_id: cid })).json.conversation;
  assert.equal(c.visitor.disposable, true);
  assert.equal(c.visitor.lookup, 'private');
  assert.ok(c.trust.reasons.some(r => r.text === 'Started chatting 0 s after opening the website'), 'no pages read, chatted at once');
  assert.ok(c.trust.reasons.some(r => /disposable/.test(r.text)));
  assert.equal(c.trust.level, 'warn');
});

test('block and unblock a visitor by IP and email', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.0.4');
  await v.send('spam', { email: 'Spammer@Example.test' });
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  assert.equal((await olly.api('block', { conversation_id: cid, ip: '1' }, 'POST')).status, 404, 'agent without access');
  assert.equal((await sam.req('/admin/api.php?action=block', { method: 'POST', form: { conversation_id: cid, ip: '1' } })).status, 403, 'CSRF');
  const r = await sam.api('block', { conversation_id: cid, ip: '1', email: '1', reason: 'spam' }, 'POST');
  assert.deepEqual(r.json.blocked, ['IP 10.9.0.4', 'spammer@example.test']);
  const c = (await sam.api('messages', { conversation_id: cid })).json.conversation;
  assert.deepEqual(c.visitor.blocked, { ip: true, email: true });
  assert.ok((await sam.api('messages', { conversation_id: cid })).json.events.some(e => e.type === 'blocked'));
  assert.equal((await v.call('config')).json.error, 'blocked', 'chat box hidden for the IP');
  assert.equal((await v.send('more')).status, 403);
  const other = new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.0.5');
  assert.equal((await other.send('hi', { email: 'spammer@example.test' })).json.error, 'blocked');
  assert.equal(+one(E.cfg, "SELECT COUNT(*) n FROM audit_log WHERE action='block'").n, 2);

  assert.equal((await sam.api('unblock', { kind: 'ip', value: '10.9.0.4' }, 'POST')).status, 403, 'admins only');
  assert.equal((await admin.api('unblock', { kind: 'ip', value: '10.9.0.4', conversation_id: cid }, 'POST')).status, 200);
  assert.equal((await admin.api('unblock', { kind: 'email', value: 'SPAMMER@example.test' }, 'POST')).status, 200);
  assert.equal((await v.call('config')).status, 200);
  assert.equal((await other.send('hi', { email: 'spammer@example.test' })).status, 200);
});

test('Settings: save Cloudflare and ipapi keys; block from the list', async () => {
  const page = await admin.page('/admin/settings.php');
  assert.match(page.text, /Visitor security/);
  const csrf = page.text.match(/name="_csrf" value="([^"]+)"/)[1];
  const post = form => admin.req('/admin/settings.php', { method: 'POST', form: { _csrf: csrf, ...form } });
  await post({ do: 'security', turnstile_site_key: '0x4AAAAAAAtest', turnstile_secret: '', ip_lookup: '1' });
  assert.equal(+one(E.cfg, "SELECT COUNT(*) n FROM settings WHERE name='turnstile_site_key' AND value<>''").n, 0, 'needs both keys');
  await post({ do: 'security', turnstile_site_key: '0x4AAAAAAAtest', turnstile_secret: 's3cret', ip_lookup: '1', ipapi_key: 'k123' });
  assert.equal(one(E.cfg, "SELECT value FROM settings WHERE name='turnstile_secret'").value, 's3cret');
  assert.equal(one(E.cfg, "SELECT value FROM settings WHERE name='ipapi_key'").value, 'k123');
  const again = await admin.page('/admin/settings.php');
  assert.doesNotMatch(again.text, /s3cret|k123/, 'secrets are never shown back');
  await post({ do: 'security', turnstile_site_key: '0x4AAAAAAAtest', turnstile_secret: '', ip_lookup: '1' });
  assert.equal(one(E.cfg, "SELECT value FROM settings WHERE name='turnstile_secret'").value, 's3cret', 'blank keeps the saved secret');
  await post({ do: 'security', turnstile_off: '1', ipapi_key_clear: '1' });
  assert.equal(one(E.cfg, "SELECT value FROM settings WHERE name='turnstile_site_key'").value, '');
  assert.equal(one(E.cfg, "SELECT value FROM settings WHERE name='ip_lookup'").value, '0');
  sql(E.cfg, "DELETE FROM settings WHERE name='ip_lookup'");
  await post({ do: 'block', kind: 'ip', value: 'not an ip' });
  await post({ do: 'block', kind: 'ip', value: '10.9.0.77', reason: 'abuse' });
  assert.equal(+one(E.cfg, "SELECT COUNT(*) n FROM blocklist WHERE kind='ip'").n, 1);
  const id = one(E.cfg, "SELECT id FROM blocklist WHERE value='10.9.0.77'").id;
  assert.equal((await new Visitor(base, E.keys.Alpha, ORIGIN, '10.9.0.77').call('config')).status, 403);
  await post({ do: 'unblock', id });
  assert.equal(+one(E.cfg, "SELECT COUNT(*) n FROM blocklist").n, 0);
  const sp = await sam.req('/admin/settings.php');
  assert.notEqual(sp.status, 200, 'agents cannot open Settings');
});

test('visitor checks: teardown', () => { fake.close(); });

/* ---------------- hardening ---------------- */
test('visitor-supplied page and referrer links are http(s) only', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.12.0.1');
  await v.send('xss?', { referrer: 'javascript:alert(document.cookie)', page_url: 'data:text/html,<script>alert(1)</script>' });
  const c = one(E.cfg, `SELECT referrer, page_url FROM conversations WHERE visitor_token='${v.token}'`);
  assert.equal(c.referrer, null);
  assert.equal(c.page_url, null);
});

test('opening a chat from another site (no CSRF header) does not mark it read', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.12.0.2');
  await v.send('unread please');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  assert.equal((await sam.req(`/admin/api.php?action=messages&conversation_id=${cid}`)).status, 200);
  assert.ok(+one(E.cfg, `SELECT unread_for_agent n FROM conversations WHERE id=${cid}`).n > 0);
  await sam.api('messages', { conversation_id: cid });
  assert.equal(+one(E.cfg, `SELECT unread_for_agent n FROM conversations WHERE id=${cid}`).n, 0);
});

test('IPv6 visitors are rate-limited per /64 network', async () => {
  const mk = i => new Visitor(base, E.keys.Alpha, ORIGIN, `2001:db8:77:1::${i.toString(16)}`);
  for (let i = 1; i <= 5; i++) assert.equal((await mk(i).send('v6 ' + i)).status, 200);
  assert.equal((await mk(99).send('v6 rotated')).json.error, 'rate_limited');
  assert.equal((await new Visitor(base, E.keys.Alpha, ORIGIN, '2001:db8:77:2::1').send('other network')).status, 200);
});

test('a deleted chat\'s token is no shortcut past the pass', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.12.0.3');
  await v.send('first');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  await admin.api('delete_conversation', { conversation_id: cid }, 'POST');
  assert.equal((await v.call('send', { token: v.token, body: 'no pass', client_id: 'tok-nopass-1', pass: '' })).json.error, 'bad_pass');
  assert.equal((await v.send('with pass', { pass: (await v.call('config')).json.pass })).status, 200);
});

test('changing a password signs out the user\'s other sessions', async () => {
  const other = new Client(base);
  await other.login('kim@example.test', 'agentpass123');
  assert.equal((await other.api('heartbeat', {}, 'POST')).status, 200);
  const page = await kim.page('/admin/account.php');
  const csrf = page.text.match(/name="_csrf" value="([^"]+)"/)[1];
  await kim.req('/admin/account.php', { method: 'POST', form: { _csrf: csrf, name: 'Kim Agent', current_password: 'agentpass123', new_password: 'agentpass456', confirm_password: 'agentpass456' } });
  assert.equal((await other.api('heartbeat', {}, 'POST')).status, 401, 'old device signed out');
  assert.equal((await kim.api('heartbeat', {}, 'POST')).status, 200, 'this device stays signed in');
  sql(E.cfg, `UPDATE users SET password_hash = '${execFileSync('php', ['-r', "echo password_hash('agentpass123', PASSWORD_DEFAULT);"]).toString()}' WHERE id = ${E.ids.kim}`);
  await kim.login('kim@example.test', 'agentpass123');
});

test('one account locks after many failures from many addresses', async () => {
  const fails = Array.from({ length: 40 }, (_, i) => i);
  for (const i of fails) {
    const c = new Client(base); c.headers = { 'x-test-ip': `10.13.${i}.9` };
    await c.page('/admin/login.php');
    await c.req('/admin/login.php', { method: 'POST', form: { _csrf: c.csrf, email: 'olly@example.test', password: 'wrong-' + i } });
  }
  const c = new Client(base); c.headers = { 'x-test-ip': '10.13.200.9' };
  await c.page('/admin/login.php');
  const r = await c.req('/admin/login.php', { method: 'POST', form: { _csrf: c.csrf, email: 'olly@example.test', password: 'agentpass123' } });
  assert.match(r.text, /Too many failed attempts/);
  sql(E.cfg, "DELETE FROM login_attempts");
});

test('dashboard pages send a strict Content-Security-Policy with a nonce for the boot script', async () => {
  const r = await admin.req('/admin/inbox.php');
  const csp = r.headers.get('content-security-policy');
  const nonce = csp.match(/'nonce-([^']+)'/)[1];
  assert.match(csp, /script-src 'self' 'nonce-/);
  assert.match(csp, /object-src 'none'/);
  assert.ok(r.text.includes(`<script nonce="${nonce}">window.LC_BOOT=`));
});

/* ---------------- chat box pictures (avatar / launcher) ---------------- */
async function upload(client, bytes, type = 'image/png', name = 'a.png') {
  const fd = new FormData();
  fd.append('image', new Blob([bytes], { type }), name);
  const r = await fetch(base + '/admin/api.php?action=upload_image', {
    method: 'POST', body: fd,
    headers: { cookie: Object.entries(client.cookies).map(([k, v]) => `${k}=${v}`).join('; '), 'x-csrf-token': client.csrf },
  });
  return { status: r.status, json: await r.json() };
}
// 300 x 150 red PNG, made by PHP's GD.
const PNG = execFileSync('php', ['-r', '$i=imagecreatetruecolor(300,150);imagefill($i,0,0,imagecolorallocate($i,220,20,60));imagepng($i);']);

test('pictures: only admins upload, only real pictures, stored small and cached for a year', async () => {
  assert.equal((await upload(sam, PNG)).status, 403);
  const bad = await upload(admin, Buffer.from('<?php echo 1; ?>'), 'image/png', 'x.php');
  assert.equal(bad.status, 422);
  assert.equal(bad.json.error, 'not_an_image');
  const svg = await upload(admin, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), 'image/svg+xml', 'x.svg');
  assert.equal(svg.json.error, 'not_an_image');
  // No CSRF token: refused.
  const fd = new FormData(); fd.append('image', new Blob([PNG], { type: 'image/png' }), 'a.png');
  const noCsrf = await fetch(base + '/admin/api.php?action=upload_image', { method: 'POST', body: fd, headers: { cookie: Object.entries(admin.cookies).map(([k, v]) => `${k}=${v}`).join('; ') } });
  assert.equal(noCsrf.status, 403);

  const ok = await upload(admin, PNG);
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.match(ok.json.url, /\/api\/image\.php\?i=[a-f0-9]{24}$/);
  assert.equal(ok.json.width, 256);
  assert.equal(ok.json.height, 128);
  const img = await fetch(ok.json.url);
  assert.equal(img.status, 200);
  assert.match(img.headers.get('content-type'), /^image\/(webp|png)$/);
  assert.match(img.headers.get('cache-control'), /max-age=31536000/);
  assert.equal(img.headers.get('x-content-type-options'), 'nosniff');
  const again = await fetch(ok.json.url, { headers: { 'if-none-match': img.headers.get('etag') } });
  assert.equal(again.status, 304);
  assert.equal((await fetch(base + '/api/image.php?i=../../config')).status, 404);
  assert.equal((await fetch(base + '/api/image.php?i=' + 'a'.repeat(24))).status, 404);

  // The project's chat box gets the picture, letters and colours.
  sql(E.cfg, `UPDATE projects SET theme_json = JSON_SET(COALESCE(theme_json, '{}'), '$.logo_url', '${ok.json.url}', '$.avatar_text', 'td', '$.avatar_bg', '#112233', '$.launcher_status', 'online') WHERE id = ${E.pj.Alpha}`);
  const cfg = (await new Visitor(base, E.keys.Alpha, ORIGIN).call('config')).json.config;
  assert.equal(cfg.logo_url, ok.json.url);
  assert.equal(cfg.avatar_text, 'td');
  assert.equal(cfg.avatar_bg, '#112233');
  assert.equal(cfg.launcher_status, 'online');
  // A picture address that is not http(s) is dropped.
  sql(E.cfg, `UPDATE projects SET theme_json = JSON_SET(theme_json, '$.logo_url', 'javascript:alert(1)') WHERE id = ${E.pj.Alpha}`);
  assert.equal((await new Visitor(base, E.keys.Alpha, ORIGIN).call('config')).json.config.logo_url, '');

  // Old pictures no project uses are cleaned up on the next upload; used ones stay.
  sql(E.cfg, `UPDATE projects SET theme_json = JSON_SET(theme_json, '$.logo_url', '${ok.json.url}') WHERE id = ${E.pj.Alpha}`);
  sql(E.cfg, "UPDATE images SET created_at = UTC_TIMESTAMP() - INTERVAL 2 DAY");
  const before = +one(E.cfg, 'SELECT COUNT(*) AS n FROM images').n;
  await upload(admin, PNG);
  const after = sql(E.cfg, 'SELECT token FROM images').map(r => r.token);
  assert.equal(after.length, 2, `had ${before}, kept ${after}`);
  assert.ok(after.some(t => ok.json.url.endsWith(t)));
});

test('project page shows the picture upload fields', async () => {
  const r = await admin.page(`/admin/project.php?id=${E.pj.Alpha}`);
  assert.match(r.text, /data-upload-for="f_logo_url"/);
  assert.match(r.text, /data-upload-for="f_launcher_image"/);
  assert.match(r.text, /name="w\[avatar_bg\]"/);
  assert.match(r.text, /name="w\[launcher_status\]"/);
});

/* ---------------- Keep me signed in ---------------- */
test('keep me signed in: survives the session ending; logout and password changes end it', async () => {
  const c = new Client(base);
  await c.page('/admin/login.php');
  assert.match((await c.page('/admin/login.php')).text, /name="remember" value="1" checked/);
  await c.req('/admin/login.php', { method: 'POST', form: { _csrf: c.csrf, email: 'admin@example.test', password: 'adminpass123', remember: '1' } });
  assert.match(c.cookies.lcrem || '', /^[a-f0-9]{24}(:|%3A)[a-f0-9]{64}$/);
  const row = one(E.cfg, 'SELECT validator_hash FROM remember_tokens ORDER BY id DESC LIMIT 1');
  assert.ok(!decodeURIComponent(c.cookies.lcrem).includes(row.validator_hash), 'only a hash is stored');

  // Browser restarted / session expired on the server: signed straight back in.
  delete c.cookies.lcsid;
  let r = await c.page('/admin/index.php');
  assert.equal(r.status, 200);
  assert.ok(c.csrf);
  assert.equal((await c.api('conversations')).status, 200);

  // A guessed or altered cookie does nothing.
  const evil = new Client(base);
  evil.cookies.lcrem = decodeURIComponent(c.cookies.lcrem).replace(/.$/, ch => ch === 'a' ? 'b' : 'a');
  assert.equal((await evil.req('/admin/index.php')).status, 303);

  // Logout forgets this device.
  const saved = c.cookies.lcrem;
  await c.req('/admin/logout.php', { method: 'POST', form: { _csrf: c.csrf } });
  const again = new Client(base); again.cookies.lcrem = saved;
  assert.equal((await again.req('/admin/index.php')).status, 303);

  // Without the tick, nothing is remembered.
  const plain = new Client(base);
  await plain.login('sam@example.test', 'agentpass123');
  assert.equal(plain.cookies.lcrem, undefined);

  // A password change (here by an admin) ends every remembered device.
  const k = new Client(base);
  await k.page('/admin/login.php');
  await k.req('/admin/login.php', { method: 'POST', form: { _csrf: k.csrf, email: 'kim@example.test', password: 'agentpass123', remember: '1' } });
  const hash = execFileSync('php', ['-r', 'echo password_hash("agentpass999", PASSWORD_DEFAULT);']).toString();
  sql(E.cfg, `UPDATE users SET password_hash = '${hash}' WHERE id = ${E.ids.kim}`);
  delete k.cookies.lcsid;
  assert.equal((await k.req('/admin/index.php')).status, 303);
  assert.equal(+one(E.cfg, `SELECT COUNT(*) AS n FROM remember_tokens WHERE user_id = ${E.ids.kim}`).n, 0);
});

/* ---------------- ownership on first open, bulk Trash, Empty Trash, export ---------------- */
test('the first person to open a new chat becomes its owner; only one wins a race', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.12.0.1');
  await v.send('who will take me?');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  // Background refreshes and other sites never take a chat: only an explicit open from the dashboard.
  await sam.api('messages', { conversation_id: cid });
  assert.equal(one(E.cfg, `SELECT assigned_user_id a FROM conversations WHERE id=${cid}`).a, null);
  const noCsrf = await sam.req(`/admin/api.php?action=messages&conversation_id=${cid}&claim=1`);
  assert.equal(noCsrf.status, 200);
  assert.equal(one(E.cfg, `SELECT assigned_user_id a FROM conversations WHERE id=${cid}`).a, null);
  // Sam and Kim open it at the same moment: exactly one owner.
  const [s, k] = await Promise.all([sam.api('messages', { conversation_id: cid, claim: 1 }), admin.api('messages', { conversation_id: cid, claim: 1 })]);
  const owner = +one(E.cfg, `SELECT assigned_user_id a FROM conversations WHERE id=${cid}`).a;
  assert.ok([E.ids.sam, E.ids.admin].includes(owner));
  const mine = owner === E.ids.sam ? s : k, theirs = owner === E.ids.sam ? k : s;
  assert.equal(mine.json.conversation.can_reply, true);
  assert.equal(theirs.json.conversation.can_reply, false);
  assert.equal(+one(E.cfg, `SELECT COUNT(*) n FROM conversation_events WHERE conversation_id=${cid} AND type='claimed'`).n, 1);
  assert.ok(mine.json.events.some(e => e.type === 'claimed') || theirs.json.events.some(e => e.type === 'claimed'));
  // Opening it again (by anyone) changes nothing.
  await sam.api('messages', { conversation_id: cid, claim: 1 });
  await admin.api('messages', { conversation_id: cid, claim: 1 });
  assert.equal(+one(E.cfg, `SELECT assigned_user_id a FROM conversations WHERE id=${cid}`).a, owner);
  // The team list says who is online, for the hand-over dialog.
  assert.equal(typeof mine.json.conversation.team[0].online, 'boolean');
});

test('bulk: move many to Trash, restore, delete forever; admins only, own projects only', async () => {
  const ids = [];
  for (let i = 0; i < 3; i++) {
    const v = new Visitor(base, E.keys.Alpha, ORIGIN, `10.13.0.${i + 1}`);
    await v.send('bulk ' + i);
    ids.push(+one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id);
  }
  assert.equal((await sam.api('bulk', { op: 'trash', ids: ids.join(',') }, 'POST')).status, 403);
  assert.equal((await admin.api('bulk', { op: 'nuke', ids: ids.join(',') }, 'POST')).status, 422);
  assert.equal((await admin.api('bulk', { op: 'trash', ids: '' }, 'POST')).status, 422);
  let r = await admin.api('bulk', { op: 'trash', ids: ids.join(',') + ',999999' }, 'POST');
  assert.equal(r.status, 200);
  assert.equal(r.json.done, 3);
  assert.equal(r.json.skipped, 1);
  assert.equal(+one(E.cfg, `SELECT COUNT(*) n FROM conversations WHERE id IN (${ids}) AND deleted_at IS NOT NULL`).n, 3);
  assert.equal(+one(E.cfg, `SELECT COUNT(*) n FROM conversation_events WHERE conversation_id IN (${ids}) AND type='deleted'`).n, 3);
  r = await admin.api('bulk', { op: 'restore', ids: ids.join(',') }, 'POST');
  assert.equal(r.json.done, 3);
  // Purge needs the typed confirmation and only takes chats already in the Trash.
  assert.equal((await admin.api('bulk', { op: 'purge', ids: ids.join(',') }, 'POST')).status, 422);
  r = await admin.api('bulk', { op: 'purge', ids: ids.join(','), confirm: 'DELETE' }, 'POST');
  assert.equal(r.json.done, 0, 'not in the Trash: nothing deleted');
  await admin.api('bulk', { op: 'trash', ids: ids.slice(0, 2).join(',') }, 'POST');
  r = await admin.api('bulk', { op: 'purge', ids: ids.join(','), confirm: 'DELETE' }, 'POST');
  assert.equal(r.json.done, 2);
  assert.equal(sql(E.cfg, `SELECT id FROM conversations WHERE id IN (${ids})`).length, 1);
  assert.ok(sql(E.cfg, "SELECT detail FROM audit_log WHERE action='purge' AND target='conversations:2'").length);
});

test('Empty Trash: typed confirmation, admins only, removes every trashed chat and nothing else', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.14.0.1');
  await v.send('trash me');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  await admin.api('delete_conversation', { conversation_id: cid }, 'POST');
  const live = +one(E.cfg, 'SELECT COUNT(*) n FROM conversations WHERE deleted_at IS NULL').n;
  assert.equal((await sam.api('empty_trash', { confirm: 'DELETE' }, 'POST')).status, 403);
  assert.equal((await admin.api('empty_trash', {}, 'POST')).status, 422);
  const r = await admin.api('empty_trash', { confirm: 'DELETE' }, 'POST');
  assert.equal(r.status, 200);
  assert.ok(r.json.done >= 1);
  assert.equal(+one(E.cfg, 'SELECT COUNT(*) n FROM conversations WHERE deleted_at IS NOT NULL').n, 0);
  assert.equal(+one(E.cfg, 'SELECT COUNT(*) n FROM conversations WHERE deleted_at IS NULL').n, live);
  assert.equal((await admin.api('empty_trash', { confirm: 'DELETE' }, 'POST')).json.done, 0);
});

test('export: text and spreadsheet downloads, only chats you can see, formulas made harmless', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.15.0.1');
  await v.send('=HYPERLINK("http://evil.test","click")');
  await v.send('second line\nwith a break');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token='${v.token}'`).id;
  await sam.api('reply', { conversation_id: cid, body: 'Hello from Sam', client_id: 'exp-sam-00001' }, 'POST');

  let r = await sam.req(`/admin/export.php?ids=${cid}&format=txt&tz=Asia/Karachi`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^text\/plain/);
  assert.match(r.headers.get('content-disposition'), new RegExp(`attachment; filename="chat-${cid}-\\d{4}-\\d{2}-\\d{2}\\.txt"`));
  assert.match(r.text, new RegExp(`Conversation #${cid} — Alpha`));
  assert.match(r.text, /Asia\/Karachi/);
  assert.match(r.text, /Sam Agent:\n  Hello from Sam/);
  assert.match(r.text, /second line\n  with a break/);

  r = await sam.req(`/admin/export.php?ids=${cid}&format=csv`);
  assert.match(r.headers.get('content-type'), /^text\/csv/);
  assert.match(r.text, /^\uFEFF?Conversation,Project,Visitor/); // fetch drops the BOM that Excel needs
  assert.ok(r.text.includes(`"'=HYPERLINK(""http://evil.test"",""click"")"`), 'formula escaped');
  assert.ok(r.text.includes('Hello from Sam'));

  // Olly is not on Alpha: nothing. Bad time zones fall back to UTC.
  assert.equal((await olly.req(`/admin/export.php?ids=${cid}&format=txt`)).status, 404);
  assert.match((await sam.req(`/admin/export.php?ids=${cid}&tz=Mars/Base`)).text, /\(UTC\)/);
  // Not logged in: sent to the login page.
  assert.equal((await new Client(base).req(`/admin/export.php?ids=${cid}`)).status, 303);
  // Several at once, recorded in the audit log.
  const other = +one(E.cfg, `SELECT id FROM conversations WHERE project_id=${E.pj.Alpha} AND deleted_at IS NULL AND id<>${cid} ORDER BY id LIMIT 1`).id;
  r = await admin.req(`/admin/export.php?ids=${cid},${other}&format=txt`);
  assert.match(r.headers.get('content-disposition'), /filename="chats-2-/);
  assert.equal((r.text.match(/^Conversation #/gm) || []).length, 2);
  assert.ok(sql(E.cfg, "SELECT id FROM audit_log WHERE action='export'").length >= 3);
});

test('inbox page has the select bar and, for admins, Empty Trash', async () => {
  const a = await admin.page('/admin/inbox.php');
  assert.match(a.text, /data-select-mode/);
  assert.match(a.text, /data-empty-trash/);
  assert.match(a.text, /data-bulk="trash"/);
  const s = await sam.page('/admin/inbox.php');
  assert.match(s.text, /data-bulk="export"/);
  assert.doesNotMatch(s.text, /data-empty-trash|data-bulk="trash"/);
});

/* ---------------- Availability: always / working hours / dashboard open ---------------- */
test('availability is set in the admin portal only: always, working hours (overnight, time zones), or always away', async () => {
  const setTheme = (patch) => sql(E.cfg, `UPDATE projects SET theme_json = JSON_SET(COALESCE(theme_json,'{}'), ${Object.entries(patch).map(([k, v]) => `'$.${k}', '${v}'`).join(', ')}) WHERE id = ${E.pj.Alpha}`);
  const online = async () => (await new Visitor(base, E.keys.Alpha, ORIGIN, '10.16.0.1').call('config')).json.config.online;
  sql(E.cfg, "UPDATE users SET last_seen_at = UTC_TIMESTAMP() - INTERVAL 1 HOUR"); // nobody has the dashboard open

  assert.equal(await online(), true, 'default: always online, with nobody in the dashboard');
  setTheme({ availability: 'hours', hours: 'mon 00:00-24:00,tue 00:00-24:00,wed 00:00-24:00,thu 00:00-24:00,fri 00:00-24:00,sat 00:00-24:00,sun 00:00-24:00', hours_tz: 'Asia/Karachi' });
  assert.equal(await online(), true, 'inside working hours');
  setTheme({ hours: '' });
  assert.equal(await online(), false, 'outside working hours');
  sql(E.cfg, `UPDATE users SET last_seen_at = UTC_TIMESTAMP(), is_away = 0`);
  assert.equal(await online(), false, 'someone opening the dashboard changes nothing');
  setTheme({ availability: 'away' });
  assert.equal(await online(), false, 'always away');
  setTheme({ availability: 'always' });
  sql(E.cfg, `UPDATE users SET is_away = 1`);
  assert.equal(await online(), true, 'everyone set to Away in the dashboard: still online');
  sql(E.cfg, `UPDATE users SET is_away = 0`);

  // The clock itself: overnight shifts, time zones, closed days.
  const php = (hours, tz, at) => execFileSync('php', ['-r', `require '${ROOT}/includes/bootstrap.php'; echo within_hours(['hours' => '${hours}', 'hours_tz' => '${tz}'], new DateTimeImmutable('${at}')) ? 'in' : 'out';`], { env: { ...process.env, LC_CONFIG: E.cfg } }).toString();
  assert.equal(php('mon 09:00-17:00', 'UTC', '2026-12-07 10:00 UTC'), 'in');     // a Monday
  assert.equal(php('mon 09:00-17:00', 'UTC', '2026-12-07 17:00 UTC'), 'out');    // end is exclusive
  assert.equal(php('mon 09:00-17:00', 'UTC', '2026-12-08 10:00 UTC'), 'out');    // Tuesday closed
  assert.equal(php('mon 09:00-17:00', 'Asia/Karachi', '2026-12-07 05:00 UTC'), 'in'); // 10:00 in Karachi
  assert.equal(php('fri 22:00-06:00', 'UTC', '2026-12-11 23:00 UTC'), 'in');    // Friday night
  assert.equal(php('fri 22:00-06:00', 'UTC', '2026-12-12 05:59 UTC'), 'in');    // Saturday early morning
  assert.equal(php('fri 22:00-06:00', 'UTC', '2026-12-12 06:00 UTC'), 'out');
  assert.equal(php('mon 00:00-24:00', 'UTC', '2026-12-07 23:59 UTC'), 'in');
});

test('project page shows the Availability options and the working-hours editor', async () => {
  const r = await admin.page(`/admin/project.php?id=${E.pj.Alpha}`);
  assert.match(r.text, /Always online \(24\/7\)/);
  assert.match(r.text, /data-hours-for="f_hours"/);
  assert.match(r.text, /name="w\[hours_tz\]"/);
  assert.match(r.text, /Right now visitors see/);
});

/* ---------------- form before the chat + presence light ---------------- */
test('form before the chat: required fields, chat created on submit, card for agents, nothing gets in without it', async () => {
  const setTheme = (patch) => sql(E.cfg, `UPDATE projects SET theme_json = JSON_SET(COALESCE(theme_json,'{}'), ${Object.entries(patch).map(([k, v]) => `'$.${k}', '${v}'`).join(', ')}) WHERE id = ${E.pj.Alpha}`);
  setTheme({ prechat: 'on', prechat_phone: 'required', prechat_practice: 'required', prechat_practice_label: 'Clinic name' });
  try {
    const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.17.0.1');
    const cfg = (await v.call('config')).json;
    assert.equal(cfg.config.prechat, 'on');
    assert.equal(cfg.config.prechat_practice_label, 'Clinic name');
    assert.equal(cfg.config.prechat_topics, undefined, 'no drop-down choices any more');

    // A plain message can't start a chat while the form is on.
    let r = await v.send('hello', { pass: cfg.pass });
    assert.equal(r.status, 422); assert.equal(r.json.error, 'form_required');

    // Every field checked on the server, with an answer per field.
    r = await v.send('', { pass: cfg.pass, form: '1', name: '', email: 'nope', phone: '12', practice: '' });
    assert.equal(r.json.error, 'invalid_form');
    assert.deepEqual(r.json.fields, { name: 'required', email: 'invalid', phone: 'invalid', practice: 'required' });
    r = await v.send('', { pass: cfg.pass, form: '1', name: 'Mia Lopez', email: 'mia@example.test', phone: '', practice: '   ' });
    assert.deepEqual(r.json.fields, { phone: 'required', practice: 'required' });

    r = await v.send('', { pass: cfg.pass, form: '1', name: 'Mia Lopez', email: 'Mia@Example.test', phone: '+1 (555) 010-2030', practice: 'Bright Smile Dental', topic: 'Billing', client_id: 'formclient01' });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    assert.equal(r.json.message.kind, 'form');
    const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token = '${v.token}'`).id;
    const row = one(E.cfg, `SELECT visitor_name, visitor_email, visitor_phone, visitor_practice, visitor_topic, widget_open FROM conversations WHERE id = ${cid}`);
    assert.deepEqual(row, { visitor_name: 'Mia Lopez', visitor_email: 'mia@example.test', visitor_phone: '+1 (555) 010-2030', visitor_practice: 'Bright Smile Dental', visitor_topic: null, widget_open: 1 }, 'typed practice name stored; an old-style topic is ignored');

    // The visitor sees it again after a reload; the team sees a card, the phone, the topic, the green light.
    const p = await v.poll();
    assert.equal(p.json.messages[0].kind, 'form');
    assert.match(p.json.messages[0].body, /^Name: Mia Lopez\nEmail: mia@example.test\nPhone: \+1 \(555\) 010-2030\nClinic name: Bright Smile Dental$/);
    const d = await admin.api('messages', { conversation_id: cid });
    assert.equal(d.json.messages[0].kind, 'form');
    assert.equal(d.json.conversation.visitor_phone, '+1 (555) 010-2030');
    assert.equal(d.json.conversation.practice, 'Bright Smile Dental');
    assert.equal(d.json.conversation.practice_label, 'Clinic name');
    const list = await admin.api('conversations', { status: 'all' });
    const item = list.json.conversations.find(c => c.id === cid);
    assert.equal(item.practice, 'Bright Smile Dental');
    assert.match(item.preview, /Bright Smile Dental/);
    assert.match(item.preview, /form/i);

    // Once in the chat, ordinary messages flow.
    r = await v.send('Do you take my insurance?');
    assert.equal(r.json.ok, true);
    // Optional / hidden fields.
    setTheme({ prechat_phone: 'hidden', prechat_practice: 'hidden' });
    const w = new Visitor(base, E.keys.Alpha, ORIGIN, '10.17.0.2');
    r = await w.send('', { form: '1', name: 'Noor', email: 'noor@example.test', phone: '555 123 4567', practice: 'Should Not Store' });
    assert.equal(r.json.ok, true);
    assert.equal(one(E.cfg, `SELECT visitor_phone FROM conversations WHERE visitor_token = '${w.token}'`).visitor_phone, null, 'a hidden field is never stored');
    assert.equal(one(E.cfg, `SELECT visitor_practice FROM conversations WHERE visitor_token = '${w.token}'`).visitor_practice, null);

    // Export carries phone and practice name.
    const csv = await admin.req(`/admin/export.php?format=csv&ids=${cid}`);
    assert.match(csv.text, /"Visitor phone","Practice name",Speciality/);
    assert.match(csv.text, /Bright Smile Dental/);
    assert.match(csv.text, /\+1 \(555\) 010-2030/);
  } finally {
    setTheme({ prechat: 'off' });
  }
});

test('presence light: green with the chat open, yellow when closed, red after leaving', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.17.0.3');
  await v.send('hi there');
  const cid = +one(E.cfg, `SELECT id FROM conversations WHERE visitor_token = '${v.token}'`).id;
  const pres = async () => (await admin.api('messages', { conversation_id: cid })).json.conversation.presence;
  const listPres = async () => (await admin.api('conversations', { status: 'all' })).json.conversations.find(c => c.id === cid).presence;
  assert.equal(await pres(), 'chat', 'sending means the chat box is open');
  await v.poll({ open: '0' });
  assert.equal(await pres(), 'site');
  assert.equal(await listPres(), 'site');
  await v.poll({ open: '1' });
  assert.equal(await pres(), 'chat');
  // Leaving the page: the beacon marks them gone at once...
  await v.call('track', { token: v.token, left: '1' });
  assert.equal(await pres(), 'left');
  assert.equal(await listPres(), 'left');
  // ...and the next page of the site brings them back.
  await v.poll({ open: '0' });
  assert.equal(await pres(), 'site');
  // No check-in for a while: gone.
  sql(E.cfg, `UPDATE conversations SET visitor_seen_at = UTC_TIMESTAMP() - INTERVAL 5 MINUTE WHERE id = ${cid}`);
  assert.equal(await pres(), 'left');
});

/* ---------------- Live visitors ---------------- */
test('live visitors: every browser checks in, the team sees them, invites become a chat owned by the inviter', async () => {
  sql(E.cfg, `UPDATE projects SET theme_json = JSON_SET(COALESCE(theme_json,'{}'), '$.prechat', 'on') WHERE id = ${E.pj.Alpha}`);
  try {
    const vid = 'a1b2c3d4e5f6a7b8c9d0e1f2';
    const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.18.0.1');
    const info = JSON.stringify({ visits: 2, first: Date.now() - 864e5, total_time: 30, total_pages: 3, session: { start: Date.now() - 125000, ref: 'https://www.google.com/', land: 'https://www.example.test/', utm: {}, pages: [{ u: 'https://www.example.test/pricing', t: 'Pricing', at: Date.now() - 60000, s: 40 }] }, prev: [], device: { mobile: false, lang: 'en-US' } });
    let r = await v.call('ping', { vid, page: 'https://www.example.test/pricing', title: 'Pricing', open: '0', hidden: '0', info });
    assert.equal(r.json.ok, true);
    assert.equal(r.json.invite, undefined);
    // Bad ids are ignored.
    r = await v.call('ping', { vid: 'nope', page: 'https://x.test/' });
    assert.equal(r.json.ok, true);

    // The team sees them, with page, time on site, source; other teams don't.
    let list = (await sam.api('live_visitors', { project_id: E.pj.Alpha })).json.visitors;
    let me = list.find(x => x.project_id === E.pj.Alpha && x.page_title === 'Pricing');
    assert.ok(me, 'listed');
    assert.equal(me.status, 'browsing');
    assert.equal(me.visits, 2);
    assert.equal(me.ref, 'https://www.google.com/');
    assert.ok(Date.now() - new Date(me.arrived_at) < 30000, 'time on site starts at zero when they arrive (not from an older visit)');
    assert.equal((await olly.api('live_visitors', { project_id: E.pj.Alpha })).json.visitors.some(x => x.id === me.id), false);
    assert.equal((await olly.api('invite_visitor', { visitor_id: me.id, body: 'hi' }, 'POST')).status, 404);

    // Tab in the background, then invited by Sam.
    await v.call('ping', { vid, page: 'https://www.example.test/pricing', title: 'Pricing', open: '0', hidden: '1' });
    me = (await sam.api('live_visitors', { project_id: E.pj.Alpha })).json.visitors.find(x => x.id === me.id);
    assert.equal(me.status, 'idle');
    r = await sam.api('invite_visitor', { visitor_id: me.id, body: 'Hi! Can I help with pricing?' }, 'POST');
    assert.equal(r.json.ok, true);
    r = await v.call('ping', { vid, page: 'https://www.example.test/pricing', open: '0', hidden: '0' });
    assert.equal(r.json.invite.body, 'Hi! Can I help with pricing?');
    assert.equal(r.json.invite.name, 'Sam Agent');
    const invId = r.json.invite.id;
    await v.call('ping', { vid, inv: String(invId), inv_state: 'seen' });
    me = (await sam.api('live_visitors', { project_id: E.pj.Alpha })).json.visitors.find(x => x.id === me.id);
    assert.equal(me.status, 'invited');
    assert.equal(me.invite.state, 'seen');

    // A forged invite id doesn't skip the form.
    const pass = (await v.call('config')).json.pass;
    r = await v.call('send', { body: 'yes please', pass, vid, invite: String(invId + 5), client_id: 'invclient001' });
    assert.equal(r.json.error, 'form_required');
    // The real answer: a chat, invite first, owned by Sam, no form needed.
    r = await v.call('send', { body: 'Yes please, how much is it?', pass, vid, invite: String(invId), client_id: 'invclient002' });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    assert.equal(r.json.intro.sender, 'agent');
    assert.equal(r.json.intro.body, 'Hi! Can I help with pricing?');
    v.token = r.json.token;
    const c = one(E.cfg, `SELECT id, assigned_user_id FROM conversations WHERE visitor_token = '${v.token}'`);
    assert.equal(+c.assigned_user_id, E.ids.sam);
    const d = await sam.api('messages', { conversation_id: +c.id });
    assert.deepEqual(d.json.messages.map(m => m.sender), ['agent', 'visitor']);
    assert.ok(d.json.events.some(e => e.type === 'invited'));
    me = (await sam.api('live_visitors', { project_id: E.pj.Alpha })).json.visitors.find(x => x.id === me.id);
    assert.equal(me.status, 'chatting');
    assert.equal(me.conversation_id, +c.id);
    // The same invite can't start a second chat.
    const v2 = new Visitor(base, E.keys.Alpha, ORIGIN, '10.18.0.1');
    r = await v2.call('send', { body: 'again', pass, vid, invite: String(invId), client_id: 'invclient003' });
    assert.equal(r.json.error, 'form_required');
    // Can't invite someone already chatting.
    assert.equal((await sam.api('invite_visitor', { visitor_id: me.id, body: 'hi' }, 'POST')).json.error, 'already_chatting');

    // Leaving: no longer listed, can't be invited, and the row is deleted (nothing is kept about people who left).
    const w = new Visitor(base, E.keys.Alpha, ORIGIN, '10.18.0.2');
    const vid2 = 'ffffffffffffffffffff0001';
    await w.call('ping', { vid: vid2, page: 'https://www.example.test/', title: 'Home' });
    const goneId = (await sam.api('live_visitors', { project_id: E.pj.Alpha })).json.visitors.find(x => x.page_title === 'Home').id;
    await w.call('ping', { vid: vid2, left: '1' });
    let list2 = (await sam.api('live_visitors', { project_id: E.pj.Alpha })).json.visitors;
    assert.equal(list2.some(x => x.id === goneId), false);
    assert.equal((await sam.api('invite_visitor', { visitor_id: goneId, body: 'hi' }, 'POST')).json.error, 'visitor_left');
    // Moving to another page of the website (closed page, then a check-in from the next one) keeps the visit.
    await w.call('ping', { vid: vid2, page: 'https://www.example.test/about', title: 'About' });
    list2 = (await sam.api('live_visitors', { project_id: E.pj.Alpha })).json.visitors;
    assert.equal(list2.find(x => x.id === goneId)?.page_title, 'About');
    // A closed page over a minute old, or no check-in for 2.5 minutes: deleted when the page next loads.
    await w.call('ping', { vid: vid2, left: '1' });
    sql(E.cfg, `UPDATE live_visitors SET left_at = UTC_TIMESTAMP() - INTERVAL 61 SECOND WHERE id = ${goneId}`);
    const vid3 = 'ffffffffffffffffffff0002';
    await w.call('ping', { vid: vid3, page: 'https://www.example.test/', title: 'Quiet' });
    sql(E.cfg, `UPDATE live_visitors SET seen_at = UTC_TIMESTAMP() - INTERVAL 151 SECOND WHERE vid = '${vid3}'`);
    list2 = (await sam.api('live_visitors', { project_id: E.pj.Alpha })).json.visitors;
    assert.equal(list2.some(x => x.id === goneId || x.page_title === 'Quiet'), false);
    assert.equal(one(E.cfg, `SELECT COUNT(*) AS n FROM live_visitors WHERE vid IN ('${vid2}', '${vid3}')`).n, 0);

    // A flood of made-up visitors from one network is capped.
    const rowsSql = Array.from({ length: 120 }, (_, i) => `(${E.pj.Alpha}, '${String(i).padStart(24, 'e')}', '10.18.9.9', UTC_TIMESTAMP(), UTC_TIMESTAMP(), UTC_TIMESTAMP())`).join(',');
    sql(E.cfg, `INSERT INTO live_visitors (project_id, vid, ip_bucket, arrived_at, created_at, seen_at) VALUES ${rowsSql}`);
    const flood = new Visitor(base, E.keys.Alpha, ORIGIN, '10.18.9.9');
    r = await flood.call('ping', { vid: 'dddddddddddddddddddd0001', page: 'https://www.example.test/' });
    assert.equal(r.json.ok, true);
    assert.equal(one(E.cfg, "SELECT COUNT(*) AS n FROM live_visitors WHERE vid = 'dddddddddddddddddddd0001'").n, 0);
    sql(E.cfg, "DELETE FROM live_visitors WHERE ip_bucket = '10.18.9.9'");
  } finally {
    sql(E.cfg, `UPDATE projects SET theme_json = JSON_SET(COALESCE(theme_json,'{}'), '$.prechat', 'off') WHERE id = ${E.pj.Alpha}`);
  }
});

test('live visitors: time on site starts at zero, keeps running across pages, restarts after leaving', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.21.0.1');
  const vid = 'abcabcabcabcabcabcab0001';
  const arrived = () => one(E.cfg, `SELECT TIMESTAMPDIFF(SECOND, arrived_at, UTC_TIMESTAMP()) s FROM live_visitors WHERE vid = '${vid}'`).s;
  // A browser that says its visit began an hour ago still starts at zero on the server.
  const info = JSON.stringify({ visits: 2, session: { start: Date.now() - 3600e3, pages: [] } });
  await v.call('ping', { vid, page: 'https://www.example.test/', title: 'Home', info });
  assert.ok(+arrived() <= 2, 'new arrival starts at zero');
  // Ten minutes on the site, then a move to another page (old page closes, new one checks in): time kept.
  sql(E.cfg, `UPDATE live_visitors SET arrived_at = UTC_TIMESTAMP() - INTERVAL 10 MINUTE WHERE vid = '${vid}'`);
  await v.call('ping', { vid, left: '1' });
  await v.call('ping', { vid, page: 'https://www.example.test/pricing', title: 'Pricing', info });
  assert.ok(+arrived() >= 599, 'changing page keeps the time');
  // Left the website (page closed over a minute ago), then came back: zero again.
  await v.call('ping', { vid, left: '1' });
  sql(E.cfg, `UPDATE live_visitors SET left_at = UTC_TIMESTAMP() - INTERVAL 90 SECOND WHERE vid = '${vid}'`);
  await v.call('ping', { vid, page: 'https://www.example.test/', title: 'Home', info });
  assert.ok(+arrived() <= 2, 'back after leaving: starts at zero');
  // Gone quiet for over 2.5 minutes (closed the phone), then back: zero again.
  sql(E.cfg, `UPDATE live_visitors SET arrived_at = UTC_TIMESTAMP() - INTERVAL 20 MINUTE, seen_at = UTC_TIMESTAMP() - INTERVAL 200 SECOND WHERE vid = '${vid}'`);
  await v.call('ping', { vid, page: 'https://www.example.test/', title: 'Home', info });
  assert.ok(+arrived() <= 2, 'back after going quiet: starts at zero');
  sql(E.cfg, `DELETE FROM live_visitors WHERE vid = '${vid}'`);
});

test('chat button colours: closed and open background and icon, empty = brand colours', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.21.0.2');
  let c = (await v.call('config')).json.config;
  for (const k of ['launcher_bg', 'launcher_icon_color', 'launcher_open_bg', 'launcher_open_icon']) assert.equal(c[k], '', `${k} empty by default`);
  sql(E.cfg, `UPDATE projects SET theme_json = JSON_SET(COALESCE(theme_json,'{}'), '$.launcher_bg', '#112233', '$.launcher_icon_color', '#FFEE00', '$.launcher_open_bg', '#FFFFFF', '$.launcher_open_icon', '#E5484D', '$.launcher_icon_color_bad', 'x') WHERE id = ${E.pj.Alpha}`);
  try {
    c = (await v.call('config')).json.config;
    assert.deepEqual([c.launcher_bg, c.launcher_icon_color, c.launcher_open_bg, c.launcher_open_icon], ['#112233', '#FFEE00', '#FFFFFF', '#E5484D']);
    sql(E.cfg, `UPDATE projects SET theme_json = JSON_SET(theme_json, '$.launcher_bg', 'red;background:url(x)') WHERE id = ${E.pj.Alpha}`);
    c = (await v.call('config')).json.config;
    assert.notEqual(c.launcher_bg, 'red;background:url(x)', 'only real colours get through');
  } finally {
    sql(E.cfg, `UPDATE projects SET theme_json = JSON_REMOVE(theme_json, '$.launcher_bg', '$.launcher_icon_color', '$.launcher_open_bg', '$.launcher_open_icon', '$.launcher_icon_color_bad') WHERE id = ${E.pj.Alpha}`);
  }
});

test('live visitors page renders for agents', async () => {
  const r = await sam.page('/admin/visitors.php');
  assert.equal(r.status, 200);
  assert.match(r.text, /data-live/);
  assert.match(r.text, /Invite to chat/);
  assert.match(r.text, /href="visitors.php"/);
});

test('live visitors: one project at a time; never another team\'s', async () => {
  const v = new Visitor(base, E.keys.Beta, 'https://beta.test', '10.19.0.1');
  await v.call('ping', { vid: 'b0b0b0b0b0b0b0b0b0b0b0b0', page: 'https://beta.test/', title: 'Beta home' });
  const alpha = (await admin.api('live_visitors', { project_id: E.pj.Alpha })).json.visitors;
  assert.equal(alpha.some(x => x.page_title === 'Beta home'), false, 'Alpha shows only Alpha');
  assert.ok((await admin.api('live_visitors', { project_id: E.pj.Beta })).json.visitors.some(x => x.page_title === 'Beta home'));
  assert.deepEqual((await admin.api('live_visitors', {})).json.visitors, [], 'no project chosen: nothing');
  assert.deepEqual((await sam.api('live_visitors', { project_id: E.pj.Beta })).json.visitors, [], 'not on that team');
  const page = await admin.page('/admin/visitors.php');
  assert.doesNotMatch(page.text, /All my websites/);
});

test('leads sheet: per project, search, dates, CSV; other teams left out; leads stay when the chat is deleted', async () => {
  const v = new Visitor(base, E.keys.Alpha, ORIGIN, '10.20.0.1');
  sql(E.cfg, `UPDATE projects SET theme_json = JSON_SET(COALESCE(theme_json,'{}'), '$.prechat', 'on', '$.prechat_phone', 'optional', '$.prechat_practice', 'optional') WHERE id = ${E.pj.Alpha}`);
  try {
    const r = await v.send('', { form: '1', name: 'Leah Lead', email: 'leah@lead.example', phone: '+44 20 7946 0001', practice: 'Leah Dental Care' });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    assert.equal(r.json.ok, true);
  } finally {
    sql(E.cfg, `UPDATE projects SET theme_json = JSON_SET(COALESCE(theme_json,'{}'), '$.prechat', 'off') WHERE id = ${E.pj.Alpha}`);
  }
  let p = await sam.page(`/admin/leads.php?project=${E.pj.Alpha}`);
  assert.equal(p.status, 200);
  assert.match(p.text, /Leah Lead/);
  assert.match(p.text, /leah@lead\.example/);
  assert.match(p.text, /\+44 20 7946 0001/);
  assert.match(p.text, /Leah Dental Care/);
  assert.match(p.text, /<th scope="col">(Practice name|Clinic name)<\/th>/, 'the column uses the field name set on the project');
  p = await sam.page(`/admin/leads.php?project=${E.pj.Alpha}&q=dental+care`);
  assert.match(p.text, /Leah Lead/, 'search finds the practice name');
  p = await sam.page(`/admin/leads.php?project=${E.pj.Alpha}&q=nobody-matches-this`);
  assert.doesNotMatch(p.text, /Leah Lead/);
  p = await sam.page(`/admin/leads.php?project=${E.pj.Alpha}&from=2000-01-01&to=2000-01-02`);
  assert.doesNotMatch(p.text, /Leah Lead/);
  const csv = await sam.req(`/admin/leads.php?project=${E.pj.Alpha}&format=csv&q=leah`);
  assert.match(csv.headers.get('content-disposition'), /leads-Alpha-/);
  assert.match(csv.text, /Name,Email,Phone/);
  assert.match(csv.text, /"Leah Lead",leah@lead\.example,"'\+44 20 7946 0001","Leah Dental Care",,/);
  // Olly (Beta only) can't see Alpha's leads: he gets his own project instead.
  p = await olly.page(`/admin/leads.php?project=${E.pj.Alpha}`);
  assert.doesNotMatch(p.text, /Leah Lead/);
  // Leads are kept when their chat goes to the Trash...
  const cid = +one(E.cfg, "SELECT id FROM conversations WHERE visitor_email = 'leah@lead.example'").id;
  assert.equal((await admin.api('delete_conversation', { conversation_id: cid }, 'POST')).status, 200);
  p = await sam.page(`/admin/leads.php?project=${E.pj.Alpha}`);
  assert.match(p.text, /Leah Lead/);
  assert.match(p.text, /In Trash/);
  // ...and when it is deleted forever: the details stay, the chat link goes.
  assert.equal((await admin.api('purge_conversation', { conversation_id: cid, confirm: 'DELETE' }, 'POST')).status, 200);
  assert.equal(one(E.cfg, `SELECT COUNT(*) n FROM conversations WHERE id = ${cid}`).n, 0);
  p = await sam.page(`/admin/leads.php?project=${E.pj.Alpha}`);
  assert.match(p.text, /Leah Lead/);
  assert.match(p.text, /leah@lead\.example/);
  assert.match(p.text, /\+44 20 7946 0001/);
  assert.match(p.text, /Chat deleted/);
  assert.doesNotMatch(p.text, new RegExp(`inbox\\.php\\?c=${cid}"`));
  const csv2 = await sam.req(`/admin/leads.php?project=${E.pj.Alpha}&format=csv&q=leah`);
  assert.match(csv2.text, /"Leah Lead",leah@lead\.example,"'\+44 20 7946 0001","Leah Dental Care",,.*Chat deleted/);
  // An email given later (no form) becomes a lead too, and survives Empty Trash.
  const v2 = new Visitor(base, E.keys.Alpha, ORIGIN, '10.20.0.2');
  assert.equal((await v2.send('hello there', { name: '', email: '' })).json.ok, true);
  assert.equal(one(E.cfg, `SELECT COUNT(*) n FROM leads l JOIN conversations c ON c.id = l.conversation_id WHERE c.visitor_token = '${v2.token}'`).n, 0, 'no details yet: not a lead');
  assert.equal((await v2.call('identify', { token: v2.token, name: 'Ivy Later', email: 'ivy@later.example' })).json.ok, true);
  const cid2 = +one(E.cfg, "SELECT id FROM conversations WHERE visitor_email = 'ivy@later.example'").id;
  await admin.api('delete_conversation', { conversation_id: cid2 }, 'POST');
  assert.equal((await admin.api('empty_trash', { confirm: 'DELETE' }, 'POST')).status, 200);
  p = await sam.page(`/admin/leads.php?project=${E.pj.Alpha}&q=ivy`);
  assert.match(p.text, /Ivy Later/);
  assert.match(p.text, /ivy@later\.example/);
});
