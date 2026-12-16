// Per-person time entries. QuickBooks sync is not implemented.
// qbo_time_activity_id and qbo_synced_at are reserved for that later step.

const OPEN = 'open';
const SUBMITTED = 'submitted';
const APPROVED = 'approved';
const REJECTED = 'rejected';

export function roundHours(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    return Math.round(n * 100) / 100;
}

export function hoursBetween(startAt, endAt) {
    const start = Date.parse(startAt);
    const end = Date.parse(endAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
    return roundHours((end - start) / 3600000);
}

export function resolveEntryHours(entry) {
    if (entry?.start_at && entry?.end_at) return hoursBetween(entry.start_at, entry.end_at);
    const manual = roundHours(entry?.hours);
    return manual != null && manual > 0 ? manual : null;
}

export function validateManualHours(hours) {
    const n = roundHours(hours);
    if (n == null || n <= 0) return 'Enter hours greater than zero.';
    if (n > 24) return 'Enter 24 hours or less.';
    return '';
}

export function canReviewTime({ isOps = false, isLeader = false } = {}) {
    return isOps === true || isLeader === true;
}

export function canEditEntry(entry, { actorTalentId, isReviewer = false } = {}) {
    if (!entry || isReviewer) return false;
    if (String(entry.talent_id) !== String(actorTalentId)) return false;
    return entry.status === OPEN || entry.status === SUBMITTED;
}

export function canApproveEntry(entry, actor = {}) {
    if (!canReviewTime(actor)) return false;
    if (!entry || entry.status !== SUBMITTED) return false;
    const hours = resolveEntryHours(entry);
    return hours != null && hours > 0 && hours <= 24;
}

export function applyApprovedHours(actualHours, entryHours) {
    const actual = Number(actualHours);
    const add = roundHours(entryHours);
    const base = Number.isFinite(actual) && actual > 0 ? actual : 0;
    if (add == null || add <= 0) return roundHours(base);
    return roundHours(base + add);
}

export function loggedHours(entries) {
    return roundHours((entries || []).reduce((sum, entry) => {
        if (entry?.status === REJECTED) return sum;
        const hours = entry?.start_at && !entry?.end_at ? 0 : resolveEntryHours(entry);
        return sum + (hours || 0);
    }, 0));
}

export function hoursForNeedMoreTime(actualHours, entries) {
    const actual = Number(actualHours);
    const logged = loggedHours(entries);
    const base = Number.isFinite(actual) && actual > 0 ? actual : 0;
    return roundHours(Math.max(base, logged || 0));
}

export function todayTotal(entries, workDate, now = new Date()) {
    const day = String(workDate || '').slice(0, 10);
    const nowIso = now instanceof Date ? now.toISOString() : String(now);
    return roundHours((entries || []).reduce((sum, entry) => {
        if (String(entry.work_date || '').slice(0, 10) !== day) return sum;
        if (entry.status === REJECTED) return sum;
        if (entry.start_at && !entry.end_at && entry.status === OPEN) {
            return sum + (hoursBetween(entry.start_at, nowIso) || 0);
        }
        return sum + (resolveEntryHours(entry) || 0);
    }, 0));
}

export function weekStartMonday(iso) {
    const [year, month, day] = String(iso).slice(0, 10).split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    const weekday = date.getUTCDay();
    const shift = weekday === 0 ? -6 : 1 - weekday;
    date.setUTCDate(date.getUTCDate() + shift);
    return date.toISOString().slice(0, 10);
}

export function approvalGroups(entries, people = []) {
    const names = new Map((people || []).map((person) => [String(person.id), person.name || 'Crew']));
    const groups = new Map();
    (entries || []).filter((entry) => entry.status === SUBMITTED).forEach((entry) => {
        const week = weekStartMonday(entry.work_date);
        const key = `${entry.talent_id}|${week}`;
        if (!groups.has(key)) {
            groups.set(key, {
                talentId: entry.talent_id,
                name: names.get(String(entry.talent_id)) || 'Crew',
                weekStart: week,
                hours: 0,
                entries: [],
            });
        }
        const group = groups.get(key);
        group.entries.push(entry);
        group.hours = roundHours(group.hours + (resolveEntryHours(entry) || 0));
    });
    return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name) || a.weekStart.localeCompare(b.weekStart));
}

export function approvedHoursForTask(entries, taskId) {
    return loggedHours((entries || []).filter((entry) => (
        String(entry.task_id) === String(taskId) && entry.status === APPROVED
    )));
}

export function blockDirectHours(hoursToAdd, approvedEntryCount) {
    if (!(Number(hoursToAdd) > 0)) return '';
    if (Number(approvedEntryCount) > 0) {
        return 'This task has approved time entries. Log those hours on Shop Floor instead of adding them here.';
    }
    return '';
}

export function runningTimer(entries, talentId) {
    return (entries || []).find((entry) => (
        String(entry.talent_id) === String(talentId)
        && entry.status === OPEN
        && entry.start_at
        && !entry.end_at
    )) || null;
}
