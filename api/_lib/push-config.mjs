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
