import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { isDemoAccount } from '../../api/_lib/demo-mode.mjs';
import { demoEvents, demoThreads } from '../../js/demo-data.js';
import { DEMO_CONNECTED_LABEL, DEMO_OFF_TOAST, isDemoAccount as isDemoAccountClient, isDemoMode } from '../../js/demo-mode.js';
import { clearIntegrationStateCache, getIntegrationState, listCalendarEvents, sendEmail } from '../../js/integrations.js';

function user(name) {
    return { id: 'user-1', email: 'person@example.com', user_metadata: { full_name: name } };
}

function demoLogin() {
    return {
        id: '0d7fbfd9-1a54-4805-a390-dc4596508760',
        email: 'zz-demo+20261215@constellation-crm.com',
        user_metadata: { full_name: 'Bryan Anneler' },
    };
}

function supabaseFor(name) {
    return {
        auth: {
            getSession: async () => ({
                data: { session: { access_token: 'test-token', user: name === 'Bryan Anneler' ? demoLogin() : user(name) } },
                error: null,
            }),
        },
        from() {
            throw new Error('supabase query should not run');
        },
    };
}

describe('demo mode gating', () => {
    const originalWindow = global.window;
    const originalFetch = global.fetch;
    const calls = [];

    afterEach(() => {
        global.window = originalWindow;
        global.fetch = originalFetch;
        globalThis.fetch = originalFetch;
        clearIntegrationStateCache();
        calls.length = 0;
    });

    it('turns on for Bryan Anneler and for ?demo=1, and leaves other users off', () => {
        const demoUser = { ...user('Bryan Anneler'), id: '0d7fbfd9-1a54-4805-a390-dc4596508760', email: 'zz-demo+20261215@constellation-crm.com' };
        assert.equal(isDemoAccountClient(demoUser), true);
        assert.equal(isDemoAccount(demoUser), true);
        assert.equal(isDemoAccountClient(user('Bryan Anneler')), false);
        assert.equal(isDemoAccountClient(user('ZZ Demo')), false);
        assert.equal(isDemoAccountClient(user('Ada Nguyen')), false);
        assert.equal(isDemoMode({ user: user('Ada Nguyen'), search: '' }), false);
        assert.equal(isDemoMode({ user: user('Ada Nguyen'), search: '?demo=1' }), true);
        assert.equal(isDemoMode({ user: demoUser, search: '' }), true);
    });

    it('serves mock integration state without calling Nylas or fetch', async () => {
        global.window = { location: { search: '' }, open() { throw new Error('mailto opened'); } };
        global.fetch = async (url) => {
            calls.push(String(url));
            return { ok: true, json: async () => ({}) };
        };
        globalThis.fetch = global.fetch;
        const state = await getIntegrationState(supabaseFor('Bryan Anneler'), { force: true });
        assert.equal(state.demo, true);
        assert.equal(state.connected, true);
        assert.equal(state.provider, 'google');
        assert.equal(`${state.provider === 'google' ? 'Connected: Google' : ''} (${state.email})`.replace('Connected: Google ', 'Connected: Google '), DEMO_CONNECTED_LABEL);
        assert.equal(DEMO_CONNECTED_LABEL, 'Connected: Google (bryan@tenworks demo)');
        const listed = await listCalendarEvents(supabaseFor('Bryan Anneler'), { start: 0, end: 9999999999 });
        assert.ok(listed.events.length >= 8 && listed.events.length <= 12);
        const notices = [];
        const sent = await sendEmail(supabaseFor('Bryan Anneler'), { to: 'a@b.c', subject: 'Hi', body: 'There' }, {
            onNotice: (msg) => notices.push(msg),
        });
        assert.equal(sent.mode, 'demo');
        assert.equal(sent.ok, false);
        assert.deepEqual(notices, [DEMO_OFF_TOAST]);
        assert.equal(calls.length, 0);
    });

    it('still calls the status endpoint for a non-demo user', async () => {
        global.window = { location: { search: '' }, open() {} };
        global.fetch = async (url) => {
            calls.push(String(url));
            return {
                ok: true,
                json: async () => ({ orgEnabled: true, connected: false, schemaReady: true }),
            };
        };
        globalThis.fetch = global.fetch;
        const state = await getIntegrationState(supabaseFor('Ada Nguyen'), { force: true });
        assert.equal(state.demo, undefined);
        assert.equal(state.connected, false);
        assert.equal(calls.length, 1);
        assert.match(calls[0], /\/api\/integrations\/status$/);
        assert.equal(calls.some((url) => url.includes('/api/integrations/nylas')), false);
    });

    it('keeps mock dates on this week and next, with an inbox of threads', () => {
        const now = new Date('2026-12-15T15:00:00');
        const events = demoEvents(now);
        const threads = demoThreads(now);
        assert.ok(events.length >= 8 && events.length <= 12);
        assert.ok(threads.length >= 8 && threads.length <= 12);
        const horizon = now.getTime() + 16 * 86400000;
        for (const ev of events) {
            assert.ok(ev.startTime * 1000 >= now.getTime() - 86400000);
            assert.ok(ev.startTime * 1000 < horizon);
            assert.ok(ev.endTime > ev.startTime);
        }
        assert.ok(events.some((ev) => ev.title.includes('ZZ Summit Atrium Stair')));
        assert.equal(threads.filter((thread) => thread.unread).length >= 2, true);
    });
});
