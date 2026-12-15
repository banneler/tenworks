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

describe('change order row lock', () => {
    const sql = readFileSync(new URL('../../supabase/migrations/20261215235500_change_order_row_lock.sql', import.meta.url), 'utf8');

    it('keeps identity and signature columns immutable for a non-admin', () => {
        assert.match(sql, /new\.co_number is distinct from old\.co_number/);
        assert.match(sql, /new\.project_id is distinct from old\.project_id/);
        assert.match(sql, /new\.approved_by is distinct from old\.approved_by/);
        assert.match(sql, /new\.approved_at is distinct from old\.approved_at/);
        assert.match(sql, /new\.client_signed_name is distinct from old\.client_signed_name/);
        assert.match(sql, /new\.client_signed_at is distinct from old\.client_signed_at/);
        assert.match(sql, /Only an admin can change change-order identity or approval fields/);
        assert.match(sql, /Client signature fields can only be set from the customer portal/);
        assert.match(sql, /portal_sign is not true/);
    });

    it('locks the whole approved row and still allows the portal signature', () => {
        assert.match(sql, /old\.status in \('approved', 'sent_to_client', 'client_approved', 'client_rejected'\)/);
        assert.match(sql, /to_jsonb\(new\) - 'updated_at'/);
        assert.match(sql, /to_jsonb\(old\) - 'updated_at'/);
        assert.match(sql, /new_row - 'status' - 'client_signed_name' - 'client_signed_at'/);
        assert.match(sql, /old\.status = 'sent_to_client'/);
        assert.match(sql, /new\.status in \('client_approved', 'client_rejected'\)/);
        assert.match(sql, /Only an admin can change an approved change order/);
        assert.match(sql, /Client sign-off is only accepted from the customer portal/);
        assert.match(sql, /current_setting\('tenworks\.portal_sign', true\) is distinct from '1'/);
    });
});

describe('change order lock hardening', () => {
    const sql = readFileSync(new URL('../../supabase/migrations/20261215234500_change_order_lock_hardening.sql', import.meta.url), 'utf8');

    it('requires an admin to leave approved or sent_to_client, except portal sign-off', () => {
        assert.match(sql, /old\.status in \('approved', 'sent_to_client'\)/);
        assert.match(sql, /Only an admin can change an approved change order/);
        assert.match(sql, /old\.status = 'sent_to_client'/);
        assert.match(sql, /new\.status in \('client_approved', 'client_rejected'\)/);
        assert.match(sql, /portal_sign/);
        assert.match(sql, /Client sign-off is only accepted from the customer portal/);
    });

    it('locks description, reason, cause, cost, and schedule impact after approval', () => {
        assert.match(sql, /new\.description is distinct from old\.description/);
        assert.match(sql, /new\.reason is distinct from old\.reason/);
        assert.match(sql, /new\.cause is distinct from old\.cause/);
        assert.match(sql, /new\.amount is distinct from old\.amount/);
        assert.match(sql, /new\.schedule_impact_days is distinct from old\.schedule_impact_days/);
        assert.match(sql, /old\.status in \('approved', 'sent_to_client', 'client_approved', 'client_rejected'\)/);
        assert.match(sql, /Only an admin can edit a change order after approval/);
    });

    it('lets a non-admin delete only a draft or a request for approval', () => {
        assert.match(sql, /guard_change_order_delete/);
        assert.match(sql, /before delete on public\.project_change_orders/);
        assert.match(sql, /old\.status not in \('draft', 'pending', 'pending_approval'\)/);
        assert.match(sql, /Only an admin can delete an approved change order/);
        assert.match(sql, /public\.is_admin\(\)/);
    });
});

describe('change order approval hardening', () => {
    const sql = readFileSync(new URL('../../supabase/migrations/20261215233000_change_order_approval_hardening.sql', import.meta.url), 'utf8');

    it('requires an admin to enter approved or sent_to_client and to leave a signed order', () => {
        assert.match(sql, /new\.status in \('approved', 'sent_to_client'\)/);
        assert.match(sql, /Only an admin can approve a change order or send it to the client/);
        assert.match(sql, /old\.status in \('client_approved', 'client_rejected'\)/);
        assert.match(sql, /Only an admin can change a signed change order/);
        assert.match(sql, /public\.is_admin\(\)/);
    });

    it('forces non-admin inserts to draft or pending_approval and assigns co_number', () => {
        assert.match(sql, /new\.status not in \('draft', 'pending_approval'\)/);
        assert.match(sql, /new\.status := 'draft'/);
        assert.match(sql, /new\.co_number := 'CO-' \|\| lpad\(next_n::text, 3, '0'\)/);
    });

    it('keeps client sign-off inside the portal and locks cost after approval', () => {
        assert.match(sql, /current_setting\('tenworks\.portal_sign', true\) is distinct from '1'/);
        assert.match(sql, /Client sign-off is only accepted from the customer portal/);
        assert.match(sql, /old\.status is distinct from 'sent_to_client'/);
        assert.match(sql, /new\.amount is distinct from old\.amount/);
        assert.match(sql, /new\.schedule_impact_days is distinct from old\.schedule_impact_days/);
        assert.match(sql, /Only an admin can change cost or schedule impact after approval/);
        assert.match(sql, /before insert or update/);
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
