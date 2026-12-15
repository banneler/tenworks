/** Server-side twin of js/demo-mode.js. No Nylas imports. */

export const DEMO_FULL_NAME = 'Bryan Anneler';

export function isDemoAccount(user) {
    const meta = user?.user_metadata || {};
    const name = String(meta.full_name || meta.fullName || meta.name || '').replace(/\s+/g, ' ').trim();
    return name === DEMO_FULL_NAME;
}
