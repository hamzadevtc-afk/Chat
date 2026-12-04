# Live Chat — self-hosted chat widget + dashboard

One line of code adds a chat box to any website. One dashboard manages every
project (website), its inbox and its look. Plain PHP 8.1+ and MySQL, built for
Hostinger shared hosting: no Node, Redis, Docker or monthly fees.

Built to the *Custom Live Chat System — Build Specification v1.0*, with
everything about each project's widget customisable from the dashboard.

## What you get

| Area | Features |
|---|---|
| Widget (`widget.js`) | Vanilla JS in a Shadow DOM (theme/Elementor CSS can't leak in or out), ~16 KB minified, no dependencies. Online/away states, welcome and away messages, pre-chat form (off / optional / required), optimistic sending with "tap to retry", unread badge, full-screen on phones, 16 px input (no iOS zoom), Esc to close, Enter to send. Conversation and history survive reloads. |
| Dashboard (`/admin`) | Projects home, inbox (filter by project, open/closed/all, search), visitor panel, reply / close / reopen / copy email / delete, team (admin/agent roles + per-project access), my account, dashboard branding settings. Unread badges, tab-title count, sound and browser notifications. Online/away switch. |
| Per-project customisation | **Texts:** header title and subtitle, online/away labels, welcome, away, notice bar, input placeholder, form title, launcher label. **Colours:** brand, optional gradient, text on brand, panel background/text, agent bubble background/text, online/away dots, badge, plus 6 one-click presets (incl. dark). **Layout:** left/right, offsets, panel size, corner radius, launcher size, launcher icon (4 built-in or your own image), z-index. **Branding:** header logo/avatar, font (system, inherit the site's font, or any font name), agent name shown to visitors (own name / one shared name / none). **Behaviour:** visitor details, reply sound. **Advanced:** custom CSS scoped to the widget. |
| New projects | *Copy design from another project* fills every option in one click. A live preview updates as you type (online and away states). |
| Security | PDO prepared statements, `textContent` rendering, CSRF on every form and POST, server-side role/project checks, `password_hash`, session hardening (HttpOnly/Secure/SameSite=Lax, 8 h idle), login lockout (5 fails / 15 min), allowed-domain check, rate limits (20 msgs/min per chat, 5 new chats/hour per IP per project). |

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
<script src="https://chat.yourdomain.com/widget.min.js?v=1.0.0"
        data-key="pk_3f9a1c7e5b2d8a6f4c0e9b1d"
        async></script>
```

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
npx terser widget.js -c -m --comments '/^!/' -o widget.min.js
```

Then bump `APP_VERSION` in `includes/bootstrap.php` so browsers fetch the new file.

## Folder layout

```
widget.js / widget.min.js   the embeddable chat box (source / minified)
api/widget.php              public Widget API: config, send, poll, identify
admin/                      dashboard pages + api.php (AJAX) + assets/
includes/                   bootstrap, db, auth, helpers, layout, schema (blocked from the web)
logs/                       PHP error log (blocked from the web)
config.php                  your settings (blocked from the web, not in git)
install.php                 one-time installer: delete after use
.htaccess                   HTTPS redirect, blocks private files
```

## Notes and deviations from the spec

- `projects.public_key` is `CHAR(27)`: `pk_` + 24 hex characters is 27, not 26 as written in the spec.
- Extra columns/tables: `projects.theme_json` (all extra customisation), `projects.updated_at`, and a `settings` table (dashboard branding).
- The notification sound is generated in the browser; drop an `admin/assets/notify.mp3` in to use your own.
- Privacy: visitors may type patient details. The default welcome text asks them not to; confirm Hostinger's HIPAA/BAA position before using this for patient conversations.
- Open questions from the spec are settings rather than code: the chat subdomain is `base_url`, and "own name vs one brand name" is the per-project *Agent name shown to visitors* option.
