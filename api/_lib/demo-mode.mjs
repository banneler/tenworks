/** Server-side twin of js/demo-mode.js. No Nylas imports. */

export const DEMO_FULL_NAME = 'Bryan Anneler';
export const DEMO_USER_ID = '0d7fbfd9-1a54-4805-a390-dc4596508760';
export const DEMO_EMAIL = 'zz-demo+20261215@constellation-crm.com';

export function isDemoAccount(user) {
    if (!user) return false;
    if (user.id === DEMO_USER_ID) return true;
    const email = String(user.email || '').trim().toLowerCase();
    if (email && email === DEMO_EMAIL) return true;
    const meta = user.user_metadata || {};
    const name = String(meta.full_name || meta.fullName || meta.name || '').replace(/\s+/g, ' ').trim();
    return name === DEMO_FULL_NAME && email.includes('zz-demo');
}
