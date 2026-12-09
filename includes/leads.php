<?php
/**
 * Leads: a saved copy of the contact details visitors leave in a project's chat box.
 *
 * A lead is kept in its own table, so it stays when its chat is moved to the Trash,
 * deleted forever or removed by the Trash retention. (Deleting a whole project removes
 * its leads too.) conversation_id points at the chat while it exists and becomes NULL
 * when the chat is deleted for good.
 */
declare(strict_types=1);

/** "City, Country" from a conversation's IP look-up, or ''. */
function lead_location(?string $ipInfo): string
{
    $i = json_decode((string)$ipInfo, true);
    return is_array($i) ? mb_substr(trim(implode(', ', array_filter([$i['city'] ?? '', $i['country'] ?? '']))), 0, 190) : '';
}

/** Where the visitor came from: UTM source, the outside website, or "Direct". */
function lead_source(?string $visitorInfo, ?string $referrer, ?string $pageUrl): string
{
    $i = json_decode((string)$visitorInfo, true);
    $s = is_array($i) ? ($i['session'] ?? []) : [];
    if (!empty($s['utm']['source']) && is_string($s['utm']['source'])) {
        $m = !empty($s['utm']['medium']) && is_string($s['utm']['medium']) ? ' (' . $s['utm']['medium'] . ')' : '';
        return mb_substr($s['utm']['source'] . $m, 0, 190);
    }
    $ref = (string)($s['ref'] ?? '') ?: (string)$referrer;
    $host = $ref !== '' ? (string)parse_url($ref, PHP_URL_HOST) : '';
    if ($host === '' || ($pageUrl && $host === parse_url($pageUrl, PHP_URL_HOST))) {
        return 'Direct';
    }
    return mb_substr((string)preg_replace('/^www\./', '', $host), 0, 190);
}

/**
 * Saves (or refreshes) the lead for a chat once it has an email or phone number.
 * Details are only added or updated, never blanked: what a visitor once gave stays.
 */
function lead_sync(int $convId): void
{
    $c = q('SELECT id, project_id, visitor_name, visitor_email, visitor_phone, visitor_topic, visitor_practice, page_url, referrer, ip_info, visitor_info, created_at
            FROM conversations WHERE id = ?', [$convId])->fetch();
    if (!$c || (trim((string)$c['visitor_email']) === '' && trim((string)$c['visitor_phone']) === '')) {
        return;
    }
    $loc = lead_location($c['ip_info']);
    q('INSERT INTO leads (project_id, conversation_id, name, email, phone, topic, practice, source, page_url, location, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE name = COALESCE(VALUES(name), name), email = COALESCE(VALUES(email), email),
            phone = COALESCE(VALUES(phone), phone), topic = COALESCE(VALUES(topic), topic), practice = COALESCE(VALUES(practice), practice),
            source = COALESCE(source, VALUES(source)), page_url = COALESCE(page_url, VALUES(page_url)),
            location = COALESCE(VALUES(location), location), updated_at = UTC_TIMESTAMP()',
        [(int)$c['project_id'], $convId, $c['visitor_name'] ?: null, $c['visitor_email'] ?: null, $c['visitor_phone'] ?: null,
         $c['visitor_topic'] ?: null, $c['visitor_practice'] ?: null, lead_source($c['visitor_info'], $c['referrer'], $c['page_url']), $c['page_url'] ?: null,
         $loc !== '' ? $loc : null, $c['created_at']]);
}
