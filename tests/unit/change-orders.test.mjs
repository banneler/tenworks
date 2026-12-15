import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
    calendarDaysBetween,
    changeOrderCountsTowardContract,
    nextChangeOrderNumber,
    projectDateChanges,
    revisedContractTotal,
    scheduleImpactDays,
    validHttpsUrl,
} from '../../js/change-orders.js';

describe('change order contract total', () => {
    it('counts only approved and client-approved amounts', () => {
        const orders = [
            { status: 'draft', amount: 100 },
            { status: 'pending', amount: 50 },
            { status: 'pending_approval', amount: 25 },
            { status: 'sent_to_client', amount: 10 },
            { status: 'client_rejected', amount: 5 },
            { status: 'approved', amount: 200 },
            { status: 'client_approved', amount: 40 },
        ];
        const total = revisedContractTotal(1000, orders);
        assert.equal(total.extra, 240);
        assert.equal(total.revised, 1240);
        assert.equal(changeOrderCountsTowardContract('pending'), false);
        assert.equal(changeOrderCountsTowardContract('approved'), true);
    });

    it('numbers the next order per project', () => {
        assert.equal(nextChangeOrderNumber([]), 'CO-001');
        assert.equal(nextChangeOrderNumber(['CO-001', 'CO-009']), 'CO-010');
    });
});

describe('project date changes', () => {
    it('records start and due date edits and the day shift', () => {
        const changes = projectDateChanges(
            { start_date: '2026-01-01', end_date: '2026-02-01' },
            { start_date: '2026-01-03', end_date: '2026-02-01' },
        );
        assert.deepEqual(changes, [{ field: 'start_date', oldValue: '2026-01-01', newValue: '2026-01-03' }]);
        assert.equal(scheduleImpactDays(changes), 2);
        assert.equal(calendarDaysBetween('2026-03-10', '2026-03-08'), -2);
    });

    it('accepts only https folder links', () => {
        assert.equal(validHttpsUrl(''), true);
        assert.equal(validHttpsUrl('https://tenant.sharepoint.com/folder'), true);
        assert.equal(validHttpsUrl('http://example.com'), false);
        assert.equal(validHttpsUrl('not a url'), false);
    });
});

describe('change order migration', () => {
    const sql = readFileSync(new URL('../../supabase/migrations/20261215230000_change_orders_and_date_log.sql', import.meta.url), 'utf8');

    it('keeps change orders and the date log off anonymous table access', () => {
        assert.match(sql, /revoke all on table public\.project_change_orders from public, anon/);
        assert.match(sql, /revoke all on table public\.project_date_changes from public, anon/);
        assert.doesNotMatch(sql, /grant select(?:, insert, update, delete)? on table public\.project_change_orders to anon/);
        assert.match(sql, /security definer/);
        assert.match(sql, /portal_sign_change_order/);
        assert.match(sql, /sent_to_client/);
    });
});
