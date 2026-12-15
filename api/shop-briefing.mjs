// Morning shop briefing. Vercel Cron calls GET /api/shop-briefing at 12:00 UTC
// with Authorization: Bearer $CRON_SECRET. Gemini is optional; the rules still save.
import { createClient } from '@supabase/supabase-js';
import { CORS, json } from './_lib/http.mjs';
import { env } from './_lib/env.mjs';
import { cronAuthorized } from './_lib/cron-auth.mjs';
import { runShopBriefing } from './_lib/shop-briefing-run.mjs';

export const config = { maxDuration: 60 };

export function OPTIONS() { return new Response('ok', { headers: CORS }); }

export async function GET(req) {
    if (!cronAuthorized(req.headers.get('authorization'), env('CRON_SECRET') || '')) return json({ error: 'Unauthorized' }, 401);
    if (!env('SUPABASE_URL') || !env('SUPABASE_SERVICE_ROLE_KEY')) {
        return json({ error: 'Server misconfigured' }, 500);
    }
    const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
        auth: { persistSession: false },
    });
    try {
        const result = await runShopBriefing(admin);
        return json({ ok: true, ...result });
    } catch (error) {
        return json({ error: error?.message || 'Shop briefing failed' }, 500);
    }
}
