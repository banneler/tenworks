import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { cronAuthorized } from '../../api/_lib/cron-auth.mjs';
import {
    fallbackSummary,
    findShopIssues,
    planInsightWrites,
    shopBriefingPrompt,
    shopRunDate,
    summaryFromModel,
} from '../../js/shop-insights.js';

const today = '2026-12-15';
const migration = readFileSync(new URL('../../supabase/migrations/20261216010000_shop_insights.sql', import.meta.url), 'utf8');
const vercel = readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8');

function issues(extra = {}) {
    return findShopIssues({
        today,
        projects: [],
        tasks: [],
        assignments: [],
        talent: [],
        availability: [],
        bom: [],
        dateChanges: [],
        changeOrders: [],
        timeRequests: [],
        ...extra,
    });
}

function kinds(rows) {
    return rows.map((row) => row.kind);
}

describe('timeline slip', () => {
    it('flags a task past its end date and ignores a finished one', () => {
        const rows = issues({
            projects: [{ id: 1, name: 'Hutton', end_date: '2026-12-30', status: 'Active' }],
            tasks: [
                { id: 9, project_id: 1, name: 'Rail', end_date: '2026-12-14', status: 'In Progress', trade_id: 3 },
                { id: 10, project_id: 1, name: 'Done', end_date: '2026-12-01', status: 'Completed', trade_id: 3 },
            ],
        });
        assert.deepEqual(kinds(rows), ['task_past_end']);
        assert.equal(rows[0].severity, 'high');
    });

    it('flags a project ending within 7 days when tasks are still open', () => {
        const soon = issues({
            projects: [{ id: 2, name: 'Lobby', end_date: '2026-12-20', status: 'Active' }],
            tasks: [{ id: 1, project_id: 2, name: 'Fit', status: 'Pending', trade_id: 1, start_date: '2026-12-28' }],
        });
        assert.equal(soon[0].kind, 'project_end_soon');
        assert.equal(soon[0].severity, 'med');
        const later = issues({
            projects: [{ id: 2, name: 'Lobby', end_date: '2026-12-28', status: 'Active' }],
            tasks: [{ id: 1, project_id: 2, name: 'Fit', status: 'Pending', trade_id: 1, start_date: '2026-12-28' }],
        });
        assert.equal(kinds(later).includes('project_end_soon'), false);
    });

    it('flags a task that starts before its predecessor ends', () => {
        const rows = issues({
            tasks: [
                { id: 1, project_id: 4, name: 'Cut', start_date: '2026-12-10', end_date: '2026-12-18', status: 'Pending', trade_id: 2 },
                { id: 2, project_id: 4, name: 'Weld', start_date: '2026-12-16', end_date: '2026-12-22', status: 'Pending', trade_id: 2, dependency_task_id: 1 },
            ],
        });
        assert.equal(rows.find((row) => row.kind === 'dependency_overlap').title.includes('Weld'), true);
    });
});

describe('schedule risk', () => {
    it('flags crew over the daily capacity and a PTO day', () => {
        const over = issues({
            talent: [{ id: 7, name: 'Ada', hours_per_week: 40, active: true }],
            assignments: [{ id: 1, task_id: 3, talent_id: 7, assigned_date: '2026-12-16', hours: 9 }],
            tasks: [{ id: 3, project_id: 1, name: 'Rail', trade_id: 1, status: 'Pending' }],
        });
        assert.equal(over[0].kind, 'crew_over_capacity');
        assert.equal(over[0].severity, 'med');
        const off = issues({
            talent: [{ id: 7, name: 'Ada', hours_per_week: 40 }],
            availability: [{ talent_id: 7, date: '2026-12-16', status: 'PTO' }],
            assignments: [{ id: 1, task_id: 3, talent_id: 7, assigned_date: '2026-12-16', hours: 4 }],
            tasks: [{ id: 3, project_id: 1, name: 'Rail', trade_id: 1, status: 'Pending' }],
        });
        assert.equal(off.find((row) => row.kind === 'crew_over_capacity').severity, 'high');
    });

    it('flags an unassigned task starting within 7 days', () => {
        const rows = issues({
            tasks: [
                { id: 1, project_id: 1, name: 'Soon', start_date: '2026-12-18', status: 'Pending', trade_id: 2 },
                { id: 2, project_id: 1, name: 'Later', start_date: '2026-12-30', status: 'Pending', trade_id: 2 },
                { id: 3, project_id: 1, name: 'Covered', start_date: '2026-12-16', status: 'Pending', trade_id: 2 },
            ],
            assignments: [{ id: 9, task_id: 3, talent_id: 1, assigned_date: '2026-12-16', hours: 4 }],
        });
        const unassigned = rows.filter((row) => row.kind === 'task_unassigned');
        assert.equal(unassigned.length, 1);
        assert.equal(unassigned[0].evidence.task_id, 1);
    });

    it('flags an open task with no trade', () => {
        const rows = issues({
            tasks: [{ id: 5, project_id: 1, name: 'Loose', status: 'Pending', start_date: '2027-01-20' }],
        });
        assert.equal(rows[0].kind, 'task_no_trade');
        assert.equal(rows[0].severity, 'low');
    });
});

describe('labor overrun', () => {
    it('compares actual hours with the estimate on the task and the project', () => {
        const rows = issues({
            projects: [{ id: 1, name: 'Hutton', status: 'Active', end_date: '2027-02-01' }],
            tasks: [{ id: 8, project_id: 1, name: 'Rail', status: 'In Progress', trade_id: 3, estimated_hours: 10, actual_hours: 14, start_date: '2027-01-01' }],
        });
        assert.equal(rows.some((row) => row.kind === 'task_hours_over' && row.severity === 'high'), true);
        assert.equal(rows.some((row) => row.kind === 'project_hours_over'), true);
    });

    it('flags a BOM line short of required and skips a pulled line', () => {
        const rows = issues({
            bom: [
                { id: 1, project_id: 1, qty_required: 10, qty_allocated: 4, status: 'Pending' },
                { id: 2, project_id: 1, qty_required: 10, qty_allocated: 2, status: 'Pulled' },
            ],
        });
        assert.deepEqual(kinds(rows), ['bom_short']);
        assert.equal(rows[0].evidence.bom_id, 1);
    });

    it('flags material spend over budget only when both columns are present', () => {
        const rows = issues({
            projects: [
                { id: 1, name: 'A', status: 'Active', end_date: '2027-03-01', material_budget: 100, actual_material_spend: 140 },
                { id: 2, name: 'B', status: 'Active', end_date: '2027-03-01' },
            ],
        });
        assert.deepEqual(kinds(rows), ['material_over_budget']);
        assert.equal(rows[0].project_id, 1);
    });
});

describe('change control', () => {
    it('flags a date change with no cause and an external change with no order', () => {
        const rows = issues({
            projects: [{ id: 1, name: 'Hutton', status: 'Active' }],
            dateChanges: [
                { id: 'a', project_id: 1, cause: null, field_changed: 'end_date' },
                { id: 'b', project_id: 1, cause: 'external', change_order_id: null, field_changed: 'end_date' },
                { id: 'c', project_id: 1, cause: 'external', change_order_id: 'co-1', field_changed: 'end_date' },
                { id: 'd', project_id: 1, cause: 'internal', field_changed: 'end_date' },
            ],
        });
        assert.deepEqual(kinds(rows), ['date_change_no_cause', 'external_change_no_co']);
    });

    it('flags change orders and time requests that have waited too long', () => {
        const rows = issues({
            changeOrders: [
                { id: 'old', project_id: 1, status: 'pending_approval', created_at: '2026-12-09' },
                { id: 'fresh', project_id: 1, status: 'pending', created_at: '2026-12-10' },
                { id: 'draft', project_id: 1, status: 'draft', created_at: '2026-12-01' },
            ],
            timeRequests: [
                { id: 'slow', project_id: 1, status: 'pending', created_at: '2026-12-13' },
                { id: 'new', project_id: 1, status: 'pending', created_at: '2026-12-14' },
                { id: 'done', project_id: 1, status: 'approved', created_at: '2026-12-01' },
            ],
        });
        assert.deepEqual(kinds(rows), ['change_order_stale', 'time_request_stale']);
        assert.equal(rows[0].change_order_id, 'old');
        assert.equal(rows[0].evidence.age_days, undefined);
        assert.equal(rows[1].evidence.age_days, undefined);
    });
});

describe('daily run', () => {
    it('does not insert a second copy of an unchanged open insight', () => {
        const finding = issues({
            tasks: [{ id: 5, project_id: 1, name: 'Loose', status: 'Pending', start_date: '2027-01-20' }],
        })[0];
        const plan = planInsightWrites([{
            id: 'row-1',
            dedupe_key: finding.dedupe_key,
            title: finding.title,
            detail: finding.detail,
            severity: finding.severity,
            evidence: finding.evidence,
        }], [finding], today);
        assert.equal(plan.inserts.length, 0);
        assert.equal(plan.updates.length, 0);
        const changed = planInsightWrites([], [finding], today);
        assert.equal(changed.inserts.length, 1);
        assert.equal(changed.inserts[0].status, 'open');
    });

    it('keeps an acknowledgement until the finding itself changes', () => {
        const finding = issues({
            tasks: [{ id: 5, project_id: 1, name: 'Loose', status: 'Pending', start_date: '2027-01-20' }],
        })[0];
        const acked = {
            id: 'row-ack',
            status: 'ack',
            dedupe_key: finding.dedupe_key,
            title: finding.title,
            detail: finding.detail,
            severity: finding.severity,
            evidence: finding.evidence,
        };
        const same = planInsightWrites([acked], [finding], today);
        assert.equal(same.inserts.length, 0);
        assert.equal(same.updates.length, 0);

        const raised = { ...finding, severity: 'high', detail: 'Now blocking the install.' };
        const reopened = planInsightWrites([acked], [raised], today);
        assert.equal(reopened.inserts.length, 0);
        assert.equal(reopened.updates.length, 1);
        assert.equal(reopened.updates[0].id, 'row-ack');
        assert.equal(reopened.updates[0].status, 'open');
        assert.equal(reopened.updates[0].severity, 'high');

        const dismissed = { ...acked, id: 'row-dismissed', status: 'dismissed' };
        const evidence = planInsightWrites([dismissed], [{
            ...finding,
            evidence: { ...finding.evidence, note: 'trade still missing' },
        }], today);
        assert.equal(evidence.inserts.length, 0);
        assert.equal(evidence.updates[0].status, 'open');
    });

    it('does not reopen when stored evidence uses jsonb key order', () => {
        const past = issues({
            projects: [{ id: 1, name: 'Hutton', end_date: '2026-12-30', status: 'Active' }],
            tasks: [{ id: 9, project_id: 1, name: 'Rail', end_date: '2026-12-14', status: 'In Progress', trade_id: 3 }],
        }).find((row) => row.kind === 'task_past_end');
        const pastStored = {
            id: 'pg-task',
            status: 'ack',
            dedupe_key: past.dedupe_key,
            title: past.title,
            detail: past.detail,
            severity: past.severity,
            evidence: { status: past.evidence.status, task_id: past.evidence.task_id, end_date: past.evidence.end_date },
        };
        const pastPlan = planInsightWrites([pastStored], [past], today);
        assert.equal(pastPlan.inserts.length, 0);
        assert.equal(pastPlan.updates.length, 0);

        const crew = issues({
            talent: [{ id: 7, name: 'Ada', hours_per_week: 40 }],
            assignments: [{ id: 1, task_id: 3, talent_id: 7, assigned_date: '2026-12-16', hours: 9 }],
            tasks: [{ id: 3, project_id: 1, name: 'Rail', trade_id: 1, status: 'Pending' }],
        }).find((row) => row.kind === 'crew_over_capacity');
        const crewStored = {
            id: 'pg-crew',
            status: 'dismissed',
            dedupe_key: crew.dedupe_key,
            title: crew.title,
            detail: crew.detail,
            severity: crew.severity,
            evidence: {
                off: crew.evidence.off,
                date: crew.evidence.date,
                hours: crew.evidence.hours,
                capacity: crew.evidence.capacity,
                talent_id: crew.evidence.talent_id,
            },
        };
        const crewPlan = planInsightWrites([crewStored], [crew], today);
        assert.equal(crewPlan.inserts.length, 0);
        assert.equal(crewPlan.updates.length, 0);
    });

    it('keeps an acked stale change order until the severity changes', () => {
        const order = { id: 'old', project_id: 1, status: 'pending', created_at: '2026-12-09' };
        const ackedFinding = issues({ changeOrders: [order] })[0];
        assert.equal(ackedFinding.severity, 'med');
        const stored = {
            id: 'co-ack',
            status: 'ack',
            dedupe_key: ackedFinding.dedupe_key,
            title: ackedFinding.title,
            detail: ackedFinding.detail,
            severity: ackedFinding.severity,
            evidence: ackedFinding.evidence,
        };
        const nextDay = issues({ today: '2026-12-16', changeOrders: [order] })[0];
        assert.equal(nextDay.severity, 'med');
        assert.match(nextDay.title, /7 days/);
        const held = planInsightWrites([stored], [nextDay], '2026-12-16');
        assert.equal(held.inserts.length, 0);
        assert.equal(held.updates.length, 0);

        const older = issues({ today: '2026-12-24', changeOrders: [order] })[0];
        assert.equal(older.severity, 'high');
        const reopened = planInsightWrites([stored], [older], '2026-12-24');
        assert.equal(reopened.inserts.length, 0);
        assert.equal(reopened.updates.length, 1);
        assert.equal(reopened.updates[0].status, 'open');
        assert.equal(reopened.updates[0].severity, 'high');

        const moved = issues({ changeOrders: [{ ...order, status: 'pending_approval' }] })[0];
        const statusChange = planInsightWrites([stored], [moved], today);
        assert.equal(statusChange.updates[0].status, 'open');
    });

    it('replaces the same day summary instead of inserting another', () => {
        const key = `summary:${today}`;
        const first = { kind: 'summary', dedupe_key: key, severity: 'low', title: 'Shop briefing', detail: 'One issue.', evidence: { source: 'rules' } };
        const created = planInsightWrites([], [first], today);
        assert.equal(created.inserts.length, 1);
        const again = planInsightWrites([{ id: 'sum-1', status: 'open', ...first }], [{ ...first, detail: 'Still one issue.' }], today);
        assert.equal(again.inserts.length, 0);
        assert.equal(again.updates.length, 1);
        assert.equal(again.updates[0].id, 'sum-1');
        assert.equal(again.updates[0].detail, 'Still one issue.');
    });

    it('keeps a rule summary when the model is missing and refuses invented text', () => {
        const findings = [{ kind: 'task_no_trade', severity: 'low', title: 'Loose has no trade', detail: 'No function.' }];
        assert.match(fallbackSummary(findings), /1 open shop issue, 0 high/);
        assert.equal(fallbackSummary([]), 'No shop issues this morning.');
        assert.match(shopBriefingPrompt({ findings }), /Do not add, remove, or change them/);
        assert.equal(summaryFromModel('{"summary":"Rail is late."}'), 'Rail is late.');
        assert.equal(summaryFromModel('not json'), '');
        assert.equal(shopRunDate(new Date('2026-12-15T12:00:00Z')), '2026-12-15');
        assert.equal(shopRunDate(new Date('2026-12-15T05:00:00Z')), '2026-12-14');
    });
});

describe('cron authorization', () => {
    it('rejects a missing secret, a wrong header, and accepts the matching bearer', () => {
        assert.equal(cronAuthorized('Bearer secret', ''), false);
        assert.equal(cronAuthorized('Bearer secret', undefined), false);
        assert.equal(cronAuthorized('Bearer wrong', 'secret'), false);
        assert.equal(cronAuthorized('bearer secret', 'secret'), false);
        assert.equal(cronAuthorized('Bearer secret', 'secret'), true);
    });
});

describe('shop insights migration', () => {
    it('keeps the table off anonymous access and schedules the morning job in UTC', () => {
        assert.match(migration, /EXCEPTION: shop_insights has no grant to anon/);
        assert.match(migration, /revoke all on table public\.shop_insights from public, anon/);
        assert.doesNotMatch(migration, /grant .+ to anon/i);
        assert.match(migration, /grant select, insert, update, delete on table public\.shop_insights to authenticated/);
        assert.match(migration, /grant all on table public\.shop_insights to service_role/);
        assert.match(migration, /function_id, user_id, persona, voice, custom_instructions/);
        assert.match(migration, /'shop-briefing'/);
        assert.match(migration, /Shop insights are written by the server/);
        assert.match(migration, /create unique index if not exists shop_insights_dedupe_uidx/);
        assert.doesNotMatch(migration, /where status = 'open'/);
        assert.match(vercel, /"path": "\/api\/shop-briefing"/);
        assert.match(vercel, /"schedule": "0 12 \* \* \*"/);
        assert.doesNotMatch(migration, /pg_cron|pg_net/);
    });
});
