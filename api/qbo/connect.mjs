import { CORS, json } from '../_lib/http.mjs';
import { requireAdmin } from '../_lib/qbo-admin.mjs';
import { authorizeUrl, NOT_CONFIGURED_MESSAGE, readQboConfig, signOAuthState } from '../_lib/qbo.mjs';

export function OPTIONS() { return new Response('ok', { headers: CORS }); }

export async function POST(req) {
    try {
        const auth = await requireAdmin(req);
        if (auth.response) return auth.response;
        const config = readQboConfig(process.env);
        if (!config.configured) return json({ configured: false, connected: false, message: NOT_CONFIGURED_MESSAGE });
        const state = signOAuthState({
            uid: auth.user.id,
            exp: Date.now() + 10 * 60 * 1000,
            nonce: crypto.randomUUID(),
        }, config.clientSecret);
        return json({ configured: true, url: authorizeUrl(config, state) });
    } catch (error) {
        return json({ configured: false, message: error?.message || NOT_CONFIGURED_MESSAGE }, 500);
    }
}
