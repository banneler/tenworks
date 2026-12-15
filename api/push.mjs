// Web push for time-extension requests.
// No-ops when VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are unset.
// Title, body, and url are built here from the stored request. The caller
// sends only a request id and an event type.
// Uses the service role key the other admin routes already use. No new key.
import { createClient } from '@supabase/supabase-js';
import { CORS, json } from './_lib/http.mjs';
import { requireUser } from './_lib/auth.mjs';
import { isAdminOrOps, notificationForRequest, pushConfig, sameOriginNotificationPath } from './_lib/push-config.mjs';

export function OPTIONS() { return new Response('ok', { headers: CORS }); }

export function GET() {
    const config = pushConfig(process.env);
    return json({ enabled: config.enabled, publicKey: config.enabled ? config.publicKey : null });
}

export async function POST(req) {
    const config = pushConfig(process.env);
    if (!config.enabled) return json({ ok: true, skipped: true, reason: 'vapid_unset' });

    const auth = await requireUser(req);
    if (auth.response) return auth.response;
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
        return json({ ok: true, skipped: true, reason: 'push_unconfigured' });
    }

    let body;
    try { body = await req.json(); } catch { return json({ error: 'Invalid JSON body' }, 400); }
    if (body.event !== 'created' && body.event !== 'reviewed') return json({ error: 'Unknown event' }, 400);
    if (!body.request_id) return json({ error: 'request_id is required' }, 400);

    const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const { data: request, error: requestError } = await admin
        .from('time_extension_requests')
        .select('id, requested_by, status, requested_hours, approved_hours, reason')
        .eq('id', body.request_id)
        .maybeSingle();
    if (requestError) return json({ ok: true, skipped: true, reason: 'request_lookup_failed' });
    if (!request) return json({ error: 'Request was not found' }, 404);

    let userIds = [];
    if (body.event === 'created') {
        if (request.requested_by !== auth.user.id) return json({ error: 'Forbidden' }, 403);
        userIds = await adminUserIds(admin);
    } else {
        if (!isAdminOrOps(auth.user)) return json({ error: 'Forbidden' }, 403);
        if (request.status !== 'approved' && request.status !== 'denied') {
            return json({ ok: true, skipped: true, reason: 'not_reviewed' });
        }
        if (!request.requested_by) return json({ ok: true, skipped: true, reason: 'no_requester' });
        userIds = [request.requested_by];
    }

    const message = notificationForRequest(body.event, request);
    const url = sameOriginNotificationPath(message?.url);
    if (!message || !url) return json({ ok: true, skipped: true, reason: 'no_message' });
    try {
        const sent = await sendToUsers(admin, config, userIds, { title: message.title, body: message.body, url });
        return json({ ok: true, sent });
    } catch {
        return json({ ok: true, skipped: true, reason: 'send_failed' });
    }
}

async function adminUserIds(admin) {
    const ids = [];
    for (let page = 1; page <= 10; page += 1) {
        const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
        if (error) throw error;
        const users = data?.users || [];
        for (const user of users) {
            if (isAdminOrOps(user)) ids.push(user.id);
        }
        if (users.length < 200) break;
    }
    return ids;
}

async function sendToUsers(admin, config, userIds, payload) {
    if (!userIds.length) return 0;
    const { data: subs, error } = await admin.from('push_subscriptions').select('id, endpoint, p256dh, auth').in('user_id', userIds);
    if (error || !subs?.length) return 0;
    const webpush = (await import('web-push')).default;
    webpush.setVapidDetails(config.subject, config.publicKey, config.privateKey);
    let sent = 0;
    for (const sub of subs) {
        try {
            await webpush.sendNotification({
                endpoint: sub.endpoint,
                keys: { p256dh: sub.p256dh, auth: sub.auth },
            }, JSON.stringify(payload));
            sent += 1;
        } catch (err) {
            if (err?.statusCode === 404 || err?.statusCode === 410) {
                await admin.from('push_subscriptions').delete().eq('id', sub.id);
            }
        }
    }
    return sent;
}
