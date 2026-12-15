export function pushConfig(env = {}) {
    const publicKey = String(env.VAPID_PUBLIC_KEY || '').trim();
    const privateKey = String(env.VAPID_PRIVATE_KEY || '').trim();
    if (!publicKey || !privateKey) {
        return { enabled: false, publicKey: null, subject: null };
    }
    const subject = String(env.VAPID_SUBJECT || '').trim() || 'mailto:ops@tenworks.example';
    return { enabled: true, publicKey, privateKey, subject };
}

export function isAdminOrOps(user) {
    const meta = user?.app_metadata || {};
    if (meta.is_admin === true) return true;
    const role = String(meta.role || '');
    return role === 'admin' || role === 'ops';
}

export function sameOriginNotificationPath(url) {
    const value = String(url ?? '');
    if (!value.startsWith('/') || value.startsWith('//')) return null;
    if (/[\s\\]/.test(value) || value.includes('://')) return null;
    return value;
}

export function notificationForRequest(event, request) {
    const hours = Number(request?.requested_hours);
    const asked = Number.isFinite(hours) ? `${hours}h` : 'more time';
    if (event === 'created') {
        const why = String(request?.reason || '').replace(/\s+/g, ' ').trim().slice(0, 120);
        return {
            title: 'More time requested',
            body: why ? `Asked for ${asked}. ${why}` : `Asked for ${asked}.`,
            url: '/shop.html',
        };
    }
    if (event === 'reviewed' && request?.status === 'approved') {
        const approved = Number(request.approved_hours);
        const added = Number.isFinite(approved) ? `${approved}h` : asked;
        return {
            title: 'Time request approved',
            body: `${added} was added to the assignment.`,
            url: '/mobile.html',
        };
    }
    if (event === 'reviewed' && request?.status === 'denied') {
        return {
            title: 'Time request denied',
            body: 'Your request for more time was denied.',
            url: '/mobile.html',
        };
    }
    return null;
}

export function inviteRedirect(env = {}) {
    const explicit = String(env.SITE_URL || '').trim();
    if (explicit) return `${explicit.replace(/\/$/, '')}/`;
    const prod = String(env.VERCEL_PROJECT_PRODUCTION_URL || '').trim();
    if (prod) return `https://${prod.replace(/^https?:\/\//, '').replace(/\/$/, '')}/`;
    return 'https://tenworks.vercel.app/';
}
