import { CORS, json } from '../_lib/http.mjs';
import { requireAdmin } from '../_lib/qbo-admin.mjs';
import { NOT_CONFIGURED_MESSAGE, readQboConfig, validateSettings } from '../_lib/qbo.mjs';

export function OPTIONS() { return new Response('ok', { headers: CORS }); }

export async function POST(req) {
    try {
        const auth = await requireAdmin(req);
        if (auth.response) return auth.response;
        const config = readQboConfig(process.env);
        if (!config.configured) return json({ configured: false, message: NOT_CONFIGURED_MESSAGE });
        let body = {};
        try { body = await req.json(); } catch { return json({ error: 'Invalid JSON body' }, 400); }
        const parsed = validateSettings(body);
        if (parsed.error) return json({ error: parsed.error }, 400);
        const { error } = await auth.admin.from('qbo_settings').upsert({
            id: 1,
            ...parsed.settings,
            updated_by: auth.user.id,
            updated_at: new Date().toISOString(),
        });
        if (error) return json({ error: error.message }, 500);
        return json({ configured: true, settings: parsed.settings });
    } catch (error) {
        return json({ configured: false, message: error?.message || NOT_CONFIGURED_MESSAGE }, 500);
    }
}
