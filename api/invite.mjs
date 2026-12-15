// Admin invite for a crew member. Uses the service role the other admin routes already use.
import { createClient } from '@supabase/supabase-js';
import { CORS, json } from './_lib/http.mjs';
import { requireUser } from './_lib/auth.mjs';
import { inviteRedirect } from './_lib/push-config.mjs';

export function OPTIONS() { return new Response('ok', { headers: CORS }); }

export async function POST(req) {
    const auth = await requireUser(req);
    if (auth.response) return auth.response;
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
        return json({ error: 'Server misconfigured' }, 500);
    }

    let body;
    try { body = await req.json(); } catch { return json({ error: 'Invalid JSON body' }, 400); }
    const email = String(body.email || '').trim().toLowerCase();
    const talentId = Number(body.talent_id);
    if (!email.includes('@') || /\s/.test(email)) return json({ error: 'Enter an email' }, 400);
    if (!Number.isFinite(talentId)) return json({ error: 'talent_id is required' }, 400);

    const userClient = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, {
        global: { headers: { Authorization: `Bearer ${auth.token}` } },
        auth: { persistSession: false },
    });
    const { data: isAdmin, error: adminError } = await userClient.rpc('is_admin');
    if (adminError || isAdmin !== true) return json({ error: 'Forbidden' }, 403);

    const { data: talent, error: talentError } = await userClient.from('shop_talent').select('id, auth_user_id').eq('id', talentId).maybeSingle();
    if (talentError) return json({ error: talentError.message }, 500);
    if (!talent) return json({ error: 'Crew member was not found' }, 404);
    if (talent.auth_user_id) return json({ error: 'This person is already linked to a login' }, 409);

    const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const { data: invited, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
        redirectTo: inviteRedirect(process.env),
    });
    if (inviteError) return json({ error: inviteError.message }, 400);
    const userId = invited?.user?.id;
    if (!userId) return json({ error: 'Invite did not return a user' }, 500);

    const { error: linkError } = await userClient.from('shop_talent').update({ auth_user_id: userId }).eq('id', talentId);
    if (linkError) return json({ error: linkError.message, user_id: userId }, 500);
    return json({ ok: true, user_id: userId, status: 'invited' });
}
