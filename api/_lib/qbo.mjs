import { createHmac, timingSafeEqual } from 'node:crypto';

export const NOT_CONFIGURED_MESSAGE = 'QuickBooks is not configured';
export const NOT_CONNECTED_LABEL = 'QuickBooks not connected';
const ACCOUNTING_SCOPE = 'com.intuit.quickbooks.accounting';
const TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
const AUTHORIZE_URL = 'https://appcenter.intuit.com/connect/oauth2';

export function readQboConfig(env = {}) {
    const clientId = String(env.QBO_CLIENT_ID || '').trim();
    const clientSecret = String(env.QBO_CLIENT_SECRET || '').trim();
    const redirectUri = String(env.QBO_REDIRECT_URI || '').trim();
    const qboEnv = String(env.QBO_ENV || '').trim().toLowerCase();
    if (!clientId || !clientSecret || !redirectUri || !['sandbox', 'production'].includes(qboEnv)) {
        return { configured: false, message: NOT_CONFIGURED_MESSAGE };
    }
    return {
        configured: true,
        clientId,
        clientSecret,
        redirectUri,
        env: qboEnv,
        apiBase: qboEnv === 'production'
            ? 'https://quickbooks.api.intuit.com'
            : 'https://sandbox-quickbooks.api.intuit.com',
    };
}

export function signOAuthState(payload, secret) {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', secret).update(body).digest('base64url');
    return `${body}.${sig}`;
}

export function readOAuthState(state, secret, now = Date.now()) {
    const [body, sig] = String(state || '').split('.');
    if (!body || !sig || !secret) return null;
    const expected = createHmac('sha256', secret).update(body).digest('base64url');
    const left = Buffer.from(sig);
    const right = Buffer.from(expected);
    if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
    let payload;
    try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
    if (!payload?.uid || !payload.exp || Number(payload.exp) < now) return null;
    return payload;
}

export function authorizeUrl(config, state) {
    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set('client_id', config.clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', ACCOUNTING_SCOPE);
    url.searchParams.set('redirect_uri', config.redirectUri);
    url.searchParams.set('state', state);
    return url.toString();
}

export function tokenNeedsRefresh(token, now = Date.now(), skewMs = 5 * 60 * 1000) {
    const expires = Date.parse(token?.access_expires_at || '');
    if (!Number.isFinite(expires)) return true;
    return expires - now <= skewMs;
}

export function nextTokenFromRefresh(current, response, now = Date.now()) {
    const expiresIn = Number(response?.expires_in);
    const refreshIn = Number(response?.x_refresh_token_expires_in);
    if (!response?.access_token) throw new Error('QuickBooks did not return an access token');
    return {
        access_token: response.access_token,
        refresh_token: response.refresh_token || current.refresh_token,
        access_expires_at: new Date(now + (Number.isFinite(expiresIn) ? expiresIn : 3600) * 1000).toISOString(),
        refresh_expires_at: Number.isFinite(refreshIn)
            ? new Date(now + refreshIn * 1000).toISOString()
            : current.refresh_expires_at || null,
    };
}

export function basicAuthHeader(config) {
    return `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`;
}

export async function refreshAccessToken({ config, token, fetchImpl = fetch, now = Date.now() }) {
    const response = await fetchImpl(TOKEN_URL, {
        method: 'POST',
        headers: {
            Authorization: basicAuthHeader(config),
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: token.refresh_token,
        }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(qboErrorMessage(body));
    return nextTokenFromRefresh(token, body, now);
}

export async function exchangeAuthCode({ config, code, fetchImpl = fetch, now = Date.now() }) {
    const response = await fetchImpl(TOKEN_URL, {
        method: 'POST',
        headers: {
            Authorization: basicAuthHeader(config),
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: config.redirectUri,
        }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(qboErrorMessage(body));
    return nextTokenFromRefresh({ refresh_token: body.refresh_token, refresh_expires_at: null }, body, now);
}

export function qboErrorMessage(body) {
    const fault = body?.Fault?.Error?.[0];
    return fault?.Detail || fault?.Message || 'QuickBooks request failed';
}

export function defaultSettings(row) {
    return {
        payroll_target: row?.payroll_target === 'vendor' ? 'vendor' : 'employee',
        billable: row?.billable === true,
        job_mapping: ['qbo_projects', 'customer_job', 'customer_only'].includes(row?.job_mapping)
            ? row.job_mapping
            : 'customer_only',
    };
}

export function validateSettings(input = {}) {
    const settings = defaultSettings(input);
    if (!['employee', 'vendor'].includes(input.payroll_target || settings.payroll_target)) {
        return { error: 'Payroll target must be employee or vendor' };
    }
    if (input.job_mapping && !['qbo_projects', 'customer_job', 'customer_only'].includes(input.job_mapping)) {
        return { error: 'Job mapping is not recognized' };
    }
    return { settings: defaultSettings({ ...settings, ...input, billable: input.billable === true }) };
}

export function selectBatch(entries) {
    return (entries || []).filter((entry) => entry?.status === 'approved' && !entry.qbo_time_activity_id);
}

export function activityMarker(entryId) {
    return `tenworks:${entryId}`;
}

export function splitHours(hours) {
    const total = Math.round(Number(hours) * 60);
    if (!Number.isFinite(total) || total <= 0) return null;
    return { Hours: Math.floor(total / 60), Minutes: total % 60 };
}

export function buildTimeActivity(entry, { settings, workerId, jobId }) {
    const split = splitHours(entry.hours);
    if (!split) return null;
    const note = String(entry.notes || '').trim();
    const marker = activityMarker(entry.id);
    const body = {
        TxnDate: String(entry.work_date).slice(0, 10),
        NameOf: settings.payroll_target === 'vendor' ? 'Vendor' : 'Employee',
        Hours: split.Hours,
        Minutes: split.Minutes,
        Description: note ? `${note} ${marker}` : marker,
        BillableStatus: settings.billable ? 'Billable' : 'NotBillable',
    };
    if (settings.payroll_target === 'vendor') body.VendorRef = { value: String(workerId) };
    else body.EmployeeRef = { value: String(workerId) };
    if (settings.job_mapping === 'qbo_projects') body.ProjectRef = { value: String(jobId) };
    else body.CustomerRef = { value: String(jobId) };
    return body;
}

export function planSync(entries, { settings, talentMaps = [], projectMaps = [], existingByEntryId = {} } = {}) {
    const resolved = defaultSettings(settings);
    return selectBatch(entries).map((entry) => {
        const existing = existingByEntryId[String(entry.id)];
        if (existing) return { action: 'link', entry, qboId: String(existing), reason: 'already in QuickBooks' };
        const worker = talentMaps.find((row) => (
            String(row.talent_id) === String(entry.talent_id) && row.qbo_kind === resolved.payroll_target && row.qbo_id
        ));
        if (!worker) return { action: 'skip', entry, reason: 'unmapped talent' };
        const job = projectMaps.find((row) => String(row.project_id) === String(entry.project_id) && row.qbo_id);
        if (!job) return { action: 'skip', entry, reason: 'unmapped project' };
        const body = buildTimeActivity(entry, { settings: resolved, workerId: worker.qbo_id, jobId: job.qbo_id });
        if (!body) return { action: 'skip', entry, reason: 'hours are not billable time' };
        return { action: 'create', entry, body };
    });
}

export function publicConnection(row) {
    if (!row) return { connected: false };
    return {
        connected: true,
        realm_id: row.realm_id,
        environment: row.env,
        connected_at: row.connected_at,
    };
}

export function summarizeResults(results) {
    return {
        synced_count: results.filter((row) => row.result === 'synced').length,
        skipped_count: results.filter((row) => row.result === 'skipped').length,
        error_count: results.filter((row) => row.result === 'error').length,
        results: results.map((row) => ({
            time_entry_id: row.time_entry_id,
            result: row.result,
            message: row.message || '',
            qbo_time_activity_id: row.qbo_time_activity_id || null,
        })),
    };
}
