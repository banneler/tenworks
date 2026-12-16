import { CORS, json } from '../_lib/http.mjs';
import { env } from '../_lib/env.mjs';
import { cronAuthorized } from '../_lib/cron-auth.mjs';
import { requireAdmin, serviceClient } from '../_lib/qbo-admin.mjs';
import { defaultSettings, NOT_CONFIGURED_MESSAGE, readQboConfig, summarizeResults } from '../_lib/qbo.mjs';
import { runQboSync } from '../_lib/qbo-run.mjs';

export const config = { maxDuration: 60 };
export function OPTIONS() { return new Response('ok', { headers: CORS }); }

async function execute(admin, source, startedBy) {
    const qbo = readQboConfig(process.env);
    if (!qbo.configured) return json({ configured: false, connected: false, message: NOT_CONFIGURED_MESSAGE });
    const { data: token } = await admin.from('qbo_connections').select('*').order('connected_at', { ascending: false }).limit(1).maybeSingle();
    if (!token) return json({ configured: true, connected: false, message: 'QuickBooks not connected' });
    const [{ data: settings }, { data: entries }, { data: talentMaps }, { data: projectMaps }] = await Promise.all([
        admin.from('qbo_settings').select('payroll_target, billable, job_mapping').eq('id', 1).maybeSingle(),
        admin.from('time_entries').select('id, talent_id, project_id, work_date, hours, notes, status, qbo_time_activity_id').eq('status', 'approved').is('qbo_time_activity_id', null),
        admin.from('qbo_talent_links').select('talent_id, qbo_id, qbo_kind'),
        admin.from('qbo_project_links').select('project_id, qbo_id'),
    ]);
    const outcome = await runQboSync({
        config: qbo,
        token,
        entries: entries || [],
        settings: defaultSettings(settings),
        talentMaps: talentMaps || [],
        projectMaps: projectMaps || [],
    });
    if (outcome.refreshed) {
        await admin.from('qbo_connections').update(outcome.refreshed).eq('id', token.id);
    }
    const summary = summarizeResults(outcome.results || []);
    const syncedAt = new Date().toISOString();
    for (const row of summary.results) {
        if (row.result !== 'synced' || !row.qbo_time_activity_id) continue;
        await admin.from('time_entries').update({
            qbo_time_activity_id: row.qbo_time_activity_id,
            qbo_synced_at: syncedAt,
        }).eq('id', row.time_entry_id).is('qbo_time_activity_id', null);
    }
    await admin.from('qbo_sync_runs').insert({
        source,
        started_by: startedBy,
        finished_at: syncedAt,
        status: summary.error_count > 0 ? 'error' : 'ok',
        synced_count: summary.synced_count,
        skipped_count: summary.skipped_count,
        error_count: summary.error_count,
        results: summary.results,
    });
    return json({ configured: true, connected: true, ...summary });
}

export async function GET(req) {
    try {
        if (!cronAuthorized(req.headers.get('authorization'), env('CRON_SECRET') || '')) return json({ error: 'Unauthorized' }, 401);
        const admin = serviceClient();
        if (!admin) return json({ error: 'Server misconfigured' }, 500);
        return await execute(admin, 'cron', null);
    } catch (error) {
        return json({ configured: false, message: error?.message || NOT_CONFIGURED_MESSAGE }, 500);
    }
}

export async function POST(req) {
    try {
        const auth = await requireAdmin(req);
        if (auth.response) return auth.response;
        return await execute(auth.admin, 'manual', auth.user.id);
    } catch (error) {
        return json({ configured: false, message: error?.message || NOT_CONFIGURED_MESSAGE }, 500);
    }
}
