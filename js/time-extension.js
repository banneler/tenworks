export const TIME_REASON_CATEGORIES = [
    ['ran_long', 'Ran long'],
    ['material_issue', 'Material issue'],
    ['rework', 'Rework'],
    ['client_change', 'Client change'],
    ['site_condition', 'Site condition'],
    ['other', 'Other'],
];

export function needsMoreTime(hoursLogged, assignedHours) {
    const assigned = Number(assignedHours);
    const logged = Number(hoursLogged);
    if (!Number.isFinite(assigned) || assigned <= 0) return false;
    if (!Number.isFinite(logged) || logged < 0) return false;
    return logged >= assigned * 0.8;
}

export function validateTimeRequest({ requestedHours, reason, reasonCategory }) {
    const hours = Number(requestedHours);
    const category = String(reasonCategory || '');
    const why = String(reason || '').trim();
    if (!Number.isFinite(hours) || hours <= 0) return 'Enter hours greater than zero.';
    if (!TIME_REASON_CATEGORIES.some(([value]) => value === category)) return 'Choose a reason category.';
    if (why.length < 3) return 'Enter a short reason.';
    return '';
}

export function isReviewer(isAdmin, isOps) {
    return isAdmin === true || isOps === true;
}

export function crewMobileRole(talent) {
    if (!talent) return { linked: false, isLeader: false };
    return { linked: true, isLeader: talent.is_leader === true };
}

export function extraDaysForHours(hours) {
    const n = Number(hours);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.max(1, Math.ceil(n / 8));
}

export function pushedPastEndDate({ assignedDate, endDate } = {}) {
    if (!assignedDate || !endDate) return false;
    return String(assignedDate).slice(0, 10) >= String(endDate).slice(0, 10);
}

export function addDays(isoDate, days) {
    const [year, month, day] = String(isoDate).slice(0, 10).split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    date.setUTCDate(date.getUTCDate() + Number(days || 0));
    return date.toISOString().slice(0, 10);
}

export function latestRequestForAssignment(requests, assignmentId) {
    return (requests || [])
        .filter((row) => String(row.assignment_id) === String(assignmentId))
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))[0] || null;
}

export function pendingCount(requests) {
    return (requests || []).filter((row) => row.status === 'pending').length;
}

export function requestStatusLabel(request) {
    if (!request) return '';
    const names = { pending: 'Pending', approved: 'Approved', denied: 'Denied', cancelled: 'Cancelled' };
    const word = names[request.status] || request.status || '';
    const hours = request.status === 'approved' ? request.approved_hours : request.requested_hours;
    return hours ? `${word} · ${hours}h` : word;
}
