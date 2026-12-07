/* Live Chat dashboard service worker.
   Only shows push notifications and opens the right chat when one is tapped.
   It caches nothing: the app always loads the live dashboard, so every change
   on the server shows up at once. */
'use strict';

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

function setBadge(n) {
  var nav = self.navigator;
  if (typeof n !== 'number' || !nav || !nav.setAppBadge) return Promise.resolve();
  return (n > 0 ? nav.setAppBadge(n) : nav.clearAppBadge()).catch(function () {});
}

self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data ? e.data.text() : '' }; }
  // iPhone requires a visible notification for every push, so always show one.
  var shown = self.registration.showNotification(d.title || 'New message', {
    body: d.body || '',
    icon: 'assets/icons/icon-192.png',
    badge: 'assets/icons/badge-96.png',
    data: { url: d.url || 'index.php', conversation_id: d.conversation_id || 0 },
    requireInteraction: true, // computers: stays on screen until clicked or closed, not just a few seconds
    silent: false,
    vibrate: [200, 100, 200, 100, 200],
    timestamp: Date.now()
  });
  e.waitUntil(Promise.all([shown, setBadge(d.badge)]));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var data = e.notification.data || {};
  var url = new URL(data.url || 'index.php', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c.url.indexOf(self.registration.scope) === 0 && 'focus' in c) {
        // An open dashboard: switch it to the chat (the page does it without reloading).
        c.postMessage({ type: 'lc-open', conversation_id: data.conversation_id || 0, url: url });
        return c.focus();
      }
    }
    return self.clients.openWindow(url);
  }));
});

// If the browser ever replaces this device's subscription, the dashboard
// registers the new one the next time it is opened (Push.sync in admin.js).
