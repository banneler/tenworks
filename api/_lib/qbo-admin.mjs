import { createClient } from '@supabase/supabase-js';
import { json } from './http.mjs';
import { requireUser } from './auth.mjs';
import { readQboConfig } from './qbo.mjs';

export function serviceClient() {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
    return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
        auth: { persistSession: false },
    });
}

export async function requireAdmin(req) {
    const auth = await requireUser(req);
    if (auth.response) return auth;
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) {
        return { response: json({ error: 'Server misconfigured' }, 500) };
    }
    const userClient = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, {
        global: { headers: { Authorization: `Bearer ${auth.token}` } },
        auth: { persistSession: false },
    });
    const { data, error } = await userClient.rpc('is_admin');
    if (error || data !== true) return { response: json({ error: 'Forbidden' }, 403) };
    const admin = serviceClient();
    if (!admin) return { response: json({ error: 'Server misconfigured' }, 500) };
    return { user: auth.user, token: auth.token, admin };
}

export function qboReady() {
    return readQboConfig(process.env);
}
