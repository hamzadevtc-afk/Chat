<?php
/**
 * Who is this visitor, and are they genuine?
 *
 *   Bot protection   signed widget pass + minimum time before a new chat, hidden trap
 *                    field, optional Cloudflare Turnstile (invisible "are you human" check)
 *   Block list       block an IP address or an email from chatting
 *   Email check      flags throwaway (disposable) email domains
 *   IP intelligence  country, city, timezone, internet provider, VPN / proxy / Tor /
 *                    data-centre flags (ipapi.is; cached; a free API key adds the flags)
 *   Journey          pages read, time on site, source, device: collected by the widget
 *                    in the visitor's own browser and sent only once they start a chat
 *   Trust verdict    one line for agents ("Looks genuine" / "Check this visitor" /
 *                    "Likely spam or bot") with the reasons
 */
declare(strict_types=1);

const PASS_MAX_AGE = 86400;      // a widget pass is valid for a day (the widget fetches a new one when needed)
const IP_CACHE_DAYS = 7;
const IP_LOOKUP_TIMEOUT = 4;     // seconds
const VISITOR_INFO_MAX = 24000;  // bytes of journey JSON accepted per request

function setting(string $name, string $default = ''): string
{
    static $cache = [];
    if (!array_key_exists($name, $cache)) {
        $v = q('SELECT value FROM settings WHERE name = ?', [$name])->fetchColumn();
        $cache[$name] = $v === false ? null : (string)$v;
    }
    return $cache[$name] ?? $default;
}

function set_setting(string $name, string $value): void
{
    q('INSERT INTO settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [$name, $value]);
}

/* ------------------------------------------------------------------ */
/*  Signed widget pass + minimum time to the first message             */
/* ------------------------------------------------------------------ */

/** Server-only secret for widget passes, created on first use. */
function widget_secret(): string
{
    $s = setting('widget_secret');
    if ($s === '') {
        q("INSERT IGNORE INTO settings (name, value) VALUES ('widget_secret', ?)", [random_hex(32)]);
        $s = (string)q("SELECT value FROM settings WHERE name = 'widget_secret'")->fetchColumn();
    }
    return $s;
}

/** Seconds a new visitor must wait between loading the chat box and starting a chat (bots are instant). */
function min_chat_seconds(): int
{
    return max(0, (int)cfg('min_chat_seconds', 3));
}

/** A pass the widget gets with its settings: proves the chat box was really loaded, and when. */
function make_pass(int $projectId): string
{
    $body = $projectId . '.' . time() . '.' . random_hex(6);
    return $body . '.' . substr(hash_hmac('sha256', $body, widget_secret()), 0, 32);
}

/** Age of a valid pass in seconds, or null if it is missing, forged, for another project or expired. */
function pass_age(string $pass, int $projectId): ?int
{
    if (!preg_match('/^(\d+)\.(\d+)\.([a-f0-9]{12})\.([a-f0-9]{32})$/', $pass, $m)) {
        return null;
    }
    $body = "$m[1].$m[2].$m[3]";
    if ((int)$m[1] !== $projectId || !hash_equals(substr(hash_hmac('sha256', $body, widget_secret()), 0, 32), $m[4])) {
        return null;
    }
    $age = time() - (int)$m[2];
    return $age >= -5 && $age <= PASS_MAX_AGE ? max(0, $age) : null;
}

/* ------------------------------------------------------------------ */
/*  Cloudflare Turnstile (optional)                                    */
/* ------------------------------------------------------------------ */

function turnstile_site_key(): string
{
    return setting('turnstile_site_key');
}

/** 'passed', 'failed', or 'off' when no keys are set in Settings. */
function turnstile_verify(string $token, string $ip): string
{
    $secret = setting('turnstile_secret');
    if ($secret === '' || turnstile_site_key() === '') {
        return 'off';
    }
    if ($token === '' || strlen($token) > 4096) {
        return 'failed';
    }
    $ch = curl_init((string)cfg('turnstile_verify_url', 'https://challenges.cloudflare.com/turnstile/v0/siteverify'));
    curl_setopt_array($ch, [
        CURLOPT_POST           => true,
        CURLOPT_POSTFIELDS     => http_build_query(['secret' => $secret, 'response' => $token, 'remoteip' => $ip]),
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 4,
        CURLOPT_TIMEOUT        => 6,
    ]);
    $res = json_decode((string)curl_exec($ch), true);
    $err = curl_error($ch);
    curl_close($ch);
    if (!is_array($res)) {
        // Cloudflare unreachable: don't lock real visitors out; the chat is marked "not checked".
        error_log('turnstile: no answer ' . $err);
        return 'unavailable';
    }
    return !empty($res['success']) ? 'passed' : 'failed';
}

/* ------------------------------------------------------------------ */
/*  Block list                                                         */
/* ------------------------------------------------------------------ */

/** 'ip' or 'email' if this visitor is blocked, else null. */
function blocked_reason(string $ip, ?string $email): ?string
{
    $rows = q("SELECT kind FROM blocklist WHERE (kind = 'ip' AND value = ?) OR (kind = 'email' AND value = ?)",
        [$ip, strtolower((string)$email)])->fetchAll(PDO::FETCH_COLUMN);
    return $rows ? (in_array('ip', $rows, true) ? 'ip' : 'email') : null;
}

function block_add(string $kind, string $value, ?array $by, string $reason = ''): bool
{
    $value = strtolower(trim($value));
    if ($value === '' || !in_array($kind, ['ip', 'email'], true)) {
        return false;
    }
    $n = q('INSERT IGNORE INTO blocklist (kind, value, reason, created_by, created_by_name, created_at) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP())',
        [$kind, mb_substr($value, 0, 190), mb_substr($reason, 0, 255) ?: null, $by['id'] ?? null, $by['name'] ?? null])->rowCount();
    if ($n) {
        audit($by, 'block', $kind . ':' . $value, $reason ?: null);
    }
    return $n > 0;
}

/* ------------------------------------------------------------------ */
/*  Throwaway email                                                    */
/* ------------------------------------------------------------------ */

function is_disposable_email(?string $email): bool
{
    $email = strtolower(trim((string)$email));
    $at = strrpos($email, '@');
    if ($at === false) {
        return false;
    }
    static $list = null;
    $list ??= "\n" . (string)@file_get_contents(__DIR__ . '/disposable-domains.txt');
    $parts = explode('.', substr($email, $at + 1));
    // the domain itself or any parent domain (x.mailinator.com)
    for ($i = 0, $n = count($parts); $i < $n - 1; $i++) {
        if (str_contains($list, "\n" . implode('.', array_slice($parts, $i)) . "\n")) {
            return true;
        }
    }
    return false;
}

/**
 * Disposable check for a conversation's email, remembered in trust_json so the 1.8 MB
 * list is read once per email, not on every dashboard refresh.
 */
function email_is_disposable_cached(array $c): bool
{
    $email = strtolower(trim((string)($c['visitor_email'] ?? '')));
    if ($email === '') {
        return false;
    }
    $t = json_decode((string)($c['trust_json'] ?? ''), true) ?: [];
    if (($t['email'] ?? null) === $email && isset($t['disposable'])) {
        return (bool)$t['disposable'];
    }
    $d = is_disposable_email($email);
    if (!empty($c['id'])) {
        $t['email'] = $email;
        $t['disposable'] = $d;
        q('UPDATE conversations SET trust_json = ? WHERE id = ?', [json_encode($t), $c['id']]);
    }
    return $d;
}

/* ------------------------------------------------------------------ */
/*  IP intelligence                                                    */
/* ------------------------------------------------------------------ */

function ip_is_public(string $ip): bool
{
    return (bool)filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE);
}

function ip_lookup_enabled(): bool
{
    return setting('ip_lookup', '1') === '1';
}

/** Provider names that mean "server / hosting / VPN", not a home or mobile connection. */
function looks_like_hosting(string $text): bool
{
    return (bool)preg_match('/\b(amazon|aws|google cloud|google llc|microsoft|azure|digitalocean|digital ocean|ovh|hetzner|linode|akamai|vultr|choopa|'
        . 'm247|datacamp|leaseweb|contabo|hostinger|cloudflare|oracle|alibaba|tencent|scaleway|ionos|godaddy|zenlayer|packethub|clouvider|'
        . 'tzulo|hostroyale|performive|xtom|psychz|colocrossing|quadranet|sharktech|hostwinds|hivelocity|servers?\.com|ip volume|ipvolume|'
        . 'cdn77|datapacket|g-core|gcore|kamatera|upcloud|netcup|hosting|hoster|datacenter|data center|data centre|server|vps|vpn|proxy|'
        . 'cloud)\b/i', $text);
}

/** Normalise an ipapi.is answer (free, keyless or keyed format) to one shape. */
function ip_normalise(array $r): array
{
    $loc = is_array($r['location'] ?? null) ? $r['location'] : [];
    $co = $r['company'] ?? null;
    $as = $r['asn'] ?? null;
    $org = is_array($co) ? (string)($co['name'] ?? '') : (string)($co ?? '');
    $asn = is_array($as) ? trim('AS' . ($as['asn'] ?? '') . ' ' . ($as['org'] ?? ''), ' ') : (string)($as ?? '');
    $full = array_key_exists('is_vpn', $r) || array_key_exists('is_datacenter', $r);
    $flag = fn($k) => $full ? !empty($r[$k]) : null;
    $out = [
        'country' => (string)($loc['country'] ?? $r['country'] ?? ''),
        'cc'      => strtoupper((string)($loc['country_code'] ?? $r['country_code'] ?? '')),
        'region'  => (string)($loc['state'] ?? $r['region'] ?? ''),
        'city'    => (string)($loc['city'] ?? $r['city'] ?? ''),
        'lat'     => isset($loc['latitude']) ? (float)$loc['latitude'] : (isset($r['lat']) ? (float)$r['lat'] : null),
        'lon'     => isset($loc['longitude']) ? (float)$loc['longitude'] : (isset($r['lon']) ? (float)$r['lon'] : null),
        'tz'      => (string)($loc['timezone'] ?? $r['timezone'] ?? ''),
        'org'     => $org,
        'org_type'=> is_array($co) ? (string)($co['type'] ?? '') : '',
        'asn'     => $asn,
        'host'    => (string)($r['hostname'] ?? ''),
        'full'    => $full,
        'vpn'     => $flag('is_vpn'),
        'proxy'   => $flag('is_proxy'),
        'tor'     => $flag('is_tor'),
        'datacenter' => $flag('is_datacenter'),
        'mobile'  => $flag('is_mobile'),
        'abuser'  => $flag('is_abuser'),
        'crawler' => $full ? !empty($r['is_crawler']) : null,
        'vpn_service' => is_array($r['vpn'] ?? null) ? (string)($r['vpn']['service'] ?? '') : '',
    ];
    $out['hosting_guess'] = !$full && looks_like_hosting($org . ' ' . $asn . ' ' . $out['host']);
    foreach (['country', 'region', 'city', 'tz', 'org', 'org_type', 'asn', 'host', 'vpn_service'] as $k) {
        $out[$k] = mb_substr(clean_line($out[$k], 120), 0, 120);
    }
    return $out;
}

/** Location and network facts for an IP (cached). null when unknown or switched off. */
function ip_lookup(string $ip): ?array
{
    if (!ip_is_public($ip)) {
        return ['private' => true];
    }
    if (!ip_lookup_enabled()) {
        return null;
    }
    $row = q('SELECT data, fetched_at FROM ip_cache WHERE ip = ? AND fetched_at >= (UTC_TIMESTAMP() - INTERVAL ' . IP_CACHE_DAYS . ' DAY)', [$ip])->fetch();
    if ($row) {
        $d = json_decode((string)$row['data'], true);
        if (is_array($d) && empty($d['error'])) {
            return $d;
        }
        if (is_array($d) && strtotime($row['fetched_at'] . ' UTC') > time() - 3600) {
            return null; // failed less than an hour ago: don't hammer the service
        }
    }
    $url = (string)cfg('ip_lookup_url', 'https://api.ipapi.is/') . '?q=' . rawurlencode($ip);
    $key = setting('ipapi_key');
    if ($key !== '') {
        $url .= '&key=' . rawurlencode($key);
    }
    $ch = curl_init($url);
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_CONNECTTIMEOUT => 3, CURLOPT_TIMEOUT => IP_LOOKUP_TIMEOUT]);
    $raw = json_decode((string)curl_exec($ch), true);
    curl_close($ch);
    $data = is_array($raw) && empty($raw['error']) && (isset($raw['country']) || isset($raw['location'])) ? ip_normalise($raw) : null;
    if (!$data) {
        error_log('ip lookup failed for ' . $ip . ': ' . (is_array($raw) ? mb_substr((string)($raw['error'] ?? 'no data'), 0, 200) : 'no answer'));
    }
    q('INSERT INTO ip_cache (ip, data, fetched_at) VALUES (?, ?, UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE data = VALUES(data), fetched_at = VALUES(fetched_at)',
        [$ip, json_encode($data ?? ['error' => true])]);
    if (random_int(1, 200) === 1) {
        q('DELETE FROM ip_cache WHERE fetched_at < (UTC_TIMESTAMP() - INTERVAL 30 DAY)');
    }
    return $data;
}

/** Look up the conversation's current IP and store the facts on it (run after the response). */
function refresh_ip_info(int $convId): void
{
    $c = q('SELECT ip_address, ip_info FROM conversations WHERE id = ?', [$convId])->fetch();
    if (!$c || !$c['ip_address']) {
        return;
    }
    $have = json_decode((string)$c['ip_info'], true);
    if (is_array($have) && ($have['ip'] ?? '') === $c['ip_address']) {
        return;
    }
    $d = ip_lookup($c['ip_address']);
    if ($d !== null) {
        q('UPDATE conversations SET ip_info = ? WHERE id = ? AND ip_address = ?', [json_encode(['ip' => $c['ip_address']] + $d), $convId, $c['ip_address']]);
    }
}

/* ------------------------------------------------------------------ */
/*  Journey (sent by the widget once the visitor chats)                */
/* ------------------------------------------------------------------ */

function clean_url($u, int $max = 600): string
{
    $u = trim(explode('#', (string)$u, 2)[0]); // the #fragment is noise for "which page"
    return preg_match('~^https?://~i', $u) ? mb_substr(clean_line($u, $max), 0, $max) : '';
}

/** Validate the widget's journey report; unknown fields are dropped, sizes capped. */
function clean_visitor_info($raw): ?array
{
    if (!is_string($raw) || $raw === '' || strlen($raw) > VISITOR_INFO_MAX) {
        return null;
    }
    $j = json_decode($raw, true);
    if (!is_array($j)) {
        return null;
    }
    $int = fn($v, $max = 100000000) => max(0, min($max, (int)$v));
    $ts = fn($v) => ($t = (int)$v) > 1500000000000 && $t < (time() + 86400) * 1000 ? $t : 0; // ms since 1970
    $str = fn($v, $n) => mb_substr(clean_line((string)$v, $n), 0, $n);
    $page = fn($p) => is_array($p) ? ['u' => clean_url($p['u'] ?? ''), 't' => $str($p['t'] ?? '', 160), 'at' => $ts($p['at'] ?? 0), 's' => $int($p['s'] ?? 0, 86400)] : null;
    $s = is_array($j['session'] ?? null) ? $j['session'] : [];
    $utm = [];
    foreach (['source', 'medium', 'campaign', 'term', 'content'] as $k) {
        if (!empty($s['utm'][$k])) {
            $utm[$k] = $str($s['utm'][$k], 100);
        }
    }
    $pages = array_values(array_filter(array_map($page, array_slice(is_array($s['pages'] ?? null) ? $s['pages'] : [], -60)), fn($p) => $p && $p['u'] !== ''));
    $prev = [];
    foreach (array_slice(is_array($j['prev'] ?? null) ? $j['prev'] : [], -10) as $p) {
        if (is_array($p)) {
            $prev[] = ['start' => $ts($p['start'] ?? 0), 'ref' => clean_url($p['ref'] ?? ''), 'land' => clean_url($p['land'] ?? ''),
                       'pages' => $int($p['pages'] ?? 0, 10000), 's' => $int($p['s'] ?? 0, 864000)];
        }
    }
    $d = is_array($j['device'] ?? null) ? $j['device'] : [];
    return [
        'visits'      => $int($j['visits'] ?? 1, 100000),
        'first'       => $ts($j['first'] ?? 0),
        'total_time'  => $int($j['total_time'] ?? 0, 100000000),
        'total_pages' => $int($j['total_pages'] ?? 0, 1000000),
        'session'     => [
            'start' => $ts($s['start'] ?? 0),
            'ref'   => clean_url($s['ref'] ?? ''),
            'land'  => clean_url($s['land'] ?? ''),
            'utm'   => (object)$utm,
            'pages' => $pages,
        ],
        'prev'   => $prev,
        'device' => [
            'sw' => $int($d['sw'] ?? 0, 20000), 'sh' => $int($d['sh'] ?? 0, 20000),
            'vw' => $int($d['vw'] ?? 0, 20000), 'vh' => $int($d['vh'] ?? 0, 20000),
            'dpr' => round(max(0, min(10, (float)($d['dpr'] ?? 0))), 2),
            'lang' => $str($d['lang'] ?? '', 35), 'langs' => $str($d['langs'] ?? '', 120),
            'tz' => $str($d['tz'] ?? '', 60), 'tzo' => max(-900, min(900, (int)($d['tzo'] ?? 0))),
            'touch' => !empty($d['touch']), 'platform' => $str($d['platform'] ?? '', 60), 'model' => $str($d['model'] ?? '', 60),
            'mobile' => !empty($d['mobile']),
        ],
    ];
}

/** Save the journey (if sent) and note that the visitor is still around. */
function touch_visitor(int $convId, ?array $info, ?bool $open = null): void
{
    // The open/closed state is written at once (it drives the light agents see); a plain
    // "still here" at most every 20 s, to stay light on the database.
    $set = 'visitor_seen_at = UTC_TIMESTAMP(), visitor_left_at = NULL' . ($open !== null ? ', widget_open = ' . ($open ? 1 : 0) : '');
    if ($info !== null) {
        q("UPDATE conversations SET visitor_info = ?, $set WHERE id = ?", [json_encode($info, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), $convId]);
    } elseif ($open !== null) {
        q("UPDATE conversations SET $set WHERE id = ? AND (NOT (widget_open <=> ?) OR visitor_left_at IS NOT NULL OR visitor_seen_at IS NULL
              OR visitor_seen_at < (UTC_TIMESTAMP() - INTERVAL 20 SECOND))", [$convId, $open ? 1 : 0]);
    } else {
        q("UPDATE conversations SET $set WHERE id = ? AND (visitor_left_at IS NOT NULL OR visitor_seen_at IS NULL OR visitor_seen_at < (UTC_TIMESTAMP() - INTERVAL 20 SECOND))", [$convId]);
    }
}

/** The visitor closed the page (sent by the chat box as it goes). */
function visitor_left(int $convId): void
{
    q('UPDATE conversations SET visitor_left_at = UTC_TIMESTAMP(), widget_open = 0 WHERE id = ?', [$convId]);
}

/**
 * Where the visitor is right now, for the coloured light in the inbox:
 *   chat  (green)  the chat box is open on their screen
 *   site  (yellow) still on the website, chat box closed or the tab in the background
 *   left  (red)    left the website (closed the page, or no sign of life for 75 s)
 */
const VISITOR_GONE_SECONDS = 75;
function visitor_presence(array $c): string
{
    $seen = !empty($c['visitor_seen_at']) ? strtotime($c['visitor_seen_at'] . ' UTC') : 0;
    $left = !empty($c['visitor_left_at']) ? strtotime($c['visitor_left_at'] . ' UTC') : 0;
    if (!$seen || $seen < time() - VISITOR_GONE_SECONDS || ($left && $left >= $seen)) {
        return 'left';
    }
    return (int)($c['widget_open'] ?? 0) === 1 ? 'chat' : 'site';
}

/* ------------------------------------------------------------------ */
/*  Trust verdict for agents                                           */
/* ------------------------------------------------------------------ */

/** Minutes east of UTC for a timezone name, now. */
function tz_offset_minutes(string $tz): ?int
{
    try {
        return intdiv((new DateTimeZone($tz))->getOffset(new DateTime('now', new DateTimeZone('UTC'))), 60);
    } catch (Throwable $e) {
        return null;
    }
}

/**
 * level: ok | warn | bad, and the reasons (good: true/false) agents see.
 * $c: conversation row with trust_json, ip_info, visitor_info, visitor_email.
 */
function visitor_trust(array $c): array
{
    $t = json_decode((string)($c['trust_json'] ?? ''), true) ?: [];
    $ip = json_decode((string)($c['ip_info'] ?? ''), true) ?: [];
    $vi = json_decode((string)($c['visitor_info'] ?? ''), true) ?: [];
    $r = [];
    $bad = $warn = false;
    $add = function (bool $good, string $text, string $sev = '') use (&$r, &$bad, &$warn) {
        $r[] = ['good' => $good, 'text' => $text];
        if ($sev === 'bad') $bad = true;
        if ($sev === 'warn') $warn = true;
    };

    $bot = $t['bot'] ?? null;
    if ($bot === 'passed') $add(true, 'Passed the invisible bot check (Cloudflare)');
    elseif ($bot === 'failed') $add(false, 'Failed the bot check', 'bad');
    elseif ($bot === 'unavailable') $add(false, 'Bot check could not run (Cloudflare did not answer)', 'warn');
    elseif ($bot === 'legacy') $add(false, 'Sent from an older copy of the chat box, so the bot checks were skipped', 'warn');
    if (isset($t['pass_age'])) {
        // Typing within seconds of a page load is only odd for someone who wasn't on the site before.
        $a = (int)$t['pass_age'];
        $spent = 0;
        foreach (($vi['session']['pages'] ?? []) as $p) {
            $spent += (int)($p['s'] ?? 0);
        }
        if ($a < 5 && $spent < 10) $add(false, "Started chatting {$a} s after opening the website", 'warn');
    }

    if (!empty($ip['tor'])) $add(false, 'Using Tor (anonymous network)', 'bad');
    if (!empty($ip['abuser'])) $add(false, 'IP address is known for abuse or spam', 'bad');
    if (!empty($ip['proxy'])) $add(false, 'Using a proxy', 'bad');
    if (!empty($ip['vpn'])) $add(false, 'Using a VPN' . (!empty($ip['vpn_service']) ? ' (' . $ip['vpn_service'] . ')' : ''), 'warn');
    if (!empty($ip['datacenter'])) $add(false, 'Connecting from a data centre / server, not a home or mobile network', 'warn');
    elseif (!empty($ip['hosting_guess'])) $add(false, 'Internet provider looks like a hosting / VPN company (' . ($ip['org'] ?: $ip['asn']) . ')', 'warn');
    if (!empty($ip['crawler'])) $add(false, 'IP belongs to a search-engine crawler', 'bad');
    if (!empty($ip['full']) && empty($ip['vpn']) && empty($ip['proxy']) && empty($ip['tor']) && empty($ip['datacenter'])) {
        $add(true, !empty($ip['mobile']) ? 'Mobile network connection, no VPN or proxy' : 'Home / business connection, no VPN or proxy');
    }

    $btz = (string)($vi['device']['tz'] ?? '');
    if ($btz !== '' && !empty($ip['tz'])) {
        $o1 = tz_offset_minutes($btz);
        $o2 = tz_offset_minutes($ip['tz']);
        if ($o1 !== null && $o2 !== null) {
            if (abs($o1 - $o2) >= 60) $add(false, "Device clock is set to $btz but the IP is in {$ip['tz']} (often a VPN)", 'warn');
            else $add(true, 'Device timezone matches the IP location');
        }
    }

    if (!empty($c['visitor_email']) && email_is_disposable_cached($c)) {
        $add(false, 'Throwaway (disposable) email address', 'warn');
    }

    $pages = count($vi['session']['pages'] ?? []);
    $visits = (int)($vi['visits'] ?? 0);
    if ($visits > 1) $add(true, "Returning visitor ($visits visits)");
    if ($pages >= 2) $add(true, "Read $pages pages before or while chatting");

    return ['level' => $bad ? 'bad' : ($warn ? 'warn' : 'ok'), 'reasons' => $r];
}
