import { CORS, json } from '../_lib/http.mjs';
import { requireAdmin } from '../_lib/qbo-admin.mjs';
import { defaultSettings, NOT_CONFIGURED_MESSAGE, publicConnection, readQboConfig } from '../_lib/qbo.mjs';

export function OPTIONS() { return new Response('ok', { headers: CORS }); }

export async function GET(req) {
    try {
        const auth = await requireAdmin(req);
        if (auth.response) return auth.response;
        const config = readQboConfig(process.env);
        if (!config.configured) {
            return json({ configured: false, connected: false, message: NOT_CONFIGURED_MESSAGE });
        }
        const { data: connection } = await auth.admin
            .from('qbo_connections')
            .select('realm_id, env, connected_at')
            .order('connected_at', { ascending: false })
            .limit(1)
            .maybeSingle();
        const { data: settings } = await auth.admin.from('qbo_settings').select('payroll_target, billable, job_mapping').eq('id', 1).maybeSingle();
        const { data: talent } = await auth.admin.from('shop_talent').select('id, name').eq('active', true).order('name');
        const { data: projects } = await auth.admin.from('projects').select('id, name').order('name');
        const { data: talentLinks } = await auth.admin.from('qbo_talent_links').select('talent_id, qbo_id, qbo_kind, display_name');
        const { data: projectLinks } = await auth.admin.from('qbo_project_links').select('project_id, qbo_id, display_name');
        const { data: runs } = await auth.admin.from('qbo_sync_runs').select('finished_at, source, status, synced_count, skipped_count, error_count, results').order('started_at', { ascending: false }).limit(1);
        const linkByTalent = new Map((talentLinks || []).map((row) => [String(row.talent_id), row]));
        const linkByProject = new Map((projectLinks || []).map((row) => [String(row.project_id), row]));
        return json({
            configured: true,
            ...publicConnection(connection),
            settings: defaultSettings(settings),
            talent: (talent || []).map((person) => ({
                id: person.id,
                name: person.name,
                qbo_id: linkByTalent.get(String(person.id))?.qbo_id || '',
                qbo_kind: linkByTalent.get(String(person.id))?.qbo_kind || '',
                qbo_name: linkByTalent.get(String(person.id))?.display_name || '',
            })),
            projects: (projects || []).map((project) => ({
                id: project.id,
                name: project.name,
                qbo_id: linkByProject.get(String(project.id))?.qbo_id || '',
                qbo_name: linkByProject.get(String(project.id))?.display_name || '',
            })),
            last_run: runs?.[0] || null,
        });
    } catch (error) {
        return json({ configured: false, connected: false, message: error?.message || NOT_CONFIGURED_MESSAGE }, 500);
    }
}
