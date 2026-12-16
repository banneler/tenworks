import { CORS, json } from '../_lib/http.mjs';
import { requireAdmin } from '../_lib/qbo-admin.mjs';
import { NOT_CONFIGURED_MESSAGE, readQboConfig } from '../_lib/qbo.mjs';

export function OPTIONS() { return new Response('ok', { headers: CORS }); }

export async function POST(req) {
    try {
        const auth = await requireAdmin(req);
        if (auth.response) return auth.response;
        const config = readQboConfig(process.env);
        if (!config.configured) return json({ configured: false, connected: false, message: NOT_CONFIGURED_MESSAGE });
        const { error } = await auth.admin.from('qbo_connections').delete().not('realm_id', 'is', null);
        if (error) return json({ error: error.message }, 500);
        return json({ configured: true, connected: false });
    } catch (error) {
        return json({ configured: false, message: error?.message || NOT_CONFIGURED_MESSAGE }, 500);
    }
}
