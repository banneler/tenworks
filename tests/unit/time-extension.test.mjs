import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { inviteRedirect, isAdminOrOps, notificationForRequest, pushConfig, sameOriginNotificationPath } from '../../api/_lib/push-config.mjs';
import {
    addDays,
    crewMobileRole,
    extraDaysForHours,
    latestRequestForAssignment,
    needsMoreTime,
    pendingCount,
    pushedPastEndDate,
    requestContextLabel,
    requestStatusLabel,
    talentLoginStatus,
    validateTimeRequest,
} from '../../js/time-extension.js';

const migration = readFileSync(new URL('../../supabase/migrations/20261216001000_time_extension_requests.sql', import.meta.url), 'utf8');
const serviceWorker = readFileSync(new URL('../../sw.js', import.meta.url), 'utf8');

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
        assert.deepEqual(crewMobileRole(null), { linked: false, isLeader: false, unlinkedMessage: true });
        assert.deepEqual(crewMobileRole({ is_leader: false }), { linked: true, isLeader: false, unlinkedMessage: false });
        assert.deepEqual(crewMobileRole({ is_leader: true }), { linked: true, isLeader: true, unlinkedMessage: false });
        assert.deepEqual(crewMobileRole(null, { isAdmin: true }), { linked: false, isLeader: true, unlinkedMessage: false });
        assert.deepEqual(crewMobileRole(null, { isOps: true }), { linked: false, isLeader: true, unlinkedMessage: false });
    });

    it('labels a request with crew, task, project number, and hours', () => {
        const label = requestContextLabel({
            request: { requested_hours: 4 },
            talent: { name: 'Ada' },
            task: { name: 'Rail' },
            project: { id: 18, name: 'Hutton' },
        });
        assert.equal(label.crew, 'Ada');
        assert.equal(label.taskName, 'Rail');
        assert.equal(label.projectLabel, '#18 Hutton');
        assert.equal(label.hours, 4);
        assert.equal(talentLoginStatus({ auth_user_id: null }), 'Not linked');
        assert.equal(talentLoginStatus({ auth_user_id: 'u1' }, { last_login: null }), 'Invited');
        assert.equal(talentLoginStatus({ auth_user_id: 'u1' }, { last_login: '2026-12-01' }), 'Linked');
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
        assert.match(migration, /You can only request time for your own assignment/);
        assert.match(migration, /new\.task_id := assignment\.task_id/);
        assert.match(migration, /new\.project_id := assignment\.project_id/);
        assert.match(migration, /new\.assigned_hours := coalesce\(assignment\.hours, assignment\.estimated_hours\)/);
        assert.match(migration, /You can only cancel your own pending request/);
        assert.match(migration, /to_jsonb\(new\) - 'status'/);
        assert.match(migration, /A cancel can change only the status/);
        assert.match(migration, /Approve and deny go through review/);
        assert.match(migration, /set_config\('tenworks\.time_review', '1', true\)/);
        assert.match(migration, /current_setting\('tenworks\.time_review', true\) = '1'/);
        assert.match(migration, /create or replace function public\.review_time_extension/);
        assert.match(migration, /insert into public\.project_change_orders[\s\S]*'draft'/);
        assert.match(migration, /field_changed/);
        assert.match(migration, /'end_date'/);
        assert.match(migration, /leader\.is_leader/);
    });

    it('requires a cause on approve, including when the cause is null', () => {
        const followUp = readFileSync(new URL('../../supabase/migrations/20261216002000_time_extension_cause_required.sql', import.meta.url), 'utf8');
        assert.match(followUp, /if p_cause is null or p_cause not in \('internal','external'\) then/);
        assert.match(followUp, /security definer/);
        assert.match(followUp, /set search_path = public/);
        assert.match(followUp, /grant execute on function public\.review_time_extension\(uuid, text, text, text, numeric, boolean\) to authenticated/);
        assert.doesNotMatch(migration, /p_cause is null or p_cause not in/);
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

    it('builds the notice from the stored request and keeps the link on this site', () => {
        const created = notificationForRequest('created', { requested_hours: 3, reason: 'Weld ran long', status: 'pending' });
        assert.equal(created.title, 'More time requested');
        assert.match(created.body, /3h/);
        assert.equal(created.url, '/shop.html');
        const approved = notificationForRequest('reviewed', { status: 'approved', approved_hours: 2, requested_hours: 3 });
        assert.equal(approved.title, 'Time request approved');
        assert.match(approved.body, /2h/);
        assert.equal(approved.url, '/mobile.html');
        assert.equal(notificationForRequest('reviewed', { status: 'pending' }), null);
        assert.equal(sameOriginNotificationPath('/shop.html'), '/shop.html');
        assert.equal(sameOriginNotificationPath('//evil.example'), null);
        assert.equal(sameOriginNotificationPath('https://evil.example'), null);
        assert.equal(sameOriginNotificationPath('shop.html'), null);
        assert.equal(inviteRedirect({}), 'https://tenworks.vercel.app/');
        assert.equal(inviteRedirect({ SITE_URL: 'https://shop.example/app/' }), 'https://shop.example/app/');
        assert.match(serviceWorker, /parsed\.origin !== self\.location\.origin/);
        assert.match(serviceWorker, /url\.startsWith\('\/\/'\)/);
    });
});
