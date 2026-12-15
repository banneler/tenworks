/** Pure helpers for change orders and project date changes. */

export const CONTRACT_COUNT_STATUSES = ['approved', 'client_approved'];

export const CHANGE_ORDER_STATUSES = [
    'draft',
    'pending',
    'pending_approval',
    'approved',
    'sent_to_client',
    'client_approved',
    'client_rejected',
];

const STATUS_LABELS = {
    draft: 'Draft',
    pending: 'Pending',
    pending_approval: 'Pending approval',
    approved: 'Approved',
    sent_to_client: 'Sent to client',
    client_approved: 'Client approved',
    client_rejected: 'Client rejected',
};

export function changeOrderStatusLabel(status) {
    return STATUS_LABELS[status] || status || 'Draft';
}

export function changeOrderCountsTowardContract(status) {
    return CONTRACT_COUNT_STATUSES.includes(status);
}

export function revisedContractTotal(originalValue, orders) {
    const extra = (orders || []).reduce((sum, order) => {
        if (!changeOrderCountsTowardContract(order?.status)) return sum;
        return sum + (Number(order.amount) || 0);
    }, 0);
    return { extra, revised: (Number(originalValue) || 0) + extra };
}

export function nextChangeOrderNumber(existingNumbers) {
    const max = (existingNumbers || []).reduce((highest, value) => {
        const match = String(value || '').match(/(\d+)\s*$/);
        const n = match ? Number(match[1]) : 0;
        return Number.isFinite(n) && n > highest ? n : highest;
    }, 0);
    return `CO-${String(max + 1).padStart(3, '0')}`;
}

function dateOnly(value) {
    if (value == null || value === '') return null;
    const text = String(value).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

export function projectDateChanges(previous, next) {
    const fields = [
        ['start_date', previous?.start_date, next?.start_date],
        ['end_date', previous?.end_date, next?.end_date],
    ];
    return fields
        .map(([field, oldValue, newValue]) => ({
            field,
            oldValue: dateOnly(oldValue),
            newValue: dateOnly(newValue),
        }))
        .filter((change) => change.oldValue !== change.newValue);
}

export function calendarDaysBetween(oldValue, newValue) {
    const oldDate = dateOnly(oldValue);
    const newDate = dateOnly(newValue);
    if (!oldDate || !newDate) return null;
    const start = Date.parse(`${oldDate}T00:00:00Z`);
    const end = Date.parse(`${newDate}T00:00:00Z`);
    if (Number.isNaN(start) || Number.isNaN(end)) return null;
    return Math.round((end - start) / 86400000);
}

/** Days the due date moved, or the start date when the due date did not change. */
export function scheduleImpactDays(changes) {
    const list = changes || [];
    const due = list.find((change) => change.field === 'end_date');
    const picked = due || list[0];
    if (!picked) return null;
    return calendarDaysBetween(picked.oldValue, picked.newValue);
}

export function validHttpsUrl(value) {
    const text = String(value || '').trim();
    if (!text) return true;
    try {
        return new URL(text).protocol === 'https:';
    } catch {
        return false;
    }
}
