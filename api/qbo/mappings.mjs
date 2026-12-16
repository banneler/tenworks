import { CORS, json } from '../_lib/http.mjs';
import { requireAdmin } from '../_lib/qbo-admin.mjs';
import { NOT_CONFIGURED_MESSAGE, readQboConfig } from '../_lib/qbo.mjs';

export function OPTIONS() { return new Response('ok', { headers: CORS }); }

export async function POST(req) {
    try {
        const auth = await requireAdmin(req);
        if (auth.response) return auth.response;
        const config = readQboConfig(process.env);
        if (!config.configured) return json({ configured: false, message: NOT_CONFIGURED_MESSAGE });
        let body = {};
        try { body = await req.json(); } catch { return json({ error: 'Invalid JSON body' }, 400); }
        const { data: settings } = await auth.admin.from('qbo_settings').select('payroll_target').eq('id', 1).maybeSingle();
        const kind = settings?.payroll_target === 'vendor' ? 'vendor' : 'employee';
        for (const row of body.talent || []) {
            if (!row?.qbo_id) {
                await auth.admin.from('qbo_talent_links').delete().eq('talent_id', row.id);
                continue;
            }
            const { error } = await auth.admin.from('qbo_talent_links').upsert({
                talent_id: row.id,
                qbo_id: String(row.qbo_id),
                qbo_kind: kind,
                display_name: row.qbo_name || null,
            });
            if (error) return json({ error: error.message }, 500);
        }
        for (const row of body.projects || []) {
            if (!row?.qbo_id) {
                await auth.admin.from('qbo_project_links').delete().eq('project_id', row.id);
                continue;
            }
            const { error } = await auth.admin.from('qbo_project_links').upsert({
                project_id: row.id,
                qbo_id: String(row.qbo_id),
                display_name: row.qbo_name || null,
            });
            if (error) return json({ error: error.message }, 500);
        }
        return json({ configured: true, saved: true });
    } catch (error) {
        return json({ configured: false, message: error?.message || NOT_CONFIGURED_MESSAGE }, 500);
    }
}
