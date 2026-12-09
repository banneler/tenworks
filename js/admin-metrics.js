/** Rows for a metric. Deals are stored on deals_tw; older code looked up `deals` and crashed. */
export function analyticsBucket(analyticsData, key) {
    const data = analyticsData || {};
    if (key === 'deals') {
        if (Array.isArray(data.deals_tw)) return data.deals_tw;
        if (Array.isArray(data.deals)) return data.deals;
        return [];
    }
    return Array.isArray(data[key]) ? data[key] : [];
}

export function asRows(value) {
    return Array.isArray(value) ? value : [];
}

/** Campaigns were removed from the product. Keep the rows in the database; hide them in admin. */
export function isCampaignContent(row) {
    if (!row || typeof row !== 'object') return false;
    const name = String(row.name || row.title || row.template_name || '').trim();
    if (/^campaign\b/i.test(name)) return true;
    const types = [row.template_type, row.type, row.category, row.kind, row.sequence_type, row.content_type];
    return types.some(value => String(value || '').toLowerCase().includes('campaign'));
}

export function visibleAdminContent(rows) {
    return asRows(rows).filter(row => !isCampaignContent(row));
}
