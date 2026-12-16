import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
    applyApprovedHours,
    blockDirectHours,
    approvalGroups,
    approvedHoursForTask,
    canApproveEntry,
    canEditEntry,
    canReviewTime,
    hoursBetween,
    hoursForNeedMoreTime,
    loggedHours,
    resolveEntryHours,
    runningTimer,
    todayTotal,
    validateManualHours,
    weekStartMonday,
} from '../../js/time-entries.js';
import { needsMoreTime } from '../../js/time-extension.js';

const migration = readFileSync(new URL('../../supabase/migrations/20261216040000_time_entries.sql', import.meta.url), 'utf8');

describe('time entry hours', () => {
    it('uses the clock when a start and end exist, otherwise the manual hours', () => {
        assert.equal(hoursBetween('2026-12-16T14:00:00.000Z', '2026-12-16T16:30:00.000Z'), 2.5);
        assert.equal(hoursBetween('2026-12-16T16:00:00.000Z', '2026-12-16T15:00:00.000Z'), null);
        assert.equal(resolveEntryHours({ start_at: '2026-12-16T14:00:00.000Z', end_at: '2026-12-16T15:00:00.000Z', hours: 9 }), 1);
        assert.equal(resolveEntryHours({ hours: 3.25 }), 3.25);
        assert.equal(resolveEntryHours({ hours: 0 }), null);
        assert.match(validateManualHours(0), /greater than zero/);
        assert.match(validateManualHours(25), /24/);
        assert.equal(validateManualHours(7.5), '');
    });

    it('blocks a direct hour add when approved time entries already exist', () => {
        assert.equal(blockDirectHours(0, 2), '');
        assert.equal(blockDirectHours(1.5, 0), '');
        assert.match(blockDirectHours(2, 1), /approved time entries/);
    });

    it('adds approved hours onto the task without replacing what is already there', () => {
        assert.equal(applyApprovedHours(10, 2.5), 12.5);
        assert.equal(applyApprovedHours(null, 2), 2);
        assert.equal(applyApprovedHours(0, 1.5), 1.5);
    });

    it('counts logged time toward the need-more-time line, and ignores a rejection', () => {
        const entries = [
            { status: 'submitted', hours: 6 },
            { status: 'approved', hours: 2 },
            { status: 'rejected', hours: 5 },
        ];
        assert.equal(loggedHours(entries), 8);
        assert.equal(hoursForNeedMoreTime(3, entries), 8);
        assert.equal(hoursForNeedMoreTime(12, entries), 12);
        assert.equal(needsMoreTime(hoursForNeedMoreTime(3, entries), 10), true);
        assert.equal(needsMoreTime(hoursForNeedMoreTime(0, []), 10), false);
    });

    it('includes a running timer in today and finds that open timer', () => {
        const entries = [
            { talent_id: 4, work_date: '2026-12-16', status: 'submitted', hours: 2 },
            { talent_id: 4, work_date: '2026-12-16', status: 'open', start_at: '2026-12-16T15:00:00.000Z', end_at: null, hours: null },
            { talent_id: 4, work_date: '2026-12-15', status: 'approved', hours: 8 },
            { talent_id: 9, work_date: '2026-12-16', status: 'open', start_at: '2026-12-16T15:00:00.000Z', end_at: null },
        ];
        const mine = entries.filter((entry) => entry.talent_id === 4);
        assert.equal(todayTotal(mine, '2026-12-16', '2026-12-16T16:30:00.000Z'), 3.5);
        assert.equal(runningTimer(entries, 4).talent_id, 4);
        assert.equal(runningTimer(entries, 1), null);
    });
});

describe('time entry permissions', () => {
    const own = { talent_id: 4, status: 'submitted', hours: 2 };

    it('lets crew edit only their own open or submitted entry', () => {
        assert.equal(canEditEntry({ talent_id: 4, status: 'open' }, { actorTalentId: 4 }), true);
        assert.equal(canEditEntry(own, { actorTalentId: 4 }), true);
        assert.equal(canEditEntry({ ...own, status: 'approved' }, { actorTalentId: 4 }), false);
        assert.equal(canEditEntry({ ...own, status: 'rejected' }, { actorTalentId: 4 }), false);
        assert.equal(canEditEntry(own, { actorTalentId: 8 }), false);
        assert.equal(canEditEntry(own, { actorTalentId: 4, isReviewer: true }), false);
    });

    it('lets admin, ops, and a leader approve a submitted entry, and nobody else', () => {
        assert.equal(canReviewTime({ isOps: true }), true);
        assert.equal(canReviewTime({ isLeader: true }), true);
        assert.equal(canReviewTime({}), false);
        assert.equal(canApproveEntry(own, { isLeader: true }), true);
        assert.equal(canApproveEntry(own, { isOps: true }), true);
        assert.equal(canApproveEntry(own, {}), false);
        assert.equal(canApproveEntry({ ...own, status: 'open' }, { isOps: true }), false);
        assert.equal(canApproveEntry({ ...own, status: 'approved' }, { isLeader: true }), false);
        assert.equal(canApproveEntry({ ...own, hours: null, start_at: '2026-12-16T15:00:00.000Z', end_at: null }, { isOps: true }), false);
    });

    it('groups a submitted week by person', () => {
        assert.equal(weekStartMonday('2026-12-16'), '2026-12-14');
        const groups = approvalGroups([
            { talent_id: 4, work_date: '2026-12-16', status: 'submitted', hours: 3 },
            { talent_id: 4, work_date: '2026-12-17', status: 'submitted', hours: 1 },
            { talent_id: 4, work_date: '2026-12-16', status: 'approved', hours: 8 },
            { talent_id: 8, work_date: '2026-12-16', status: 'submitted', hours: 2 },
        ], [{ id: 4, name: 'Ada' }, { id: 8, name: 'Ben' }]);
        assert.equal(groups.length, 2);
        assert.equal(groups[0].name, 'Ada');
        assert.equal(groups[0].hours, 4);
        assert.equal(groups[0].weekStart, '2026-12-14');
        assert.equal(approvedHoursForTask([
            { task_id: 3, status: 'approved', hours: 2 },
            { task_id: 3, status: 'submitted', hours: 9 },
        ], 3), 2);
    });
});

describe('time entry migration', () => {
    it('keeps the table off anonymous access and locks approval', () => {
        assert.match(migration, /EXCEPTION: time_entries has no grant to anon/);
        assert.match(migration, /grant select, insert, update, delete on table public\.time_entries to authenticated/);
        assert.match(migration, /grant select, insert, update, delete on table public\.time_entries to service_role/);
        assert.doesNotMatch(migration, /grant .+ to anon/i);
        assert.match(migration, /qbo_time_activity_id text/);
        assert.match(migration, /qbo_synced_at timestamptz/);
        assert.match(migration, /status in \('open', 'submitted', 'approved', 'rejected'\)/);
        assert.match(migration, /Only admin, ops, or a leader can review time/);
        assert.match(migration, /Approved time is locked/);
        assert.match(migration, /You can only edit open or submitted time/);
        assert.match(migration, /set search_path = public/);
        assert.match(migration, /tenworks\.time_entry_review/);
        assert.match(migration, /actual_hours = coalesce\(actual_hours, 0\) \+ rec\.hours/);
        assert.match(migration, /revoke all on function public\.guard_time_entry\(\) from public, anon, authenticated/);
        assert.match(migration, /grant execute on function public\.review_time_entry\(uuid, text\) to authenticated/);
        assert.doesNotMatch(migration, /pg_cron|pg_net|create extension|quickbooks/i);
        const mobile = readFileSync(new URL('../../js/mobile.js', import.meta.url), 'utf8');
        const talent = readFileSync(new URL('../../js/talent.js', import.meta.url), 'utf8');
        assert.match(mobile, /time_entries/);
        assert.match(mobile, /hoursForNeedMoreTime/);
        assert.match(talent, /mountTimeApprovals/);
    });
});
