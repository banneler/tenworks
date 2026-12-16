import { activityMarker, planSync, qboErrorMessage, refreshAccessToken, tokenNeedsRefresh } from './qbo.mjs';

async function readJson(response) {
    return response.json().catch(() => ({}));
}

export async function queryTimeActivity({ config, token, entryId, fetchImpl }) {
    const query = `select Id from TimeActivity where Description like '%${activityMarker(entryId)}%'`;
    const url = new URL(`${config.apiBase}/v3/company/${token.realm_id}/query`);
    url.searchParams.set('query', query);
    url.searchParams.set('minorversion', '75');
    const response = await fetchImpl(url, {
        headers: { Authorization: `Bearer ${token.access_token}`, Accept: 'application/json' },
    });
    const body = await readJson(response);
    if (!response.ok) throw new Error(qboErrorMessage(body));
    const rows = body?.QueryResponse?.TimeActivity || [];
    return rows[0]?.Id ? String(rows[0].Id) : null;
}

export async function createTimeActivity({ config, token, body, fetchImpl }) {
    const url = new URL(`${config.apiBase}/v3/company/${token.realm_id}/timeactivity`);
    url.searchParams.set('minorversion', '75');
    const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token.access_token}`,
            Accept: 'application/json',
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
    });
    const payload = await readJson(response);
    if (!response.ok) throw new Error(qboErrorMessage(payload));
    const id = payload?.TimeActivity?.Id;
    if (!id) throw new Error('QuickBooks did not return a time activity');
    return String(id);
}

export async function runQboSync({ config, token, entries, settings, talentMaps, projectMaps, fetchImpl, now = Date.now() }) {
    if (!config?.configured) return { configured: false, message: 'QuickBooks is not configured' };
    if (!token?.refresh_token || !token?.realm_id) return { configured: true, connected: false, message: 'QuickBooks not connected' };
    let current = token;
    let refreshed = null;
    if (tokenNeedsRefresh(current, now)) {
        refreshed = await refreshAccessToken({ config, token: current, fetchImpl, now });
        current = { ...current, ...refreshed };
    }
    const batch = (entries || []).filter((entry) => entry.status === 'approved' && !entry.qbo_time_activity_id);
    const existingByEntryId = {};
    for (const entry of batch) {
        const found = await queryTimeActivity({ config, token: current, entryId: entry.id, fetchImpl });
        if (found) existingByEntryId[String(entry.id)] = found;
    }
    const plan = planSync(entries, { settings, talentMaps, projectMaps, existingByEntryId });
    const results = [];
    for (const item of plan) {
        if (item.action === 'skip') {
            results.push({ time_entry_id: item.entry.id, result: 'skipped', message: item.reason });
            continue;
        }
        if (item.action === 'link') {
            results.push({
                time_entry_id: item.entry.id,
                result: 'synced',
                message: item.reason,
                qbo_time_activity_id: item.qboId,
            });
            continue;
        }
        try {
            const id = await createTimeActivity({ config, token: current, body: item.body, fetchImpl });
            results.push({ time_entry_id: item.entry.id, result: 'synced', message: '', qbo_time_activity_id: id });
        } catch (error) {
            results.push({ time_entry_id: item.entry.id, result: 'error', message: error?.message || 'QuickBooks request failed' });
        }
    }
    return { configured: true, connected: true, refreshed, results };
}
