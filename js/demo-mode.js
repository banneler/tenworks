/** Demo calendar/email. Identity comes from the signed-in session, not a secret. */

export const DEMO_FULL_NAME = 'Bryan Anneler';
export const DEMO_USER_ID = '0d7fbfd9-1a54-4805-a390-dc4596508760';
export const DEMO_EMAIL = 'zz-demo+20261215@constellation-crm.com';
export const DEMO_CONNECTED_LABEL = 'Connected: Google (bryan@tenworks demo)';
export const DEMO_OFF_TOAST = 'Demo mode: sending is off';

export function demoFlagFromSearch(search) {
    const params = new URLSearchParams(typeof search === 'string' ? search : '');
    return params.get('demo') === '1';
}

export function sessionFullName(user) {
    const meta = user?.user_metadata || {};
    return String(meta.full_name || meta.fullName || meta.name || '').replace(/\s+/g, ' ').trim();
}

/** Former ZZ Demo login. Name alone is not unique, so the session id or email decides. */
export function isDemoAccount(user) {
    if (!user) return false;
    if (user.id === DEMO_USER_ID) return true;
    const email = String(user.email || '').trim().toLowerCase();
    if (email && email === DEMO_EMAIL) return true;
    return sessionFullName(user) === DEMO_FULL_NAME && email.includes('zz-demo');
}

export function isDemoMode({ user, search } = {}) {
    if (demoFlagFromSearch(search)) return true;
    return isDemoAccount(user);
}

export function currentSearch() {
    try {
        return window.location.search || '';
    } catch {
        return '';
    }
}

export function applyDemoChrome(user) {
    if (typeof document === 'undefined') return;
    const on = isDemoMode({ user, search: currentSearch() });
    document.body.classList.toggle('demo-mode', on);
    document.querySelectorAll('[data-demo-nav]').forEach((el) => {
        el.classList.toggle('hidden', !on);
    });
}

export function demoIntegrationState() {
    return {
        demo: true,
        orgEnabled: true,
        connected: true,
        provider: 'google',
        email: 'bryan@tenworks demo',
        status: 'connected',
        nylasConfigured: false,
        schemaReady: true,
    };
}
