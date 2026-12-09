# Live Chat — self-hosted chat widget + dashboard

One line of code adds a chat box to any website. One dashboard manages every
project (website), its inbox and its look. Plain PHP 8.1+ and MySQL, built for
Hostinger shared hosting: no Node, Redis, Docker or monthly fees.

Built to the *Custom Live Chat System — Build Specification v1.0*, with
everything about each project's widget customisable from the dashboard.

## What you get

| Area | Features |
|---|---|
| Widget (`widget.js`) | Vanilla JS in a Shadow DOM (theme/Elementor CSS can't leak in or out), ~33 KB minified (~12 KB gzip), no dependencies. Floating launcher with an entrance animation, **welcome bubble** ("Hi there! 👋 …", delay, once per session/day/week, closable, optional on phones), online/away states, pre-chat form (off / optional / required), **Sent / Seen** status, agent "typing…", **load earlier messages**, offline strip and **automatic retry without duplicates** (each message has a client id), full-screen on phones, 44 px touch targets, reduced-motion support. History comes from the server, so it survives reloads and devices. |
| Dashboard (`/admin`) | **Installable phone app** (Add to Home Screen) with **lock-screen push notifications** and an unread badge on the icon. Projects home; inbox with Open / Mine / Unassigned / Closed / All / **Trash** (admins), search, keyed live list (no refresh). Conversation view with **activity timeline** (opened, left, replied, assigned, closed, deleted… with names and times, never shown to visitors), **"X is viewing / typing"**, assignment with conflict protection ("Kim replied while you were typing", "Sam is handling this"), drafts, lazy history, connection indicator. **Notifications:** one alert per agent across all tabs, in-app toast, synthesised sound (3 tones, volume, test, "enable sound" bar when the browser blocks autoplay), desktop notifications, vibration on phones only; preferences saved per user on the server. **Safe delete:** confirmation dialog → Trash with **Undo**, restore, admin-only permanent delete that needs "DELETE" typed, retention (7/30/90/365 days or forever), audit log in Settings. Team, my account, branding. Responsive from 320 px to 1920 px. |
| Per-project customisation | **Texts:** header title and subtitle, online/away labels, welcome, away, notice bar, input placeholder, form title, launcher label. **Colours:** brand, optional gradient, chat button background and icon (closed and open, each optional), text on brand, panel background/text, agent bubble background/text, online/away dots, badge, plus 6 one-click presets (incl. dark). **Layout:** left/right, offsets, panel size, corner radius, launcher size, launcher icon (4 built-in or your own uploaded picture), online dot on the chat button (always / only while online / hidden), z-index. **Branding:** avatar picture (upload it on the project page) or avatar letters with their own background and letter colour, font (system, inherit the site's font, or any font name), agent name shown to visitors (own name / one shared name / none). **Behaviour:** visitor details, reply sound. **Advanced:** custom CSS scoped to the widget. |
| New projects | *Copy design from another project* fills every option in one click. A live preview updates as you type (online and away states). |
| Chat ownership | **Only the assigned agent can reply.** Handing a chat to a colleague sends them a notification (phone, desktop and an in-app pop-up with **Accept / Decline**); the current agent keeps the chat until it is accepted. Anyone else on the team can **Request this chat**; the owner (or an admin) approves or declines, and the asker is told the outcome. Admins can **take over** at once. An assigned chat rings only its owner. Every step is in the activity log. |
| Real person or bot? | Every new chat needs a **signed pass** from a chat box that was really loaded (at least 3 s earlier), and a **hidden trap field** that only robots fill in. Optional **Cloudflare Turnstile** (invisible, free) in Settings. Each chat's **visitor panel** shows a verdict with reasons, and: on the website now / last seen, the page being read, **location** with flag, local time and map, **internet provider, VPN / proxy / Tor / data-centre** (exact with a free ipapi.is key, otherwise guessed), timezone mismatch, **how they found you** (Google, social, ads, UTM campaign, landing page), **every page read with time spent**, time on site this visit and in total, earlier visits, browser, system, screen, language, and **throwaway-email detection**. **Block** an IP or email in one click (unblock in Settings). |
| Security | PDO prepared statements, `textContent` rendering, CSRF on every form and POST, server-side role/project checks, `password_hash`, session hardening (HttpOnly/Secure/SameSite=Lax, 8 h idle; "Keep me signed in" keeps a device logged in for 400 days from its last visit, stored as a SHA-256 hash, ended by logout or any password change), login lockout (5 fails per account / 15 min, 20 per IP), clickjacking headers, POST-only logout, allowed-domain check, rate limits (20 msgs/min per chat, 5 new chats/hour per IP per project). |

## Install on Hostinger

1. **Subdomain:** hPanel → Domains → Subdomains → `chat.yourdomain.com`.
2. **SSL:** hPanel → Security → SSL → install the free certificate on it.
3. **Database:** hPanel → Databases → MySQL → new database + user. Note name, user, password.
4. **PHP:** hPanel → Advanced → PHP Configuration → PHP 8.1+ with `pdo_mysql`.
5. **Upload** every file in this folder to `domains/chat.yourdomain.com/public_html` (File Manager or Git deployment).
6. **Install:** open `https://chat.yourdomain.com/install.php`. Enter the database details from step 3 and choose your admin email and password. The installer tests the connection and writes `config.php` for you (or shows its contents to paste if the host won't allow it). Then **delete `install.php`**.
7. **Log in** at `https://chat.yourdomain.com/admin` with that email and password.
8. **Add projects:** log in at `/admin`, click *Add project*, customise it, copy the embed code.
9. **Embed:** paste the snippet before `</body>` on each site (Elementor Pro → Custom Code → *body end*, or WPCode → Footer).
10. **Cloudflare (if used):** bypass cache for `/api/*` and `/admin/*` on the chat subdomain; `widget.min.js` can be cached. Set `client_ip_header` to `HTTP_CF_CONNECTING_IP` in `config.php`.

The embed code looks like:

```html
<script src="https://chat.yourdomain.com/widget.min.js?v=2.2.1"
        data-key="pk_3f9a1c7e5b2d8a6f4c0e9b1d"
        async></script>
```

## iPhone app and lock-screen notifications

The dashboard works as a phone app. It always loads the live site, so every change you upload shows up straight away (no App Store, no app updates).

1. On the iPhone, open `https://chat.yourdomain.com/admin` in **Safari** and log in.
2. Tap **Share** → **Add to Home Screen** → **Add**. (Needs iOS 16.4 or newer.)
3. Open the app **from the Home Screen icon** and tap **Turn on notifications** → **Allow**.
4. Bell menu → **Send test**, then lock the phone: the notification arrives in a few seconds.

Every new visitor message then rings the phone and shows on the lock screen like a text message, with a red unread count on the icon. Tapping it opens that chat. It works the same on Android and in desktop Chrome, Edge, Firefox and Safari. The notification sound is the phone's standard one, and Silent mode or Focus mutes it like any other app.

**On a computer**, turn notifications on too (bell menu → **Turn on**). Browsers mute a web page's own sounds after every page load until you click it, and no website can change that. System notifications are not affected: Windows/macOS shows the pop-up and plays the sound on any page, with the tab in the background, or with the tab closed while the browser is running. The pop-up stays on screen until you click or close it. In the open dashboard, **Keep ringing until read** (bell menu, on by default) repeats the alert every 30 s until you open the chat, for up to 10 minutes.

Each team member turns it on on each of their own devices. Nobody is notified for a chat they have open on screen, and **Only my chats** (bell menu) limits alerts to chats assigned to you or unassigned. Logging out on a device stops its notifications. The server needs PHP's `openssl` and `curl` extensions (on by default at Hostinger). Its push keys are created automatically on first use.

## Visitor security (real person or bot?)

Works out of the box. Two optional, free extras in **Settings → Visitor security**:

- **Cloudflare Turnstile**: in the Cloudflare dashboard open *Turnstile → Add widget*, add your websites' domains, choose *Invisible* (or *Managed*), and paste the site key and secret key. Robots then can't start a chat; real people normally see nothing.
- **ipapi.is key**: sign up free at ipapi.is (1,000 look-ups a day) and paste the key to get exact VPN, proxy, Tor and data-centre flags. Without it you still get location and provider, and VPNs are guessed from the provider's name and a timezone check.

Privacy: chatting visitors' IP addresses are sent to ipapi.is (turn it off in Settings if you prefer), and the pages a visitor read are stored only once they start a chat. Add both to your privacy policy.

## Security and server load

- Content-Security-Policy on every dashboard page (scripts only from the site itself), visitor links accepted as http(s) only, CSRF on every change, password changes sign out the user's other devices, login lockout per address and per account, IPv6 visitors limited per /64 network, at most 300 new chats per website per hour (`new_chats_per_hour` in config.php), the installer only accepts a database on the same server.
- Behind Cloudflare, the visitor IP header is trusted only on requests that really come from Cloudflare.
- Light on shared hosting: the dashboard polls every 3.5 s (8 s in a background tab; phones get push), the chat box every 3 s when open, 12 s when closed and 30 s in a background tab; heartbeats skip unchanged writes, clean-ups run on one request in ten, a visitor typing several lines rings once per 10 s, responses are compressed and the dashboard's script and styles are cached by browsers.

## Online / away (Availability)

Each project has an **Availability** section on its settings page. It alone decides what visitors see; nobody needs to have the dashboard open:

- **Always online (24/7)** (default)
- **Online during working hours, away outside them**: tick the days, set the times and the time zone. An end time earlier than the start runs past midnight (e.g. 22:00 – 06:00).
- **Always away**

Messages and phone notifications work the same in every mode. The Online/Away button at the top of the dashboard is only your status for your team (shown in the Hand over list).

## Chat ownership, selecting chats, export

- **The first person to open a new chat owns it.** Opening an unassigned open chat in the dashboard makes it yours at once (two people opening it at the same moment: exactly one wins). Only the owner replies; the owner (or an admin) uses **Hand over** to pass it to a colleague, who must accept; until then the owner keeps it. Others can **Request this chat**; admins can **Take over**.
- **Select** (above the list): tick chats, or **Select all** shown, shift-click for a range. Then **Export**, **Move to Trash** (admins), or in the Trash **Restore** / **Delete forever**. **Empty Trash** (admins) erases every chat in the Trash after you type DELETE. Moving to Trash can be undone from the toast.
- **Export**: from a chat's header or a selection, as a text file (easy to read) or a spreadsheet (.csv for Excel / Google Sheets), with times in your time zone. Exports are recorded in the audit log.

## Form before the chat
Project → **Form before the chat**: visitors give name and email; **phone** and **practice name** (a box the visitor types into, no drop-down) can each be required, optional or hidden, and you can rename the practice name field. Sending the form starts the chat in your inbox at once and shows the visitor a "we're bringing someone in" message you can reword (`{name}` = their first name). Without the form no chat can start, which keeps most spam out.

## Where the visitor is (green / yellow / red)
In the inbox list, the chat header and the visitor panel: **green** = their chat box is open, **yellow** = still on your website with the chat closed or the tab in the background, **red** = left the website.

## Live visitors
**Live visitors** in the menu shows everyone on the chosen project's website now (one project at a time), even people who never start a chat: a radar (rings = time on the site: new arrivals appear on the outer ring and move towards the centre the longer they stay; flags = country) or a list, with the page they're reading, where they came from, device, new or returning. **Invite to chat** pops your message up in their chat box with your name; if they answer, the chat starts with your invite and is yours. Only people on the website right now are shown. Time on site starts at zero when someone arrives, keeps running while they move between pages, and starts again at zero if they leave and come back. Each chat box checks in about every 25 s (60 s in a background tab): one small database row per visitor, **deleted as soon as they leave** (a minute after their last page closes, or 2½ minutes without a check-in), so nothing piles up in the database.

## Leads
**Leads** in the menu: one project at a time, everyone who left their details in its chat box (the form, or an email given later), newest first, with phone, practice name, where they came from, the page and their location. Search, pick dates, and **Download sheet (CSV)** for Excel / Google Sheets. **Leads are saved separately from chats:** moving a chat to the Trash, deleting it forever, Empty Trash or the Trash retention never removes its lead (the Chat column then says *In Trash* or *Chat deleted*). Only deleting the whole project removes its leads.

## Chat box pictures

On each project page, **Avatar / logo picture** and **Launcher image** have an *Upload picture* button (PNG, JPG, WebP or GIF, up to 5 MB). The picture is checked, shrunk to 256 px and kept in the database (table `images`, served by `api/image.php`), so redeploying never loses it and nothing uploaded can run as code. Browsers keep each picture for a year; a new upload gets a new address. Pictures no project uses are removed a day later. Without a picture the avatar shows letters (*Avatar letters*, e.g. TD) on *Avatar background*.

## Upgrading an existing install

Upload the new files (keep your `config.php`). The database upgrades itself on the first request: new columns, tables and indexes are added, existing data is kept, and running it twice is harmless. See `docs/AUDIT_REPORT.md` for what changed in v2.

## Tests

Automated API and browser tests live in `tests/` (see `tests/README.md`):

```bash
node --test --test-concurrency=1 tests/api.test.mjs tests/e2e.test.mjs
```

You don't need to upload `tests/` or `docs/` to the server.

## Adding a new customisation option later

Every widget option is declared once in `widget_fields()` in
`includes/helpers.php` (label, type, default, group, limits). From that one
list the dashboard builds the form field, validates and saves it (into
`projects.theme_json`, so **no database migration is needed**), sends it to the
widget and feeds the live preview. Steps:

1. Add a line to `widget_fields()`, e.g.
   `'header_font_size' => ['group' => 'Layout', 'label' => 'Header font size', 'type' => 'int', 'min' => 12, 'max' => 24, 'default' => 16],`
2. Use `C.header_font_size` in `applyConfig()` in `widget.js`.
3. Rebuild the minified file (below).

Field types: `text`, `textarea`, `color` (add `'optional' => true` to allow empty), `int`, `select`, `url`, `font`, `css`.

Dashboard colours, name and logo are under **Settings** (admins).

## Rebuilding `widget.min.js`

`widget.js` is the readable source (used by the dashboard preview);
`widget.min.js` is what websites load. After editing `widget.js`:

```bash
npx terser widget.js -c -m --comments '/^!/' --format ascii_only=true -o widget.min.js
```

`ascii_only` matters: without it, symbols like · and … show up garbled on websites that don't serve the script as UTF-8. Then bump `APP_VERSION` in `includes/bootstrap.php` so browsers fetch the new file.

## Folder layout

```
widget.js / widget.min.js   the embeddable chat box (source / minified)
api/widget.php              public Widget API: config, send, poll, history, identify, track
admin/                      dashboard pages + api.php (AJAX) + assets/, manifest.php + sw.js (phone app, notifications)
includes/                   bootstrap, db, auth, helpers, chat (presence/events/audit), push (Web Push), visitor (bot checks, IP look-up, journey, trust; disposable-domains.txt), migrate, layout, icons, schema (blocked from the web)
docs/                       API reference (API.md), audit rounds and final report
tests/                      automated tests (blocked from the web; not needed on the server)
logs/                       PHP error log (blocked from the web)
config.php                  your settings (blocked from the web, not in git)
install.php                 one-time installer: delete after use
.htaccess                   HTTPS redirect, blocks private files
```

## Notes and deviations from the spec

- `projects.public_key` is `CHAR(27)`: `pk_` + 24 hex characters is 27, not 26 as written in the spec.
- Extra columns/tables: `projects.theme_json` (all extra customisation), `projects.updated_at`, and a `settings` table (dashboard branding).
- Notification sounds are synthesised in the browser (no audio file to download or 404).
- Real-time updates in the open dashboard use short polling (3–5 s), which is what shared hosting supports. Phones and closed browsers are woken by Web Push (see *iPhone app and lock-screen notifications* and `docs/API.md`).
- Privacy: visitors may type patient details. The default welcome text asks them not to; confirm Hostinger's HIPAA/BAA position before using this for patient conversations.
- Open questions from the spec are settings rather than code: the chat subdomain is `base_url`, and "own name vs one brand name" is the per-project *Agent name shown to visitors* option.
