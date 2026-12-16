import { exchangeAuthCode, readOAuthState, readQboConfig } from '../_lib/qbo.mjs';
import { serviceClient } from '../_lib/qbo-admin.mjs';

function back(config, query) {
    const target = new URL(config?.redirectUri || 'https://tenworks.vercel.app/shop-settings.html');
    target.pathname = '/shop-settings.html';
    target.search = query;
    return Response.redirect(target.toString(), 302);
}

export async function GET(req) {
    const url = new URL(req.url);
    const config = readQboConfig(process.env);
    if (!config.configured) return back(config, '?qbo=not-configured');
    const code = url.searchParams.get('code');
    const realmId = url.searchParams.get('realmId');
    const state = readOAuthState(url.searchParams.get('state'), config.clientSecret);
    if (!code || !realmId || !state) return back(config, '?qbo=error');
    try {
        const admin = serviceClient();
        if (!admin) return back(config, '?qbo=error');
        const tokens = await exchangeAuthCode({ config, code });
        await admin.from('qbo_connections').delete().neq('realm_id', realmId);
        const { error } = await admin.from('qbo_connections').upsert({
            realm_id: realmId,
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token,
            access_expires_at: tokens.access_expires_at,
            refresh_expires_at: tokens.refresh_expires_at,
            env: config.env,
            connected_by: state.uid,
            connected_at: new Date().toISOString(),
        }, { onConflict: 'realm_id' });
        if (error) return back(config, '?qbo=error');
        return back(config, '?qbo=connected');
    } catch {
        return back(config, '?qbo=error');
    }
}
