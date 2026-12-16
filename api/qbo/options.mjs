import { CORS, json } from '../_lib/http.mjs';
import { requireAdmin } from '../_lib/qbo-admin.mjs';
import { NOT_CONFIGURED_MESSAGE, qboErrorMessage, readQboConfig, refreshAccessToken, tokenNeedsRefresh } from '../_lib/qbo.mjs';

export function OPTIONS() { return new Response('ok', { headers: CORS }); }

function names(rows) {
    return (rows || []).map((row) => ({ id: String(row.Id), name: row.DisplayName || row.FullyQualifiedName || String(row.Id) }));
}

async function query(config, token, sql) {
    const url = new URL(`${config.apiBase}/v3/company/${token.realm_id}/query`);
    url.searchParams.set('query', sql);
    url.searchParams.set('minorversion', '75');
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token.access_token}`, Accept: 'application/json' } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(qboErrorMessage(body));
    return body.QueryResponse || {};
}

export async function GET(req) {
    try {
        const auth = await requireAdmin(req);
        if (auth.response) return auth.response;
        const config = readQboConfig(process.env);
        if (!config.configured) return json({ configured: false, connected: false, message: NOT_CONFIGURED_MESSAGE });
        const { data: token } = await auth.admin.from('qbo_connections').select('*').order('connected_at', { ascending: false }).limit(1).maybeSingle();
        if (!token) return json({ configured: true, connected: false, message: 'QuickBooks not connected' });
        let current = token;
        if (tokenNeedsRefresh(current)) {
            const refreshed = await refreshAccessToken({ config, token: current });
            current = { ...current, ...refreshed };
            await auth.admin.from('qbo_connections').update(refreshed).eq('id', token.id);
        }
        const [employees, vendors, customers, jobs, projects] = await Promise.all([
            query(config, current, 'select Id, DisplayName from Employee maxresults 1000'),
            query(config, current, 'select Id, DisplayName from Vendor maxresults 1000'),
            query(config, current, 'select Id, DisplayName from Customer where Job = false maxresults 1000'),
            query(config, current, 'select Id, DisplayName from Customer where Job = true maxresults 1000'),
            query(config, current, 'select Id, DisplayName from Project maxresults 1000').catch(() => ({})),
        ]);
        return json({
            configured: true,
            connected: true,
            employees: names(employees.Employee),
            vendors: names(vendors.Vendor),
            customers: names(customers.Customer),
            jobs: names(jobs.Customer),
            projects: names(projects.Project),
        });
    } catch (error) {
        return json({ configured: false, message: error?.message || NOT_CONFIGURED_MESSAGE }, 500);
    }
}
