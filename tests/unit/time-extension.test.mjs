import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { isAdminOrOps, pushConfig } from '../../api/_lib/push-config.mjs';
import {
    addDays,
    crewMobileRole,
    extraDaysForHours,
    latestRequestForAssignment,
    needsMoreTime,
    pendingCount,
    pushedPastEndDate,
    requestStatusLabel,
    validateTimeRequest,
} from '../../js/time-extension.js';

const migration = readFileSync(new URL('../../supabase/migrations/20261216001000_time_extension_requests.sql', import.meta.url), 'utf8');

describe('need more time rules', () => {
    it('highlights a task at 80 percent of the assigned hours', () => {
        assert.equal(needsMoreTime(8, 10), true);
        assert.equal(needsMoreTime(7.9, 10), false);
        assert.equal(needsMoreTime(0, 0), false);
    });

    it('requires hours, a known category, and a reason', () => {
        assert.match(validateTimeRequest({ requestedHours: 0, reasonCategory: 'ran_long', reason: 'long day' }), /greater than zero/);
        assert.match(validateTimeRequest({ requestedHours: 2, reasonCategory: 'nope', reason: 'long day' }), /category/);
        assert.equal(validateTimeRequest({ requestedHours: 2, reasonCategory: 'rework', reason: 'Had to rebuild the rail' }), '');
    });

    it('derives the mobile role from the crew link', () => {
        assert.deepEqual(crewMobileRole(null), { linked: false, isLeader: false });
        assert.deepEqual(crewMobileRole({ is_leader: false }), { linked: true, isLeader: false });
        assert.deepEqual(crewMobileRole({ is_leader: true }), { linked: true, isLeader: true });
    });

    it('records a date slip only when the assignment is already on the end date', () => {
        assert.equal(pushedPastEndDate({ assignedDate: '2026-12-15', endDate: '2026-12-16' }), false);
        assert.equal(pushedPastEndDate({ assignedDate: '2026-12-16', endDate: '2026-12-16' }), true);
        assert.equal(extraDaysForHours(8), 1);
        assert.equal(extraDaysForHours(9), 2);
        assert.equal(addDays('2026-12-16', 2), '2026-12-18');
    });

    it('keeps the newest request for an assignment and counts pending', () => {
        const rows = [
            { assignment_id: 4, status: 'denied', created_at: '2026-12-01' },
            { assignment_id: 4, status: 'pending', created_at: '2026-12-02', requested_hours: 3 },
            { assignment_id: 9, status: 'approved', created_at: '2026-12-02', approved_hours: 2 },
        ];
        assert.equal(latestRequestForAssignment(rows, 4).status, 'pending');
        assert.equal(requestStatusLabel(rows[1]), 'Pending · 3h');
        assert.equal(requestStatusLabel(rows[2]), 'Approved · 2h');
        assert.equal(pendingCount(rows), 1);
    });
});

describe('time extension migration', () => {
    it('does not grant the new tables to anon', () => {
        assert.match(migration, /EXCEPTION: no grant to anon/);
        assert.match(migration, /revoke all on table public\.time_extension_requests from public, anon/);
        assert.match(migration, /revoke all on table public\.push_subscriptions from public, anon/);
        assert.doesNotMatch(migration, /grant .+ to anon/i);
        assert.match(migration, /grant select, insert, update, delete on table public\.time_extension_requests to authenticated/);
        assert.match(migration, /grant all on table public\.time_extension_requests to service_role/);
    });

    it('links a crew login, guards review fields, and approves through one function', () => {
        assert.match(migration, /add column if not exists is_leader boolean not null default false/);
        assert.match(migration, /shop_talent_auth_user_id_key/);
        assert.match(migration, /admin_link_crew_by_email/);
        assert.match(migration, /Only an admin can link a crew login/);
        assert.match(migration, /You can only cancel your own pending request/);
        assert.match(migration, /create or replace function public\.review_time_extension/);
        assert.match(migration, /insert into public\.project_change_orders[\s\S]*'draft'/);
        assert.match(migration, /field_changed/);
        assert.match(migration, /'end_date'/);
        assert.match(migration, /leader\.is_leader/);
    });
});

describe('push config', () => {
    it('stays off until both VAPID keys are set', () => {
        assert.equal(pushConfig({}).enabled, false);
        assert.equal(pushConfig({ VAPID_PUBLIC_KEY: 'pub' }).enabled, false);
        const ready = pushConfig({ VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', VAPID_SUBJECT: 'mailto:shop@tenworks.example' });
        assert.equal(ready.enabled, true);
        assert.equal(ready.publicKey, 'pub');
        assert.equal(ready.subject, 'mailto:shop@tenworks.example');
        assert.equal(isAdminOrOps({ app_metadata: { role: 'ops' } }), true);
        assert.equal(isAdminOrOps({ app_metadata: { role: 'crew' } }), false);
    });
});
