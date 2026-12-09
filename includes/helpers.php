<?php
declare(strict_types=1);

/* ------------------------------------------------------------------ */
/*  Output                                                             */
/* ------------------------------------------------------------------ */

function e($s): string
{
    return htmlspecialchars((string)$s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

function json_out(array $data, int $code = 200): never
{
    if (!headers_sent()) {
        http_response_code($code);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
    }
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function json_ok(array $data = []): never
{
    json_out(['ok' => true] + $data);
}

function json_err(string $code, int $http = 400): never
{
    json_out(['ok' => false, 'error' => $code], $http);
}

function redirect(string $url): never
{
    header('Location: ' . $url, true, 303);
    exit;
}

function flash(?string $msg = null, string $type = 'success'): ?array
{
    if ($msg !== null) {
        $_SESSION['flash'] = ['msg' => $msg, 'type' => $type];
        return null;
    }
    $f = $_SESSION['flash'] ?? null;
    unset($_SESSION['flash']);
    return $f;
}

/* ------------------------------------------------------------------ */
/*  Misc                                                               */
/* ------------------------------------------------------------------ */

function cfg(string $key, $default = null)
{
    return $GLOBALS['CONFIG'][$key] ?? $default;
}

function base_url(string $path = ''): string
{
    return rtrim((string)cfg('base_url', ''), '/') . '/' . ltrim($path, '/');
}

function now_utc(): string
{
    return gmdate('Y-m-d H:i:s');
}

/** MySQL DATETIME (UTC) -> ISO-8601 "Z" string for JavaScript. */
function iso(?string $dt): ?string
{
    return $dt ? str_replace(' ', 'T', $dt) . 'Z' : null;
}

function random_hex(int $bytes): string
{
    return bin2hex(random_bytes($bytes));
}

function new_project_key(): string
{
    return 'pk_' . random_hex(12); // 27 chars
}

/** Cloudflare's published edge ranges (https://www.cloudflare.com/ips/). */
const CLOUDFLARE_RANGES = [
    '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
    '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
    '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
    '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
];

function ip_in_cidr(string $ip, string $cidr): bool
{
    [$net, $bits] = explode('/', $cidr) + [1 => ''];
    $a = @inet_pton($ip);
    $b = @inet_pton($net);
    if ($a === false || $b === false || strlen($a) !== strlen($b)) {
        return false;
    }
    $bits = $bits === '' ? strlen($a) * 8 : (int)$bits;
    $bytes = intdiv($bits, 8);
    if (substr($a, 0, $bytes) !== substr($b, 0, $bytes)) {
        return false;
    }
    $rem = $bits % 8;
    if ($rem === 0) {
        return true;
    }
    $mask = 0xFF << (8 - $rem) & 0xFF;
    return (ord($a[$bytes]) & $mask) === (ord($b[$bytes]) & $mask);
}

/**
 * The visitor's address used for limits and blocks: an IPv6 address counts per /64 network
 * (one home or phone gets a whole /64, so single addresses are free to rotate).
 */
function ip_bucket(string $ip): string
{
    if (str_contains($ip, ':') && ($bin = @inet_pton($ip)) !== false && strlen($bin) === 16) {
        return (string)inet_ntop(substr($bin, 0, 8) . str_repeat("\0", 8)) . '/64';
    }
    return $ip;
}

function client_ip(): string
{
    $hdr = (string)cfg('client_ip_header', '');
    $remote = (string)($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0');
    // A forwarded-for header is only believed from the proxy that sets it: with Cloudflare, only when the
    // request really comes from Cloudflare. Otherwise anyone reaching the server directly could pick any IP
    // and step around login lockouts, rate limits and blocks.
    if ($hdr === 'HTTP_CF_CONNECTING_IP') {
        $fromCf = false;
        foreach (CLOUDFLARE_RANGES as $r) {
            if (ip_in_cidr($remote, $r)) {
                $fromCf = true;
                break;
            }
        }
        if (!$fromCf) {
            return $remote;
        }
    }
    if ($hdr !== '' && !empty($_SERVER[$hdr])) {
        $ip = trim(explode(',', (string)$_SERVER[$hdr])[0]);
        if (filter_var($ip, FILTER_VALIDATE_IP)) {
            return $ip;
        }
    }
    return (string)($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0');
}

function is_https(): bool
{
    return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https')
        || ((int)($_SERVER['SERVER_PORT'] ?? 0) === 443);
}

/** Trim, strip control characters (keeps \n and \t), normalise line endings. */
function clean_text($s): string
{
    $s = str_replace(["\r\n", "\r"], "\n", (string)$s);
    $s = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $s) ?? '';
    return trim($s);
}

function clean_line($s, int $max): string
{
    $s = preg_replace('/\s+/u', ' ', clean_text($s)) ?? '';
    return mb_substr($s, 0, $max);
}

function valid_email(string $email): bool
{
    return $email !== '' && strlen($email) <= 190 && filter_var($email, FILTER_VALIDATE_EMAIL) !== false;
}

function valid_color($c): bool
{
    return is_string($c) && preg_match('/^#[0-9a-fA-F]{6}$/', $c) === 1;
}

/** Normalise the comma-separated allowed-domains list. */
function normalise_domains(string $csv): string
{
    $out = [];
    foreach (preg_split('/[\s,]+/', strtolower($csv)) as $d) {
        $d = trim($d);
        if ($d === '') {
            continue;
        }
        if (str_contains($d, '://')) {
            $d = (string)parse_url($d, PHP_URL_HOST);
        }
        $d = preg_replace('/^www\./', '', trim($d, "./ "));
        if ($d !== '' && preg_match('/^[a-z0-9.-]+$/', $d)) {
            $out[$d] = true;
        }
    }
    return implode(',', array_keys($out));
}

/** True when $host equals an allowed domain or is a subdomain of one. */
function domain_allowed(string $allowedCsv, string $host): bool
{
    $host = strtolower(trim($host, '.'));
    if ($host === '') {
        return false;
    }
    foreach (explode(',', $allowedCsv) as $d) {
        $d = trim($d);
        if ($d !== '' && ($host === $d || str_ends_with($host, '.' . $d))) {
            return true;
        }
    }
    return false;
}

/* ------------------------------------------------------------------ */
/*  App settings (dashboard branding) – key/value table               */
/* ------------------------------------------------------------------ */

function app_setting_defaults(): array
{
    return [
        'app_name'      => 'Live Chat',
        'logo_url'      => '',
        'primary_color' => '#6A36AE',
        'accent_color'  => '#B44FD1',
        'success_color' => '#7CB342',
        'danger_color'  => '#D93F4C',
        'sidebar_bg'    => '#1E1530',
    ];
}

function app_settings(): array
{
    static $cache = null;
    if ($cache !== null) {
        return $cache;
    }
    $cache = app_setting_defaults();
    try {
        foreach (q('SELECT name, value FROM settings')->fetchAll() as $r) {
            if (array_key_exists($r['name'], $cache)) {
                $cache[$r['name']] = $r['value'];
            }
        }
    } catch (Throwable $e) {
        // table missing before install – keep defaults
    }
    return $cache;
}

function app_setting(string $key): string
{
    return (string)(app_settings()[$key] ?? '');
}

/* ------------------------------------------------------------------ */
/*  Widget customisation registry                                     */
/*                                                                    */
/*  Every option a project can customise is declared ONCE here.        */
/*  The project form, server-side validation, the widget config API    */
/*  and the live preview are all generated from this list — to add a   */
/*  new option, add one line here and read it in widget.js.            */
/*                                                                    */
/*  'col' => true means it lives in its own projects column (from the  */
/*  spec); everything else is stored in projects.theme_json.           */
/* ------------------------------------------------------------------ */

function widget_fields(): array
{
    $sel = fn(array $o) => ['type' => 'select', 'options' => $o];
    return [
        // ---- Texts
        'header_title'     => ['group' => 'Texts', 'label' => 'Header title', 'type' => 'text', 'max' => 100, 'default' => 'Chat with us', 'col' => true],
        'subtitle'         => ['group' => 'Texts', 'label' => 'Header subtitle', 'type' => 'text', 'max' => 120, 'default' => 'We typically reply in a few minutes'],
        'online_title'     => ['group' => 'Texts', 'label' => 'Online status text', 'type' => 'text', 'max' => 60, 'default' => "We're online"],
        'away_title'       => ['group' => 'Texts', 'label' => 'Away status text', 'type' => 'text', 'max' => 60, 'default' => "We're away"],
        'welcome_message'  => ['group' => 'Texts', 'label' => 'Welcome message', 'type' => 'textarea', 'max' => 500, 'default' => 'Hi! How can we help you today? Please don\'t share patient information in this chat.', 'col' => true],
        'away_message'     => ['group' => 'Texts', 'label' => 'Away message', 'type' => 'textarea', 'max' => 500, 'default' => "We're away right now. Leave your email and we'll reply soon.", 'col' => true],
        'notice_text'      => ['group' => 'Texts', 'label' => 'Notice bar (optional)', 'type' => 'text', 'max' => 200, 'default' => '', 'help' => 'Small strip under the header, e.g. a privacy note.'],
        'placeholder'      => ['group' => 'Texts', 'label' => 'Input placeholder', 'type' => 'text', 'max' => 80, 'default' => 'Type your message…'],
        'form_title'       => ['group' => 'Texts', 'label' => 'Details form title', 'type' => 'text', 'max' => 100, 'default' => 'Let us know how to reach you'],
        'launcher_label'   => ['group' => 'Texts', 'label' => 'Launcher label (optional)', 'type' => 'text', 'max' => 40, 'default' => '', 'help' => 'Shows a pill next to the round button, e.g. "Chat with us".'],

        // ---- Colours
        'brand_color'      => ['group' => 'Colours', 'label' => 'Brand colour', 'type' => 'color', 'default' => '#6A36AE', 'col' => true, 'help' => 'Launcher, header and visitor bubbles.'],
        'accent_color'     => ['group' => 'Colours', 'label' => 'Gradient colour (optional)', 'type' => 'color', 'optional' => true, 'default' => '', 'help' => 'Leave empty for a solid brand colour.'],
        'text_on_brand'    => ['group' => 'Colours', 'label' => 'Text on brand colour', 'type' => 'color', 'default' => '#FFFFFF'],
        'panel_bg'         => ['group' => 'Colours', 'label' => 'Panel background', 'type' => 'color', 'default' => '#FFFFFF'],
        'panel_text'       => ['group' => 'Colours', 'label' => 'Panel text', 'type' => 'color', 'default' => '#1F1B2D'],
        'agent_bubble_bg'  => ['group' => 'Colours', 'label' => 'Agent bubble background', 'type' => 'color', 'default' => '#F1EEF7'],
        'agent_bubble_text'=> ['group' => 'Colours', 'label' => 'Agent bubble text', 'type' => 'color', 'default' => '#1F1B2D'],
        'online_color'     => ['group' => 'Colours', 'label' => 'Online dot', 'type' => 'color', 'default' => '#7CB342'],
        'away_color'       => ['group' => 'Colours', 'label' => 'Away dot', 'type' => 'color', 'default' => '#F5A524'],
        'badge_color'      => ['group' => 'Colours', 'label' => 'Unread badge', 'type' => 'color', 'default' => '#E5484D'],
        'launcher_bg'         => ['group' => 'Colours', 'label' => 'Chat button background (closed)', 'type' => 'color', 'optional' => true, 'default' => '', 'help' => 'The round chat button. Empty = brand colour.'],
        'launcher_icon_color' => ['group' => 'Colours', 'label' => 'Chat button icon (closed)', 'type' => 'color', 'optional' => true, 'default' => '', 'help' => 'Empty = text on brand colour.'],
        'launcher_open_bg'    => ['group' => 'Colours', 'label' => 'Chat button background (open)', 'type' => 'color', 'optional' => true, 'default' => '', 'help' => 'The button while the chat is open. Empty = same as closed.'],
        'launcher_open_icon'  => ['group' => 'Colours', 'label' => 'Close (✕) colour (open)', 'type' => 'color', 'optional' => true, 'default' => '', 'help' => 'Empty = same as the closed icon.'],

        // ---- Layout & launcher
        'position'         => ['group' => 'Layout', 'label' => 'Position', 'default' => 'right', 'col' => true] + $sel(['right' => 'Bottom right', 'left' => 'Bottom left']),
        'offset_x'         => ['group' => 'Layout', 'label' => 'Side offset (px)', 'type' => 'int', 'min' => 0, 'max' => 200, 'default' => 20],
        'offset_y'         => ['group' => 'Layout', 'label' => 'Bottom offset (px)', 'type' => 'int', 'min' => 0, 'max' => 300, 'default' => 20],
        'panel_width'      => ['group' => 'Layout', 'label' => 'Panel width (px)', 'type' => 'int', 'min' => 300, 'max' => 480, 'default' => 370],
        'panel_height'     => ['group' => 'Layout', 'label' => 'Panel height (px)', 'type' => 'int', 'min' => 400, 'max' => 760, 'default' => 580],
        'radius'           => ['group' => 'Layout', 'label' => 'Corner radius (px)', 'type' => 'int', 'min' => 0, 'max' => 28, 'default' => 16],
        'launcher_size'    => ['group' => 'Layout', 'label' => 'Launcher size (px)', 'type' => 'int', 'min' => 44, 'max' => 80, 'default' => 60],
        'launcher_icon'    => ['group' => 'Layout', 'label' => 'Launcher icon', 'default' => 'chat'] + $sel(['chat' => 'Chat bubble', 'dots' => 'Bubble with dots', 'help' => 'Question mark', 'headset' => 'Headset', 'image' => 'Custom image (below)']),
        'launcher_image'   => ['group' => 'Layout', 'label' => 'Launcher image', 'type' => 'image', 'default' => '', 'help' => 'Upload a picture or paste its address. Used when "Launcher icon" is "Custom image".'],
        'launcher_status'  => ['group' => 'Layout', 'label' => 'Online dot on the chat button', 'default' => 'on'] + $sel(['on' => 'Show (green when online, orange when away)', 'online' => 'Only while online', 'off' => 'Hide']),
        'z_index'          => ['group' => 'Layout', 'label' => 'z-index', 'type' => 'int', 'min' => 1, 'max' => 2147483647, 'default' => 2147483000],

        // ---- Branding
        'logo_url'         => ['group' => 'Branding', 'label' => 'Avatar / logo picture', 'type' => 'image', 'default' => '', 'help' => 'Round picture in the chat header and the greeting popup. Square pictures look best. Leave empty to show letters instead.'],
        'avatar_text'      => ['group' => 'Branding', 'label' => 'Avatar letters', 'type' => 'text', 'max' => 3, 'default' => '', 'help' => 'Shown when there is no picture, e.g. TD. Empty = first letters of the popup name or chat title.'],
        'avatar_bg'        => ['group' => 'Branding', 'label' => 'Avatar background', 'type' => 'color', 'optional' => true, 'default' => '', 'help' => 'Behind the letters or a transparent picture. Empty = your brand colour.'],
        'avatar_color'     => ['group' => 'Branding', 'label' => 'Avatar letter colour', 'type' => 'color', 'optional' => true, 'default' => '', 'help' => 'Empty = text on brand colour.'],
        'font_family'      => ['group' => 'Branding', 'label' => 'Font', 'type' => 'font', 'default' => 'system', 'help' => '"system", "inherit" (use the website\'s font) or a font name such as Poppins, sans-serif.'],
        'agent_name_mode'  => ['group' => 'Branding', 'label' => 'Agent name shown to visitors', 'default' => 'agent'] + $sel(['agent' => "Agent's own display name", 'brand' => 'One shared name (below)', 'none' => 'No name']),
        'brand_agent_name' => ['group' => 'Branding', 'label' => 'Shared agent name', 'type' => 'text', 'max' => 60, 'default' => 'Support team'],

        // ---- Greeting (bubble next to the closed launcher)
        'greeting_enabled'   => ['group' => 'Greeting', 'label' => 'Show a greeting next to the chat button', 'default' => 'on'] + $sel(['on' => 'On', 'off' => 'Off']),
        'greeting_text'      => ['group' => 'Greeting', 'label' => 'Greeting text', 'type' => 'textarea', 'max' => 200, 'default' => "Hi there! 👋 We're here to help. Our support team is available 24/7."],
        'greeting_delay'     => ['group' => 'Greeting', 'label' => 'Delay before showing (seconds)', 'type' => 'int', 'min' => 0, 'max' => 120, 'default' => 4],
        'greeting_frequency' => ['group' => 'Greeting', 'label' => 'How often', 'default' => 'day'] + $sel(['session' => 'Once per browser session', 'day' => 'At most once a day', 'week' => 'At most once a week']),
        'greeting_mobile'    => ['group' => 'Greeting', 'label' => 'Show on phones', 'default' => 'on'] + $sel(['on' => 'Yes', 'off' => 'No (desktop and tablet only)']),
        'greeting_name'      => ['group' => 'Greeting', 'label' => 'Popup sender name', 'type' => 'text', 'max' => 60, 'default' => '', 'help' => 'Shown above the popup message with your logo. Empty = the chat title.'],
        'auto_open'          => ['group' => 'Greeting', 'label' => 'Open the chat automatically', 'default' => 'off', 'help' => 'Opens the chat window by itself after the delay below. Follows "How often", never for visitors who already have a chat or who closed the greeting.'] + $sel(['off' => 'No (only the greeting popup)', 'desktop' => 'Yes, on desktop and tablet', 'all' => 'Yes, everywhere (full screen on phones)']),
        'auto_open_delay'    => ['group' => 'Greeting', 'label' => 'Auto-open after (seconds)', 'type' => 'int', 'min' => 0, 'max' => 300, 'default' => 12],

        // ---- Availability: what the chat box shows (online / away)
        'availability'     => ['group' => 'Availability', 'label' => 'Show the chat as online', 'default' => 'always', 'help' => 'Visitors see "We\'re online" or "We\'re away". It does not depend on anyone having the dashboard open, and messages always reach you (phone notifications included) either way.'] + $sel([
            'always' => 'Always online (24/7)',
            'hours'  => 'Online during working hours, away outside them',
            'away'   => 'Always away',
        ]),
        'hours'            => ['group' => 'Availability', 'label' => 'Working hours', 'type' => 'hours', 'default' => 'mon 09:00-17:00,tue 09:00-17:00,wed 09:00-17:00,thu 09:00-17:00,fri 09:00-17:00', 'help' => 'Untick a day to be away all day. An end time earlier than the start runs past midnight (e.g. 22:00 – 06:00).'],
        'hours_tz'         => ['group' => 'Availability', 'label' => 'Time zone of these hours', 'type' => 'tz', 'default' => 'UTC'],

        // ---- Form before the chat
        'prechat'            => ['group' => 'Form before the chat', 'label' => 'Ask for details before the chat starts', 'default' => 'off', 'help' => 'Visitors fill in a short form before they can write. The chat starts in your inbox the moment they submit it, so you can greet them first. Also keeps most spam out.'] + $sel(['on' => 'On', 'off' => 'Off']),
        'prechat_intro'      => ['group' => 'Form before the chat', 'label' => 'Line above the form', 'type' => 'textarea', 'max' => 300, 'default' => "Tell us a little about you and we'll bring in the right person from our team."],
        'prechat_phone'      => ['group' => 'Form before the chat', 'label' => 'Phone number', 'default' => 'optional'] + $sel(['required' => 'Required', 'optional' => 'Optional', 'hidden' => 'Don\'t ask']),
        'prechat_practice'   => ['group' => 'Form before the chat', 'label' => 'Practice name', 'default' => 'optional', 'help' => 'A box the visitor types into (no drop-down list).'] + $sel(['required' => 'Required', 'optional' => 'Optional', 'hidden' => 'Don\'t ask']),
        'prechat_practice_label' => ['group' => 'Form before the chat', 'label' => 'Name of that field', 'type' => 'text', 'max' => 40, 'default' => 'Practice name'],
        'prechat_button'     => ['group' => 'Form before the chat', 'label' => 'Button text', 'type' => 'text', 'max' => 40, 'default' => 'Start chat'],
        'prechat_connecting' => ['group' => 'Form before the chat', 'label' => 'Message after the form is sent', 'type' => 'textarea', 'max' => 300, 'default' => "Thanks, {name}! We're bringing in the right person for you — please stay with us, it only takes a moment.", 'help' => '{name} is replaced by the visitor\'s first name.'],

        // ---- Behaviour
        'ask_details'      => ['group' => 'Behaviour', 'label' => 'Ask visitor details', 'default' => 'optional', 'col' => true] + $sel(['off' => 'Off', 'optional' => 'Optional (after first message)', 'required' => 'Required (before first message)']),
        'sound'            => ['group' => 'Behaviour', 'label' => 'Play a sound for agent replies', 'default' => 'on'] + $sel(['on' => 'On', 'off' => 'Off']),

        // ---- Advanced
        'custom_css'       => ['group' => 'Advanced', 'label' => 'Custom CSS', 'type' => 'css', 'max' => 8000, 'default' => '', 'help' => 'Injected inside the widget\'s Shadow DOM only, so it cannot affect the website. Classes: .launcher .panel .hd .msg .msg.v .msg.a .ft .gr (greeting)'],
    ];
}

/** Validate one submitted value against its field definition. */
function widget_field_value(array $f, $raw)
{
    $type = $f['type'] ?? 'text';
    $raw = is_string($raw) ? $raw : (is_scalar($raw) ? (string)$raw : '');
    switch ($type) {
        case 'color':
            $raw = trim($raw);
            if ($raw === '' && !empty($f['optional'])) {
                return '';
            }
            return valid_color($raw) ? strtoupper($raw) : $f['default'];
        case 'int':
            if (!is_numeric(trim($raw))) {
                return $f['default'];
            }
            return max($f['min'], min($f['max'], (int)$raw));
        case 'select':
            return array_key_exists($raw, $f['options']) ? $raw : $f['default'];
        case 'url':
        case 'image':
            $raw = trim($raw);
            return ($raw === '' || (preg_match('~^https?://~i', $raw) && filter_var($raw, FILTER_VALIDATE_URL))) ? mb_substr($raw, 0, 500) : '';
        case 'hours':
            return hours_normalise($raw);
        case 'tz':
            $raw = trim($raw);
            return in_array($raw, timezone_identifiers_list(), true) ? $raw : 'UTC';
        case 'font':
            $raw = trim(preg_replace('/[^A-Za-z0-9 ,\'"\-_]/', '', $raw) ?? '');
            return $raw === '' ? 'system' : mb_substr($raw, 0, 120);
        case 'css':
            // Rendered with textContent inside the shadow root; strip anything
            // that could close the style element or pull remote code.
            $raw = str_ireplace(['</style', '<script', '@import', 'expression('], '', clean_text($raw));
            return mb_substr($raw, 0, $f['max']);
        case 'textarea':
            return mb_substr(clean_text($raw), 0, $f['max']);
        default:
            return clean_line($raw, $f['max'] ?? 200);
    }
}

/** Full, validated widget settings for a project row (columns + theme_json + defaults). */
/** "Delete project" button: asks in a dialog to type the project name, then posts to project.php. */
function project_delete_form(array $project, string $label = 'Delete', string $cls = 'btn ghost sm danger-text'): string
{
    $name = (string)$project['name'];
    return '<form method="post" action="project.php?id=' . (int)$project['id'] . '" class="inline-form"'
        . ' data-confirm="Delete project &quot;' . e($name) . '&quot;?" data-confirm-ok="Delete project" data-danger'
        . ' data-confirm-body="This permanently deletes the project, its widget and all its chats. It cannot be undone. The chat disappears from the website."'
        . ' data-type-confirm="' . e($name) . '">'
        . csrf_field() . '<input type="hidden" name="do" value="delete"><input type="hidden" name="confirm_name" value="">'
        . '<button class="' . e($cls) . '">' . icon('trash') . '<span>' . e($label) . '</span></button></form>';
}

function project_widget_settings(array $project): array
{
    $theme = json_decode((string)($project['theme_json'] ?? ''), true);
    $theme = is_array($theme) ? $theme : [];
    $out = [];
    foreach (widget_fields() as $k => $f) {
        $val = !empty($f['col']) ? ($project[$k] ?? null) : ($theme[$k] ?? null);
        $out[$k] = $val === null ? $f['default'] : widget_field_value($f, $val);
    }
    return $out;
}

/** Split submitted values into [columns, theme_json]. */
function widget_settings_from_input(array $input): array
{
    $cols = [];
    $theme = [];
    foreach (widget_fields() as $k => $f) {
        $v = widget_field_value($f, $input[$k] ?? $f['default']);
        if (!empty($f['col'])) {
            $cols[$k] = $v;
        } else {
            $theme[$k] = $v;
        }
    }
    return [$cols, json_encode($theme, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)];
}

/** Settings sent to the widget (strips nothing secret – there is nothing secret in here). */
function public_widget_config(array $project, bool $online): array
{
    $s = project_widget_settings($project);
    $s['online'] = $online;
    return $s;
}

const HOURS_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

/** Working hours as day => [from, to] ("HH:MM"); days missing are closed. */
function hours_parse(string $s): array
{
    $out = [];
    foreach (explode(',', $s) as $part) {
        if (preg_match('/^(mon|tue|wed|thu|fri|sat|sun) ([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]|24):([0-5]\d)$/', trim($part), $m)) {
            $to = $m[4] . ':' . $m[5];
            $out[$m[1]] = [$m[2] . ':' . $m[3], $to === '24:00' || (int)$m[4] < 24 ? $to : '24:00'];
        }
    }
    return $out;
}

function hours_normalise(string $s): string
{
    $h = hours_parse($s);
    $parts = [];
    foreach (HOURS_DAYS as $d) {
        if (isset($h[$d]) && $h[$d][0] !== $h[$d][1]) {
            $parts[] = $d . ' ' . $h[$d][0] . '-' . $h[$d][1];
        }
    }
    return implode(',', $parts);
}

/** Is it working time now for these settings? An end before the start runs past midnight. */
function within_hours(array $settings, ?DateTimeImmutable $now = null): bool
{
    try {
        $tz = new DateTimeZone($settings['hours_tz'] ?: 'UTC');
    } catch (Throwable $e) {
        $tz = new DateTimeZone('UTC');
    }
    $now = ($now ?? new DateTimeImmutable('now'))->setTimezone($tz);
    $h = hours_parse((string)$settings['hours']);
    $t = $now->format('H:i');
    $today = strtolower($now->format('D'));
    $yesterday = strtolower($now->modify('-1 day')->format('D'));
    if (isset($h[$today])) {
        [$from, $to] = $h[$today];
        if ($from < $to ? ($t >= $from && $t < $to) : $t >= $from) {
            return true;
        }
    }
    if (isset($h[$yesterday])) {
        [$from, $to] = $h[$yesterday];
        if ($from > $to && $t < $to) { // last night's shift still running
            return true;
        }
    }
    return false;
}

/**
 * Online for visitors? Set only in the project's Availability settings (admin portal):
 * always, during working hours, or always away. Nobody needs to have the dashboard open.
 */
function project_online(int $projectId, ?array $settings = null): bool
{
    if ($settings === null) {
        $p = q('SELECT * FROM projects WHERE id = ?', [$projectId])->fetch();
        $settings = $p ? project_widget_settings($p) : ['availability' => 'always'];
    }
    return match ($settings['availability'] ?? 'always') {
        'hours' => within_hours($settings),
        'away'  => false,
        default => true,
    };
}

/** Name shown to the visitor for an agent message, per project setting. */
function visible_agent_name(array $settings, ?string $agentName): ?string
{
    return match ($settings['agent_name_mode']) {
        'brand' => $settings['brand_agent_name'],
        'none'  => null,
        default => $agentName,
    };
}

function embed_snippet(array $project): string
{
    return '<script src="' . base_url('widget.min.js') . '?v=' . APP_VERSION . '"' . "\n"
        . '        data-key="' . $project['public_key'] . '"' . "\n"
        . '        async></script>';
}
