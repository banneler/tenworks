import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { runQboSync } from '../../api/_lib/qbo-run.mjs';
import {
    buildTimeActivity,
    nextTokenFromRefresh,
    NOT_CONFIGURED_MESSAGE,
    planSync,
    readOAuthState,
    readQboConfig,
    selectBatch,
    signOAuthState,
    tokenNeedsRefresh,
} from '../../api/_lib/qbo.mjs';

const migration = readFileSync(new URL('../../supabase/migrations/20261216050000_qbo_time_sync.sql', import.meta.url), 'utf8');
const vercel = readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8');
const now = Date.parse('2026-12-16T13:00:00.000Z');

function mockFetch(handlers) {
    const calls = [];
    const fetchImpl = async (url, options = {}) => {
        const href = String(url);
        const method = options.method || 'GET';
        calls.push({ href, method, body: options.body });
        const handler = handlers.find((item) => href.includes(item.match) && (!item.method || item.method === method));
        return {
            ok: handler?.ok !== false,
            status: handler?.status || 200,
            json: async () => handler?.json || {},
        };
    };
    return { fetchImpl, calls };
}

const approved = {
    id: 'entry-1',
    talent_id: 4,
    project_id: 8,
    work_date: '2026-12-16',
    hours: 2.5,
    notes: 'Weld frame',
    status: 'approved',
    qbo_time_activity_id: null,
};

describe('qbo config and tokens', () => {
    it('stays not configured when any credential is missing', () => {
        const config = readQboConfig({ QBO_CLIENT_ID: 'id' });
        assert.equal(config.configured, false);
        assert.equal(config.message, NOT_CONFIGURED_MESSAGE);
    });

    it('refreshes an expired access token from a sandbox-shaped response', () => {
        const current = { refresh_token: 'old-refresh', access_expires_at: '2026-12-16T12:00:00.000Z' };
        assert.equal(tokenNeedsRefresh(current, now), true);
        const next = nextTokenFromRefresh(current, {
            access_token: 'new-access',
            refresh_token: 'new-refresh',
            expires_in: 3600,
            x_refresh_token_expires_in: 8726400,
            token_type: 'bearer',
        }, now);
        assert.equal(next.access_token, 'new-access');
        assert.equal(next.refresh_token, 'new-refresh');
        assert.equal(next.access_expires_at, '2026-12-16T14:00:00.000Z');
        const state = signOAuthState({ uid: 'user-1', exp: now + 1000 }, 'secret');
        assert.equal(readOAuthState(state, 'secret', now).uid, 'user-1');
        assert.equal(readOAuthState(`${state}x`, 'secret', now), null);
    });
});

describe('qbo batch', () => {
    const settings = { payroll_target: 'employee', billable: false, job_mapping: 'customer_only' };
    const maps = {
        talentMaps: [{ talent_id: 4, qbo_id: '55', qbo_kind: 'employee' }],
        projectMaps: [{ project_id: 8, qbo_id: '77' }],
    };

    it('selects approved unsynced rows only', () => {
        const rows = selectBatch([
            approved,
            { ...approved, id: 'synced', qbo_time_activity_id: '9' },
            { ...approved, id: 'open', status: 'submitted' },
            { ...approved, id: 'rejected', status: 'rejected' },
        ]);
        assert.deepEqual(rows.map((row) => row.id), ['entry-1']);
    });

    it('skips unmapped people and projects instead of guessing', () => {
        const missingPerson = planSync([approved], { settings, talentMaps: [], projectMaps: maps.projectMaps });
        assert.equal(missingPerson[0].action, 'skip');
        assert.equal(missingPerson[0].reason, 'unmapped talent');
        const missingJob = planSync([approved], { settings, talentMaps: maps.talentMaps, projectMaps: [] });
        assert.equal(missingJob[0].reason, 'unmapped project');
    });

    it('builds employee, vendor, customer, job, and project payloads', () => {
        const employee = buildTimeActivity(approved, { settings, workerId: '55', jobId: '77' });
        assert.equal(employee.NameOf, 'Employee');
        assert.deepEqual(employee.EmployeeRef, { value: '55' });
        assert.deepEqual(employee.CustomerRef, { value: '77' });
        assert.equal(employee.BillableStatus, 'NotBillable');
        assert.equal(employee.Hours, 2);
        assert.equal(employee.Minutes, 30);
        assert.match(employee.Description, /tenworks:entry-1/);
        const vendor = buildTimeActivity(approved, {
            settings: { payroll_target: 'vendor', billable: true, job_mapping: 'customer_job' },
            workerId: '8',
            jobId: '9',
        });
        assert.equal(vendor.NameOf, 'Vendor');
        assert.deepEqual(vendor.VendorRef, { value: '8' });
        assert.equal(vendor.BillableStatus, 'Billable');
        assert.equal(vendor.ProjectRef, undefined);
        const project = buildTimeActivity(approved, {
            settings: { payroll_target: 'employee', billable: false, job_mapping: 'qbo_projects' },
            workerId: '55',
            jobId: '100',
        });
        assert.deepEqual(project.ProjectRef, { value: '100' });
        assert.equal(project.CustomerRef, undefined);
    });

    it('links an activity that already exists and creates one that does not', async () => {
        const config = readQboConfig({
            QBO_CLIENT_ID: 'id',
            QBO_CLIENT_SECRET: 'secret',
            QBO_ENV: 'sandbox',
            QBO_REDIRECT_URI: 'https://tenworks.example/api/qbo/callback',
        });
        const token = { realm_id: '123', access_token: 'access', refresh_token: 'refresh', access_expires_at: '2026-12-16T18:00:00.000Z' };
        const first = mockFetch([
            { match: '/query', json: { QueryResponse: {} } },
            { match: '/timeactivity', method: 'POST', json: { TimeActivity: { Id: '400' } } },
        ]);
        const created = await runQboSync({
            config, token, entries: [approved], settings, ...maps, fetchImpl: first.fetchImpl, now,
        });
        assert.equal(created.results[0].result, 'synced');
        assert.equal(created.results[0].qbo_time_activity_id, '400');
        assert.equal(first.calls.filter((call) => call.method === 'POST' && call.href.includes('/timeactivity')).length, 1);

        const second = mockFetch([
            { match: '/query', json: { QueryResponse: { TimeActivity: [{ Id: '400' }] } } },
        ]);
        const linked = await runQboSync({
            config, token, entries: [approved], settings, ...maps, fetchImpl: second.fetchImpl, now,
        });
        assert.equal(linked.results[0].qbo_time_activity_id, '400');
        assert.equal(second.calls.some((call) => call.method === 'POST'), false);

        const already = await runQboSync({
            config,
            token,
            entries: [{ ...approved, qbo_time_activity_id: '400' }],
            settings,
            ...maps,
            fetchImpl: second.fetchImpl,
            now,
        });
        assert.equal(already.results.length, 0);
    });

    it('does not call QuickBooks when the app is not configured', async () => {
        const { fetchImpl, calls } = mockFetch([]);
        const result = await runQboSync({
            config: { configured: false },
            token: null,
            entries: [approved],
            fetchImpl,
        });
        assert.equal(result.message, NOT_CONFIGURED_MESSAGE);
        assert.equal(calls.length, 0);
    });
});

describe('qbo migration', () => {
    it('keeps tokens off anon and authenticated, and schedules Monday 13:00 UTC', () => {
        assert.match(migration, /EXCEPTION: qbo_connections, qbo_settings, qbo_talent_links, qbo_project_links/);
        assert.match(migration, /no grant to anon/);
        assert.match(migration, /no grant to authenticated either/);
        assert.match(migration, /grant select, insert, update, delete on table public\.qbo_connections to service_role/);
        assert.doesNotMatch(migration, /grant .+qbo_connections to authenticated/);
        assert.doesNotMatch(migration, /grant .+ to anon/i);
        assert.match(migration, /if jwt_role = 'service_role' then/);
        assert.match(migration, /new\.qbo_time_activity_id := old\.qbo_time_activity_id/);
        assert.match(migration, /revoke all on function public\.guard_time_entry\(\) from public, anon, authenticated/);
        assert.match(migration, /payroll_target text not null default 'employee'/);
        assert.match(migration, /job_mapping text not null default 'customer_only'/);
        assert.doesNotMatch(migration, /pg_cron|pg_net|create extension/i);
        assert.match(vercel, /"path": "\/api\/qbo\/sync", "schedule": "0 13 \* \* 1"/);
    });
});
