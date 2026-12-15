import { createClient } from '@supabase/supabase-js';
import { env } from '../env.mjs';
import { json } from '../http.mjs';
import { runShopBriefing } from '../shop-briefing-run.mjs';

export default async function handler(req) {
    const header = req.headers.get('Authorization') || '';
    const userClient = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
        global: { headers: { Authorization: header } },
        auth: { persistSession: false },
    });
    const { data: ops, error: opsError } = await userClient.rpc('is_ops');
    if (opsError || ops !== true) return json({ error: 'Forbidden' }, 403);

    const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
        auth: { persistSession: false },
    });
    try {
        const result = await runShopBriefing(admin);
        return json(result);
    } catch (error) {
        return json({ error: error?.message || 'Shop briefing failed' }, 500);
    }
}
