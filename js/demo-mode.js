/** Demo calendar/email. Identity comes from the signed-in session, not a secret. */

export const DEMO_USER_ID = '0d7fbfd9-1a54-4805-a390-dc4596508760';
export const DEMO_CONNECTED_LABEL = 'Connected: Google (bryan@tenworks demo)';
export const DEMO_OFF_TOAST = 'Demo mode: sending is off';

export function demoFlagFromSearch(search) {
    const params = new URLSearchParams(typeof search === 'string' ? search : '');
    return params.get('demo') === '1';
}

/** Former ZZ Demo login, by session user id only. */
export function isDemoAccount(user) {
    return user?.id === DEMO_USER_ID;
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
