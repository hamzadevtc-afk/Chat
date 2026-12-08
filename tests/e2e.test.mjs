// Browser end-to-end tests (Playwright + Chromium). Run: node --test tests/e2e.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { freshInstall, sql, one, sleep, ROOT } from './lib.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ART = join(ROOT, 'tests', 'artifacts');
mkdirSync(ART, { recursive: true });

let E, browser, site, SITE;
const consoleErrors = [];
const SITE_PORT = 8099;

function watch(page, label) {
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(`${label}: ${m.text()}`); });
  page.on('pageerror', e => consoleErrors.push(`${label}: PAGEERROR ${e.message}`));
}
/** Counts every synthesised tone (oscillator start) so sound alerts can be asserted. */
const SOUND_PROBE = () => {
  window.__tones = 0;
  const C = window.AudioContext || window.webkitAudioContext;
  if (!C) return;
  const orig = C.prototype.createOscillator;
  C.prototype.createOscillator = function () { const o = orig.call(this); const s = o.start.bind(o); o.start = (...a) => { window.__tones++; return s(...a); }; return o; };
};

async function agentContext(email, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 }, ...opts });
  await ctx.addInitScript(SOUND_PROBE);
  const p = await ctx.newPage();
  watch(p, email);
  await p.goto(E.server.url + '/admin/login.php');
  await p.fill('input[name=email]', email);
  await p.fill('input[name=password]', email.startsWith('admin') ? 'adminpass123' : 'agentpass123');
  await Promise.all([p.waitForURL(/index\.php/), p.click('button.btn.primary')]);
  return { ctx, page: p };
}
async function visitorPage(opts = {}) {
  // Every test visitor comes from 127.0.0.1: move earlier test chats out of the
  // "5 new chats per IP per hour" anti-spam window so tests don't throttle each other.
  sql(E.cfg, 'UPDATE conversations SET created_at = created_at - INTERVAL 2 HOUR');
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...opts });
  const p = await ctx.newPage();
  watch(p, 'visitor');
  await p.goto(SITE);
  await p.waitForSelector('lc-chat-widget', { state: 'attached' });
  return { ctx, page: p, w: (sel, o) => p.locator('lc-chat-widget').locator(sel, o) };
}
// "6:48 PM · Sent" (a plain 'Sent' would also match "Not sent": Playwright text match is case-insensitive)
const SENT = /· (Sent|Seen)$/;
const convOf = msg => +one(E.cfg, `SELECT conversation_id c FROM messages WHERE body='${msg}' ORDER BY id DESC LIMIT 1`).c;

before(async () => {
  E = await freshInstall({ name: 'e2e', db: 'lc_t_e2e', port: 8098 });
  site = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    const title = { '/pricing': 'Pricing plans', '/contact': 'Contact us' }[req.url.split('?')[0]] || 'Host site';
    res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>
      <body style="margin:0;font-family:sans-serif"><h1 style="padding:20px">A customer website</h1><p style="padding:0 20px">Lorem ipsum.</p>
      <script src="${E.server.url}/widget.js?v=test" data-key="${E.keys.Alpha}" async></script></body></html>`);
  }).listen(SITE_PORT);
  SITE = `http://127.0.0.1:${SITE_PORT}/`;
  // Autoplay allowed so the sound probe can observe alerts in headless Chromium.
  browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
});
after(async () => {
  await browser?.close();
  site?.close();
  E.server.stop();
});

test('greeting bubble: delayed, dismissible, not repeated, opens the chat', async () => {
  const v = await visitorPage();
  const gr = v.w('.gr');
  await gr.waitFor({ state: 'visible', timeout: 4000 });
  assert.match(await gr.innerText(), /Hi there! 👋 We're here to help\. Our support team is available 24\/7\./);
  await v.page.screenshot({ path: join(ART, 'widget-greeting.png') });
  await v.w('.gr .x').click();
  await gr.waitFor({ state: 'hidden' });
  await v.page.reload();
  await v.page.waitForSelector('lc-chat-widget', { state: 'attached' });
  await sleep(2000);
  assert.equal(await gr.isVisible(), false, 'dismissed greeting stays hidden (once per day)');
  await v.ctx.close();

  const v2 = await visitorPage();
  await v2.w('.gr').waitFor({ state: 'visible', timeout: 4000 });
  await v2.w('.gr').click();
  await v2.w('.panel.show').waitFor();
  await v2.w('.gr').waitFor({ state: 'hidden', timeout: 1000 }); // fades out in 200 ms
  await v2.ctx.close();
});

test('auto-open: opens the chat by itself once, never after the visitor closes it; popup shows the sender name', async () => {
  const theme = r => sql(E.cfg, `UPDATE projects SET theme_json='${JSON.stringify(r)}' WHERE name='Alpha'`);
  theme({ greeting_delay: 1, sound: 'on', greeting_name: 'Sara from Support', greeting_text: 'How may I help you?', auto_open: 'all', auto_open_delay: 2 });
  try {
    const v = await visitorPage();
    await v.w('.gr').waitFor({ state: 'visible', timeout: 4000 });
    assert.match(await v.w('.gr').innerText(), /Sara from Support[\s\S]*How may I help you\?/);
    assert.equal(await v.w('.gb').isVisible(), true, 'launcher shows the "1" badge with the popup');
    await v.w('.panel.show').waitFor({ timeout: 5000 });                 // opened by itself
    assert.equal(await v.page.evaluate(() => document.activeElement?.tagName), 'BODY', 'auto-open does not steal focus');
    await v.w('.panel .x, .panel [aria-label="Close chat"]').first().click();
    await v.page.reload();
    await v.page.waitForSelector('lc-chat-widget', { state: 'attached' });
    await sleep(4000);
    assert.equal(await v.w('.panel.show').count(), 0, 'does not auto-open again in the same session');
    await v.ctx.close();

    theme({ greeting_delay: 1, sound: 'on', auto_open: 'off', auto_open_delay: 1 });
    const v2 = await visitorPage();
    await v2.w('.gr').waitFor({ state: 'visible', timeout: 4000 });
    await sleep(2500);
    assert.equal(await v2.w('.panel.show').count(), 0, 'auto_open off: only the popup');
    await v2.ctx.close();
  } finally {
    theme({ greeting_delay: 1, sound: 'on' });
  }
});

test('multi-agent real-time: alerts once per agent (not per tab), presence, typing, Seen, reply', async () => {
  const sam = await agentContext('sam@example.test');
  const samTab2 = await sam.ctx.newPage(); watch(samTab2, 'sam-tab2');
  await sam.page.goto(E.server.url + '/admin/inbox.php');
  await samTab2.goto(E.server.url + '/admin/index.php');
  const kim = await agentContext('kim@example.test');
  await kim.page.goto(E.server.url + '/admin/inbox.php');
  const olly = await agentContext('olly@example.test'); // no access to Alpha
  await olly.page.goto(E.server.url + '/admin/inbox.php');
  await sleep(6000); // first heartbeats set each device's baseline

  const v = await visitorPage();
  await v.w('.launcher').click();
  await v.w('textarea').fill('Hello, I need help with my invoice');
  await v.w('textarea').press('Enter');
  await v.w('.msg.v .tm', { hasText: SENT }).first().waitFor();
  assert.match(await v.w('.msg.v .tm').last().innerText(), /Sent/);
  const cid = convOf('Hello, I need help with my invoice');

  // Both agents get the new chat without reloading
  await sam.page.locator(`.conv-item[data-id="${cid}"]`).waitFor({ timeout: 12000 });
  await kim.page.locator(`.conv-item[data-id="${cid}"]`).waitFor({ timeout: 12000 });
  // In-app toast: exactly one of Sam's two tabs shows it (it lives 6 s).
  await Promise.any([sam.page.locator('.toast').first().waitFor({ timeout: 12000 }), samTab2.locator('.toast').first().waitFor({ timeout: 12000 })]);
  await sleep(1500);
  const toasts = await sam.page.locator('.toast').count() + await samTab2.locator('.toast').count();
  assert.equal(toasts, 1, 'one in-app toast for Sam, not one per tab');
  await sleep(5000);
  const samTones = (await sam.page.evaluate(() => window.__tones)) + (await samTab2.evaluate(() => window.__tones));
  const kimTones = await kim.page.evaluate(() => window.__tones);
  const ollyTones = await olly.page.evaluate(() => window.__tones);
  assert.equal(samTones, 3, 'one chime (3 notes) for Sam across both tabs');
  assert.equal(kimTones, 3, 'one chime for Kim');
  assert.equal(ollyTones, 0, 'no alert for an agent without access');
  assert.match(await sam.page.locator('[data-badge-total]').innerText(), /^[1-9]/);

  // Sam opens it → visitor sees "Seen"; Kim sees Sam's presence + activity
  await sam.page.locator(`.conv-item[data-id="${cid}"]`).click();
  await sam.page.locator('.tm.visitor').first().waitFor();
  await v.w('.msg.v .tm', { hasText: 'Seen' }).first().waitFor({ timeout: 8000 });
  await kim.page.locator(`.conv-item[data-id="${cid}"]`).click();
  await kim.page.locator('.presence', { hasText: 'Sam Agent' }).waitFor({ timeout: 8000 });
  await kim.page.locator('.ev', { hasText: 'Sam Agent' }).first().waitFor();
  await sam.page.locator('.presence', { hasText: 'Kim Agent' }).waitFor({ timeout: 8000 });

  // Sam types → visitor sees typing dots, Kim sees "typing a reply"
  await sam.page.locator('.reply textarea').pressSequentially('Sure, ');
  await v.w('.ty').waitFor({ state: 'visible', timeout: 8000 });
  await kim.page.locator('.presence', { hasText: 'typing' }).waitFor({ timeout: 8000 });
  await sam.page.locator('.reply textarea').pressSequentially('what is the invoice number?');
  await sam.page.locator('.reply textarea').press('Enter');
  await v.w('.msg.a', { hasText: 'what is the invoice number?' }).waitFor({ timeout: 8000 });
  await kim.page.locator('.tm.agent', { hasText: 'what is the invoice number?' }).waitFor({ timeout: 8000 });
  await sam.page.locator('.tm.agent .meta .seen').first().waitFor({ timeout: 8000 }); // visitor has the panel open
  await sam.page.screenshot({ path: join(ART, 'dashboard-conversation.png') });
  await kim.page.screenshot({ path: join(ART, 'dashboard-presence.png') });
  await v.page.screenshot({ path: join(ART, 'widget-conversation.png') });
  assert.equal(+one(E.cfg, `SELECT COUNT(*) n FROM messages WHERE conversation_id=${cid} AND sender='agent'`).n, 1);

  // Sam's own reply did not trigger an alert, and nothing was double-delivered
  await sleep(5500);
  assert.equal(await sam.page.evaluate(() => window.__tones) + await samTab2.evaluate(() => window.__tones), 3);

  for (const c of [sam.ctx, kim.ctx, olly.ctx, v.ctx]) await c.close();
});

test('visitor offline: message is kept, retried automatically, stored once', async () => {
  const v = await visitorPage();
  await v.w('.launcher').click();
  await v.w('textarea').fill('first, online');
  await v.w('textarea').press('Enter');
  await v.w('.msg.v .tm', { hasText: SENT }).waitFor();
  await v.ctx.setOffline(true);
  await v.w('textarea').fill('typed while offline');
  await v.w('textarea').press('Enter');
  await v.w('.msg.v.f').waitFor({ timeout: 20000 });
  assert.match(await v.w('.msg.v.f .tm').innerText(), /retry/i);
  await v.w('.off').waitFor({ state: 'visible', timeout: 10000 });
  await v.page.screenshot({ path: join(ART, 'widget-offline.png') });
  await v.ctx.setOffline(false);
  await v.page.evaluate(() => window.dispatchEvent(new Event('online')));
  await v.w('.msg.v .tm', { hasText: SENT }).nth(1).waitFor({ timeout: 15000 });
  assert.equal(await v.w('.msg.v.f').count(), 0);
  assert.equal(+one(E.cfg, "SELECT COUNT(*) n FROM messages WHERE body='typed while offline'").n, 1);
  // reload: history comes back from the server, not from localStorage
  await v.page.reload();
  await v.w('.launcher').click();
  await v.w('.msg.v', { hasText: 'typed while offline' }).waitFor();
  await v.ctx.close();
});

test('widget: a second message sent before the first returns stays in the same conversation, in order', async () => {
  sql(E.cfg, "UPDATE users SET is_away=0, last_seen_at=UTC_TIMESTAMP() WHERE email='sam@example.test'"); // an agent is online
  const v = await visitorPage();
  let first = true;
  await v.ctx.route('**/api/widget.php?action=send', async route => {
    if (first) { first = false; await sleep(1500); } // slow server for the very first message
    await route.continue();
  });
  await v.w('.launcher').click();
  await v.w('textarea').fill('quick one');
  await v.w('textarea').press('Enter');
  await v.w('textarea').fill('quick two');
  await v.w('textarea').press('Enter');
  await v.w('.msg.v .tm', { hasText: SENT }).nth(1).waitFor({ timeout: 15000 });
  assert.equal(convOf('quick one'), convOf('quick two'));
  const ids = sql(E.cfg, `SELECT body FROM messages WHERE body LIKE 'quick %' ORDER BY id`).map(r => r.body);
  assert.deepEqual(ids, ['quick one', 'quick two']);
  await v.ctx.close();
});

test('widget: messages typed while the first one waits are all kept when the server asks for an email first', async () => {
  sql(E.cfg, "UPDATE users SET is_away=0, last_seen_at=UTC_TIMESTAMP() WHERE email='sam@example.test'"); // an agent is online
  const v = await visitorPage();
  let first = true;
  await v.ctx.route('**/api/widget.php?action=send', async route => {
    if (!first) return route.continue();
    first = false; // everyone went away between page load and the first message
    await sleep(1500);
    await route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'email_required' }) });
  });
  await v.w('.launcher').click();
  for (const t of ['held one', 'held two', 'held three']) { await v.w('textarea').fill(t); await v.w('textarea').press('Enter'); }
  await v.w('form.form input[type=email]').waitFor({ state: 'visible', timeout: 8000 });
  await v.w('form.form input[type=email]').fill('held@example.test');
  await v.w('form.form button[type=submit]').click();
  await v.w('.msg.v .tm', { hasText: SENT }).nth(2).waitFor({ timeout: 15000 });
  assert.deepEqual(sql(E.cfg, "SELECT body FROM messages WHERE body LIKE 'held %' ORDER BY id").map(r => r.body), ['held one', 'held two', 'held three']);
  assert.equal(new Set(['held one', 'held two', 'held three'].map(convOf)).size, 1);
  for (let i = consoleErrors.length - 1; i >= 0; i--) if (/visitor: .*status of 422/.test(consoleErrors[i])) consoleErrors.splice(i, 1);
  await v.ctx.close();
});

test('widget: when the first message fails, the ones behind it keep their order', async () => {
  sql(E.cfg, "UPDATE users SET is_away=0, last_seen_at=UTC_TIMESTAMP() WHERE email='sam@example.test'"); // an agent is online
  const v = await visitorPage();
  let first = true;
  await v.ctx.route('**/api/widget.php?action=send', async route => {
    if (!first) return route.continue();
    first = false;
    await sleep(1200);
    await route.abort(); // network failure for the very first send
  });
  await v.w('.launcher').click();
  await v.w('textarea').fill('order one'); await v.w('textarea').press('Enter');
  await v.w('textarea').fill('order two'); await v.w('textarea').press('Enter');
  await v.w('.msg.v .tm', { hasText: SENT }).nth(1).waitFor({ timeout: 20000 }); // automatic retry
  assert.deepEqual(sql(E.cfg, "SELECT body FROM messages WHERE body LIKE 'order %' ORDER BY id").map(r => r.body), ['order one', 'order two']);
  for (let i = consoleErrors.length - 1; i >= 0; i--) if (/visitor: .*ERR_FAILED/.test(consoleErrors[i])) consoleErrors.splice(i, 1);
  await v.ctx.close();
});

test('dashboard: a visitor message stored just before the agent replies is not skipped', async () => {
  const v = await visitorPage();
  await v.w('.launcher').click();
  await v.w('textarea').fill('race start');
  await v.w('textarea').press('Enter');
  await v.w('.msg.v .tm', { hasText: SENT }).waitFor();
  const cid = convOf('race start');
  const a = await agentContext('sam@example.test');
  await a.page.goto(E.server.url + '/admin/inbox.php?c=' + cid);
  await a.page.locator('.tm.visitor', { hasText: 'race start' }).waitFor();
  // Freeze the dashboard's background refresh so it cannot see the next visitor message by itself.
  const errMark = consoleErrors.length;
  await a.ctx.route('**/admin/api.php?action=heartbeat', r => r.abort());
  await a.ctx.route('**/admin/api.php?action=messages&*after_id*', r => r.abort());
  await sleep(800);
  await v.w('textarea').fill('race middle');
  await v.w('textarea').press('Enter');
  await v.w('.msg.v .tm', { hasText: SENT }).nth(1).waitFor();
  await a.ctx.unrouteAll({ behavior: 'ignoreErrors' });
  // drop only the console lines caused by the requests this test blocked on purpose
  for (let i = consoleErrors.length - 1; i >= errMark; i--) if (/ERR_FAILED/.test(consoleErrors[i])) consoleErrors.splice(i, 1);
  await a.page.locator('.reply textarea').fill('agent answer');
  await a.page.locator('.reply textarea').press('Enter');
  await a.page.locator('.tm.agent', { hasText: 'agent answer' }).waitFor();
  await a.page.locator('.tm.visitor', { hasText: 'race middle' }).waitFor({ timeout: 8000 });
  // and in the right order
  const order = await a.page.locator('.tm').allInnerTexts();
  assert.ok(order.findIndex(t => t.includes('race middle')) < order.findIndex(t => t.includes('agent answer')));
  await a.ctx.close(); await v.ctx.close();
});

test('delete → confirmation dialog → Trash → Undo; purge needs typed confirmation', async () => {
  const v = await visitorPage();
  await v.w('.launcher').click();
  await v.w('textarea').fill('please do not lose this');
  await v.w('textarea').press('Enter');
  await v.w('.msg.v .tm', { hasText: SENT }).waitFor();
  const cid = convOf('please do not lose this');
  await v.ctx.close(); // a widget still polling a deleted chat gets a (correct) 404, which the console check would flag
  const a = await agentContext('admin@example.test');
  await a.page.goto(E.server.url + '/admin/inbox.php?c=' + cid);
  await a.page.locator('.tm.visitor', { hasText: 'please do not lose this' }).waitFor();
  await a.page.locator('button[aria-label="Delete conversation"]').click();
  await a.page.locator('dialog[open]').waitFor();
  await a.page.screenshot({ path: join(ART, 'dashboard-delete-dialog.png') });
  await a.page.locator('dialog[open] [data-modal-cancel]').click();          // cancel does nothing
  assert.equal(one(E.cfg, `SELECT deleted_at FROM conversations WHERE id=${cid}`).deleted_at, null);
  await a.page.locator('button[aria-label="Delete conversation"]').click();
  await a.page.locator('dialog[open] [data-modal-ok]').click();
  await a.page.locator('.toast', { hasText: 'moved to Trash' }).waitFor();
  assert.notEqual(one(E.cfg, `SELECT deleted_at FROM conversations WHERE id=${cid}`).deleted_at, null);
  await a.page.locator('.toast button', { hasText: 'Undo' }).click();
  await a.page.locator('.toast', { hasText: 'restored' }).waitFor();
  assert.equal(one(E.cfg, `SELECT deleted_at FROM conversations WHERE id=${cid}`).deleted_at, null);
  await a.page.locator('.ev', { hasText: 'restored the conversation' }).waitFor({ timeout: 8000 });

  // Purge from Trash
  await a.page.locator('button[aria-label="Delete conversation"]').click();
  await a.page.locator('dialog[open] [data-modal-ok]').click();
  await a.page.locator('[data-status="trash"]').click();
  await a.page.locator(`.conv-item[data-id="${cid}"]`).click();
  await a.page.locator('.banner.danger').waitFor();
  await a.page.locator('.cv-actions button', { hasText: 'Delete forever' }).click();
  const ok = a.page.locator('dialog[open] [data-modal-ok]');
  assert.equal(await ok.isDisabled(), true, 'disabled until DELETE is typed');
  await a.page.locator('dialog[open] [data-modal-input]').fill('DELETE');
  await ok.click();
  await a.page.locator('.toast', { hasText: 'permanently deleted' }).waitFor();
  assert.equal(sql(E.cfg, `SELECT id FROM conversations WHERE id=${cid}`).length, 0);
  assert.deepEqual(sql(E.cfg, `SELECT action FROM audit_log WHERE target='conversation:${cid}' ORDER BY id`).map(r => r.action), ['delete', 'restore', 'delete', 'purge']);
  await a.ctx.close();
});

const VIEWPORTS = [
  ['phone-320', 320, 568, true], ['phone-375', 375, 667, true], ['phone-414', 414, 896, true],
  ['tablet-768', 768, 1024, true], ['laptop-1280', 1280, 800, false], ['desktop-1920', 1920, 1080, false],
];
test('responsive matrix: widget + dashboard fit every screen with no horizontal scroll', async () => {
  for (const [name, w, h, touch] of VIEWPORTS) {
    // Widget on the host site
    const v = await visitorPage({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch && w < 600 });
    await v.w('.gr').waitFor({ state: 'visible', timeout: 4000 });
    const fits = async (sel) => {
      const b = await v.w(sel).boundingBox();
      return b && b.x >= 0 && b.y >= 0 && b.x + b.width <= w + 0.5 && b.y + b.height <= h + 0.5;
    };
    assert.ok(await fits('.launcher'), `${name}: launcher inside viewport`);
    assert.ok(await fits('.gr'), `${name}: greeting inside viewport`);
    await v.page.screenshot({ path: join(ART, `widget-${name}-closed.png`) });
    await v.w('.launcher').click();
    await v.w('.panel.show').waitFor();
    await sleep(300);
    assert.ok(await fits('.panel'), `${name}: panel inside viewport`);
    if (w <= 480) {
      const b = await v.w('.panel').boundingBox();
      assert.ok(b.width >= w - 1 && b.height >= h - 1, `${name}: full-screen on phones`);
      assert.ok(await fits('.hd .x'), `${name}: close button reachable`);
    }
    const tb = await v.w('.send').boundingBox();
    if (touch) assert.ok(tb.width >= 44 && tb.height >= 44, `${name}: send button is a 44px touch target`);
    assert.ok(await v.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: host page not widened`);
    await v.page.screenshot({ path: join(ART, `widget-${name}-open.png`) });
    await v.ctx.close();

    // Dashboard inbox
    const a = await agentContext('admin@example.test', { viewport: { width: w, height: h }, hasTouch: touch });
    await a.page.goto(E.server.url + '/admin/inbox.php');
    await a.page.locator('.conv-item').first().waitFor();
    const noScroll = () => a.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    assert.ok(await noScroll(), `${name}: inbox list has no horizontal scroll`);
    await a.page.locator('.conv-item').first().click();
    await a.page.locator('.reply textarea, .reply-closed').first().waitFor(); // a colleague's chat shows the locked bar
    await sleep(300);
    assert.ok(await noScroll(), `${name}: conversation has no horizontal scroll`);
    const rb = await a.page.locator('.reply textarea, .reply-closed').first().boundingBox();
    assert.ok(rb.y + rb.height <= h + 0.5 && rb.width > 120, `${name}: reply box visible`);
    await a.page.screenshot({ path: join(ART, `dashboard-${name}.png`) });
    // Log out is reachable on every size
    if (w <= 860) {
      await a.page.locator('[data-toggle-sidebar]').click();
      await a.page.locator('.side-logout').waitFor({ state: 'visible' });
    } else {
      await a.page.locator('[data-user-toggle]').click();
      await a.page.locator('.user-pop button', { hasText: 'Log out' }).waitFor({ state: 'visible' });
    }
    // Every other admin page fits too
    for (const path of ['index.php', `project.php?id=${E.pj.Alpha}`, 'project.php', 'users.php', 'settings.php', 'account.php']) {
      await a.page.goto(E.server.url + '/admin/' + path);
      assert.ok(await noScroll(), `${name}: ${path} has no horizontal scroll`);
    }
    await a.ctx.close();
  }
});

test('project page live preview shows the greeting settings; no console errors anywhere', async () => {
  const a = await agentContext('admin@example.test');
  await a.page.goto(E.server.url + `/admin/project.php?id=${E.pj.Alpha}`);
  await a.page.locator('#f_greeting_text').waitFor();
  const frame = a.page.frameLocator('#previewFrame');
  await frame.locator('lc-chat-widget').locator('.panel.show').waitFor({ timeout: 8000 });
  await a.page.locator('#f_header_title').fill('Live preview works');
  await frame.locator('lc-chat-widget').locator('.tt', { hasText: 'Live preview works' }).waitFor();
  for (const p of ['index.php', 'users.php', 'settings.php', 'account.php']) {
    await a.page.goto(E.server.url + '/admin/' + p);
    await a.page.waitForLoadState('networkidle');
  }
  await a.ctx.close();
  // The offline test makes the browser log its own failed requests; those are expected.
  assert.deepEqual(consoleErrors.filter(e => !/ERR_INTERNET_DISCONNECTED/.test(e)), []);
  assert.deepEqual(E.server.errors, []);
});

test('visitor panel: pages read, time on site, source and device', async () => {
  const v = await visitorPage();
  await v.page.goto(SITE + 'pricing?utm_source=newsletter&utm_medium=email#plans', { referer: 'https://www.google.com/' });
  await v.page.waitForSelector('lc-chat-widget', { state: 'attached' });
  await v.page.mouse.move(100, 100);
  await sleep(5600); // one 5-second activity tick on the pricing page
  await v.page.goto(SITE + 'contact');
  await v.page.waitForSelector('lc-chat-widget', { state: 'attached' });
  await v.w('.launcher').click();
  await v.w('textarea').fill('Question about the pricing page');
  await v.w('textarea').press('Enter');
  // No agent is online, so the chat box asks for an email first.
  await v.w('form.form input[type=email]').waitFor({ state: 'visible', timeout: 8000 });
  await v.w('form.form input[type=email]').fill('reader@example.test');
  await v.w('form.form button[type=submit]').click();
  await v.w('.msg.v .tm', { hasText: SENT }).first().waitFor({ timeout: 8000 });
  const cid = convOf('Question about the pricing page');
  const info = JSON.parse(one(E.cfg, `SELECT visitor_info i FROM conversations WHERE id=${cid}`).i);
  // Arriving from Google with a campaign link starts a new visit; the home page is the earlier one.
  assert.deepEqual(info.session.pages.map(p => p.t), ['Pricing plans', 'Contact us']);
  assert.ok(info.session.pages[0].s >= 5, 'active seconds counted');
  assert.equal(info.session.ref, 'https://www.google.com/');
  assert.equal(info.session.pages[0].u, SITE + 'pricing?utm_source=newsletter&utm_medium=email');
  assert.equal(info.session.utm.source, 'newsletter');
  assert.ok(info.device.sw > 0 && info.device.tz);
  assert.equal(info.visits, 2);
  assert.equal(info.prev.length, 1);
  // leaving the page sends the final reading time
  await v.page.goto('about:blank');
  await sleep(500);

  const a = await agentContext('admin@example.test');
  await a.page.goto(E.server.url + '/admin/inbox.php?c=' + cid);
  const panel = a.page.locator('.visitor-panel');
  await panel.getByText('Pricing plans').first().waitFor({ timeout: 8000 });
  const text = await panel.innerText();
  assert.match(text, /How they found you/);
  assert.match(text, /newsletter \(email\)/);
  assert.match(text, /google\.com/);
  assert.match(text, /This visit/);
  assert.match(text, /2 pages/);
  assert.match(text, /Earlier visits/);
  assert.match(text, /Contact us/);
  assert.match(text, /Block IP address/);
  await a.page.screenshot({ path: join(ART, 'visitor-panel.png') });
  await a.ctx.close();
  await v.ctx.close();
});

test('handover: Sam hands the chat to Kim, Kim accepts from the pop-up, then only Kim can reply', async () => {
  const sam = await agentContext('sam@example.test');
  const kim = await agentContext('kim@example.test');
  await sleep(4000); // heartbeats: both online
  const v = await visitorPage();
  await v.w('.launcher').click();
  await v.w('textarea').fill('I need help with a refund');
  await v.w('textarea').press('Enter');
  await v.w('.msg.v .tm', { hasText: SENT }).first().waitFor({ timeout: 8000 });
  const cid = convOf('I need help with a refund');

  // Sam opens it first, so it becomes Sam's at once; Sam answers and hands it to Kim.
  await sam.page.goto(E.server.url + '/admin/inbox.php?c=' + cid);
  await sam.page.locator('.owner-chip.me', { hasText: 'Assigned to you' }).waitFor({ timeout: 8000 });
  await sam.page.locator('.reply textarea').fill('Hi, Sam here');
  await sam.page.locator('.reply textarea').press('Enter');
  await sam.page.locator('.tm.agent', { hasText: 'Hi, Sam here' }).waitFor();
  await sam.page.locator('.cv-actions').getByRole('button', { name: 'Hand this chat to a colleague' }).click();
  await sam.page.locator('.choice', { hasText: 'Kim Agent' }).click();
  await sleep(300);
  await sam.page.screenshot({ path: join(ART, 'handover-dialog.png') });
  await sam.page.locator('[data-modal-ok]').click();
  await sam.page.locator('.banner', { hasText: 'Waiting for Kim Agent to accept' }).waitFor({ timeout: 8000 });
  await sam.page.locator('.reply textarea').waitFor(); // Sam keeps the chat until Kim accepts

  // Kim, on another page, gets the pop-up with Accept / Decline.
  await kim.page.goto(E.server.url + '/admin/index.php');
  const card = kim.page.locator('.toast.tcard', { hasText: 'Chat assigned to you' });
  await card.waitFor({ timeout: 12000 });
  assert.match(await card.innerText(), /Sam Agent wants to hand you the chat/);
  await sleep(600); // let the pop-up finish sliding in
  await kim.page.screenshot({ path: join(ART, 'handover-offer.png') });
  await card.getByRole('button', { name: 'Accept' }).click();
  await kim.page.waitForURL(/inbox\.php/);
  await kim.page.locator('.reply textarea').waitFor({ timeout: 8000 });

  // Sam is told, and is now locked out of replying.
  await sam.page.locator('.toast', { hasText: 'Kim Agent accepted the chat' }).waitFor({ timeout: 12000 });
  await sam.page.locator('.reply-closed.locked', { hasText: 'Kim Agent is handling this chat' }).waitFor({ timeout: 8000 });
  assert.equal(await sam.page.locator('.reply textarea').count(), 0);
  await sam.page.screenshot({ path: join(ART, 'handover-locked.png') });

  // Sam asks for it back; Kim declines from the banner.
  await sam.page.locator('.reply-closed.locked').getByRole('button', { name: 'Request this chat' }).click();
  await kim.page.locator('.banner', { hasText: 'Sam Agent asks for this chat' }).waitFor({ timeout: 12000 });
  await kim.page.locator('.banner').getByRole('button', { name: 'Decline' }).click();
  await sam.page.locator('.toast', { hasText: 'declined your request' }).waitFor({ timeout: 12000 });
  assert.equal(+one(E.cfg, `SELECT assigned_user_id a FROM conversations WHERE id=${cid}`).a, +one(E.cfg, "SELECT id FROM users WHERE name='Kim Agent'").id);
  for (const x of [sam, kim]) await x.ctx.close();
  await v.ctx.close();
});
