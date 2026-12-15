// Ranked crew suggestions. Nothing here writes task_assignments.

const HISTORY_FULL = 20;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function isoDate(value) {
    if (!value) return '';
    return String(value).slice(0, 10);
}

export function addIsoDays(iso, days) {
    const [year, month, day] = isoDate(iso).split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    date.setUTCDate(date.getUTCDate() + Number(days || 0));
    return date.toISOString().slice(0, 10);
}

function weekdayIndex(iso) {
    const [year, month, day] = isoDate(iso).split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function weekdayShort(iso) {
    return WEEKDAYS[weekdayIndex(iso)] || '';
}

function isWeekend(iso) {
    const day = weekdayIndex(iso);
    return day === 0 || day === 6;
}

export function isZzName(name) {
    return String(name || '').startsWith('ZZ ');
}

function roundHours(value) {
    return Math.round(Number(value) * 10) / 10;
}

function dailyCapacity(person) {
    const weekly = Number(person?.hours_per_week);
    return (Number.isFinite(weekly) && weekly > 0 ? weekly : 40) / 5;
}

function eachDate(start, end) {
    const dates = [];
    if (!start || !end || start > end) return dates;
    let cursor = start;
    while (cursor <= end) {
        dates.push(cursor);
        cursor = addIsoDays(cursor, 1);
        if (dates.length > 370) break;
    }
    return dates;
}

function quarterBounds(iso) {
    const [year, month] = isoDate(iso).split('-').map(Number);
    const startMonth = Math.floor((month - 1) / 3) * 3 + 1;
    const start = `${year}-${String(startMonth).padStart(2, '0')}-01`;
    const endMonth = startMonth + 2;
    const last = new Date(Date.UTC(year, endMonth, 0)).getUTCDate();
    const end = `${year}-${String(endMonth).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
    return { start, end };
}

function keyOf(talentId, date) {
    return `${talentId}|${date}`;
}

function build(input) {
    const people = input.people || [];
    const peopleById = new Map(people.map((person) => [String(person.id), person]));
    const trades = input.trades || [];
    const tradeName = new Map(trades.map((trade) => [String(trade.id), trade.name || 'trade']));
    const skills = input.skills || [];
    const skillsByTrade = new Map();
    skills.forEach((skill) => {
        const tradeId = String(skill.trade_id);
        if (!skillsByTrade.has(tradeId)) skillsByTrade.set(tradeId, []);
        skillsByTrade.get(tradeId).push(skill);
    });
    const assignments = (input.assignments || []).map((row) => ({
        ...row,
        assigned_date: isoDate(row.assigned_date),
        hours: Number(row.hours) > 0 ? Number(row.hours) : 0,
    }));
    const realHistory = assignments.filter((row) => !excludedHistory(row, peopleById));
    const historyWeight = Math.min(1, realHistory.length / HISTORY_FULL);
    const seeds = new Set((input.seeds || []).map((row) => `${row.trade_id}|${row.talent_id}`));
    const availability = input.availability || [];
    const catalog = [...(input.catalog || []), ...(input.tasks || [])];
    const catalogById = new Map(catalog.map((task) => [String(task.id), task]));
    const today = isoDate(input.today) || isoDate(input.rangeStart);
    return {
        people,
        peopleById,
        tradeName,
        skills,
        skillsByTrade,
        assignments,
        realHistory,
        historyWeight,
        seeds,
        availability,
        catalogById,
        today,
        rangeStart: isoDate(input.rangeStart),
        rangeEnd: isoDate(input.rangeEnd),
    };
}

function excludedHistory(row, peopleById) {
    const person = peopleById.get(String(row.talent_id));
    const personName = row.talent_name || person?.name || '';
    return isZzName(personName) || isZzName(row.task_name) || isZzName(row.project_name);
}

function bookedOn(ctx, talentId, date, extra = []) {
    const rows = ctx.assignments.concat(extra);
    return rows.reduce((sum, row) => {
        if (String(row.talent_id) !== String(talentId) || isoDate(row.assigned_date) !== date) return sum;
        return sum + (Number(row.hours) > 0 ? Number(row.hours) : 0);
    }, 0);
}

function weekBooked(ctx, talentId, date, extra = []) {
    const index = weekdayIndex(date);
    const monday = addIsoDays(date, index === 0 ? -6 : 1 - index);
    const friday = addIsoDays(monday, 4);
    const rows = ctx.assignments.concat(extra);
    return rows.reduce((sum, row) => {
        const day = isoDate(row.assigned_date);
        if (String(row.talent_id) !== String(talentId) || day < monday || day > friday) return sum;
        return sum + (Number(row.hours) > 0 ? Number(row.hours) : 0);
    }, 0);
}

function offStatus(ctx, talentId, date) {
    const row = (ctx.availability || []).find((item) => (
        String(item.talent_id) === String(talentId) && isoDate(item.date) === date
    ));
    const status = String(row?.status || '').trim().toLowerCase();
    if (status === 'pto') return 'Out on PTO';
    if (status === 'unavailable') return 'Unavailable that day';
    return '';
}

function windowFor(task, ctx) {
    let start = ctx.rangeStart;
    let end = ctx.rangeEnd;
    const taskStart = isoDate(task.start_date);
    const taskEnd = isoDate(task.end_date);
    if (taskStart && taskStart > start) start = taskStart;
    if (taskEnd && taskEnd < end) end = taskEnd;
    if (task.dependency_task_id) {
        const predecessor = ctx.catalogById.get(String(task.dependency_task_id));
        const predecessorEnd = isoDate(predecessor?.end_date);
        if (!predecessor || !predecessorEnd) return null;
        if (predecessorEnd > start) start = predecessorEnd;
    }
    if (!start || !end || start > end) return null;
    return { start, end };
}

function skillFor(ctx, person, task) {
    if (!task.trade_id) return null;
    return (ctx.skills || []).find((skill) => (
        String(skill.talent_id) === String(person.id) && String(skill.trade_id) === String(task.trade_id)
    )) || null;
}

function tradeHasSkills(ctx, task) {
    if (!task.trade_id) return false;
    return (ctx.skillsByTrade.get(String(task.trade_id)) || []).length > 0;
}

export function placementBlock(input, placement) {
    const ctx = input.peopleById ? input : build(input);
    const person = ctx.peopleById.get(String(placement.talentId ?? placement.talent_id));
    const task = placement.task || ctx.catalogById.get(String(placement.taskId ?? placement.task_id));
    const date = isoDate(placement.date || placement.suggested_date);
    const hours = Number(placement.hours);
    if (!person || person.active === false) return 'Not an active person';
    if (isZzName(person.name)) return 'Test crew is excluded';
    if (!task) return 'Task was not found';
    if (isZzName(task.name) || isZzName(task.project_name)) return 'Test work is excluded';
    if (!date || date < ctx.rangeStart || date > ctx.rangeEnd) return 'Outside the chosen dates';
    if (isWeekend(date)) return 'Weekends are not suggested';
    const window = windowFor(task, ctx);
    if (!window || date < window.start || date > window.end) {
        if (task.dependency_task_id) {
            const predecessor = ctx.catalogById.get(String(task.dependency_task_id));
            const predecessorEnd = isoDate(predecessor?.end_date);
            if (!predecessorEnd || (predecessorEnd && date < predecessorEnd)) return 'Starts before the predecessor ends';
        }
        return 'Outside the task dates';
    }
    const off = offStatus(ctx, person.id, date);
    if (off) return off;
    if (tradeHasSkills(ctx, task) && !skillFor(ctx, person, task)) return 'Skill does not match';
    const open = roundHours(dailyCapacity(person) - bookedOn(ctx, person.id, date, placement.extra || []));
    if (!Number.isFinite(hours) || hours <= 0 || open + 1e-9 < hours) return 'No time left that day';
    const already = ctx.assignments.some((row) => (
        String(row.task_id) === String(task.id)
        && String(row.talent_id) === String(person.id)
        && row.assigned_date === date
    ));
    if (already) return 'Already on this task that day';
    return '';
}

function remainingHours(task, ctx) {
    if (Number.isFinite(Number(task.remaining_hours))) return Number(task.remaining_hours);
    const estimated = Number(task.estimated_hours);
    if (!Number.isFinite(estimated) || estimated <= 0) return 0;
    const booked = ctx.assignments.reduce((sum, row) => (
        String(row.task_id) === String(task.id) ? sum + row.hours : sum
    ), 0);
    return Math.max(0, estimated - booked);
}

function historyFacts(ctx, person, task) {
    const rows = ctx.realHistory.filter((row) => String(row.talent_id) === String(person.id));
    const quarter = quarterBounds(ctx.today || ctx.rangeStart);
    const tradeRows = task.trade_id
        ? rows.filter((row) => String(row.trade_id) === String(task.trade_id))
        : [];
    const quarterDates = new Set(tradeRows
        .map((row) => row.assigned_date)
        .filter((date) => date >= quarter.start && date <= quarter.end));
    const taskName = String(task.name || '').trim().toLowerCase();
    return {
        quarterDays: quarterDates.size,
        sameTask: taskName ? rows.some((row) => String(row.task_name || '').trim().toLowerCase() === taskName) : false,
        sameProject: task.project_id != null && rows.some((row) => String(row.project_id) === String(task.project_id)),
        sameClient: task.account_id != null && rows.some((row) => String(row.account_id) === String(task.account_id)),
    };
}

function continuityDate(ctx, person, task, date, extra) {
    const rows = ctx.assignments.concat(extra || []);
    const hits = rows.filter((row) => (
        String(row.talent_id) === String(person.id) && String(row.task_id) === String(task.id)
    ));
    for (const row of hits) {
        const day = isoDate(row.assigned_date);
        if (!day || day === date) continue;
        const gap = Math.abs(Date.parse(`${date}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86400000;
        if (gap > 0 && gap <= 3) return day;
    }
    return '';
}

function blend(cold, warm, historyWeight) {
    return (1 - historyWeight) * cold + historyWeight * warm;
}

function scorePlacement(ctx, task, person, date, extra) {
    const skill = skillFor(ctx, person, task);
    const seeded = task.trade_id ? ctx.seeds.has(`${task.trade_id}|${person.id}`) : false;
    const facts = historyFacts(ctx, person, task);
    const tradeSignal = Math.min(1, facts.quarterDays / 8);
    const affinity = Math.min(1, tradeSignal * 0.5 + (facts.sameProject ? 0.2 : 0) + (facts.sameClient ? 0.2 : 0) + (facts.sameTask ? 0.1 : 0));
    let skillScore = 0.35;
    if (skill) {
        const level = Number(skill.proficiency);
        skillScore = (Number.isFinite(level) ? level : 2) / 4;
        if (skill.is_primary) skillScore = Math.min(1, skillScore + 0.25);
    } else if (!task.trade_id) {
        skillScore = 0.5;
    }
    const capacity = dailyCapacity(person);
    const open = Math.max(0, capacity - bookedOn(ctx, person.id, date, extra));
    const weekCapacity = capacity * 5;
    const weekOpen = Math.max(0, weekCapacity - weekBooked(ctx, person.id, date, extra));
    const load = (open / capacity) * 0.6 + (weekOpen / weekCapacity) * 0.4;
    const continued = continuityDate(ctx, person, task, date, extra);
    const continuity = continued ? 1 : 0;
    const weight = ctx.historyWeight;
    const score = blend(0.5, 0.22, weight) * skillScore
        + blend(0.2, 0.08, weight) * (seeded ? 1 : 0)
        + blend(0.2, 0.15, weight) * load
        + blend(0.1, 0.15, weight) * continuity
        + blend(0, 0.4, weight) * affinity;
    return {
        score,
        skillScore,
        load,
        continuity,
        seeded,
        skill,
        facts,
        open,
        continued,
    };
}

function reasonFor(ctx, task, scored, date) {
    const trade = ctx.tradeName.get(String(task.trade_id)) || 'this trade';
    const parts = [];
    if (scored.facts.quarterDays > 0) {
        const days = scored.facts.quarterDays;
        parts.push(`worked ${trade} ${days} day${days === 1 ? '' : 's'} this quarter`);
    } else if (scored.facts.sameProject) {
        parts.push('worked this project');
    } else if (scored.facts.sameClient) {
        parts.push('worked this client');
    } else if (scored.facts.sameTask) {
        parts.push(`worked ${task.name} before`);
    } else if (scored.skill?.is_primary) {
        parts.push(`primary ${trade}`);
    } else if (scored.skill) {
        parts.push(`${trade} skill`);
    } else if (scored.seeded) {
        parts.push(`seeded for ${trade}`);
    }
    if (scored.continued) parts.push(`already on this task ${weekdayShort(scored.continued)}`);
    const capacity = dailyCapacity(ctx.peopleById.get(String(scored.personId)) || {});
    if (scored.open + 1e-9 >= capacity) parts.push(`free ${weekdayShort(date)}`);
    else parts.push(`${roundHours(scored.open)}h open ${weekdayShort(date)}`);
    return parts.join(', ');
}

function better(candidate, best) {
    if (!best) return true;
    if (candidate.score > best.score + 1e-9) return true;
    if (Math.abs(candidate.score - best.score) > 1e-9) return false;
    if (candidate.continuity !== best.continuity) return candidate.continuity > best.continuity;
    if (candidate.skillScore !== best.skillScore) return candidate.skillScore > best.skillScore;
    if (candidate.load !== best.load) return candidate.load > best.load;
    const name = String(candidate.person.name || '').localeCompare(String(best.person.name || ''));
    if (name !== 0) return name < 0;
    return String(candidate.person.id) < String(best.person.id);
}

export function coverageBlock(task, hours) {
    const remaining = Number(task?.remaining_hours);
    if (!Number.isFinite(remaining) || remaining <= 0.05) return 'That task is already covered';
    if (Number(hours) > remaining + 1e-9) return 'That task is already covered';
    return '';
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function renderSuggestionCard(row, labels = {}) {
    const kind = row.kind === 'alternative' ? 'alternative' : 'plan';
    const accept = kind === 'plan'
        ? '<button type="button" class="btn-primary" data-suggest-action="accepted">Accept</button>'
        : '';
    const swap = kind === 'plan'
        ? `<select class="form-control talent-suggest-swap">${labels.swapOptions || ''}</select><button type="button" class="btn-secondary" data-suggest-action="swapped">Swap</button>`
        : '<button type="button" class="btn-secondary" data-suggest-action="swapped">Swap</button>';
    return `
        <article class="talent-suggest-card talent-suggest-${kind}" data-suggestion-id="${escapeHtml(row.id)}" data-suggestion-kind="${kind}" data-slot="${escapeHtml(row.slot_key || '')}">
            <div class="talent-suggest-badge">${kind === 'alternative' ? 'Alternative' : 'Suggestion'}</div>
            <div class="talent-suggest-title">${escapeHtml(labels.title || '')}</div>
            <div>#${escapeHtml(row.rank)} ${escapeHtml(labels.personName || 'Person')} · ${escapeHtml(labels.dateLabel || row.suggested_date)} · ${escapeHtml(labels.hoursLabel || row.hours)}h</div>
            <div class="talent-suggest-reason">${escapeHtml(row.reason || '')}</div>
            <div class="talent-suggest-actions">
                ${accept}
                ${swap}
                <button type="button" class="btn-secondary" data-suggest-action="rejected">Reject</button>
            </div>
        </article>`;
}

export function suggestCrew(input = {}) {
    const ctx = build(input);
    const maxPerTask = Number(input.maxPerTask) > 0 ? Number(input.maxPerTask) : 5;
    const dates = eachDate(ctx.rangeStart, ctx.rangeEnd).filter((date) => !isWeekend(date));
    const people = ctx.people.filter((person) => person.active !== false && !isZzName(person.name));
    const rows = [];
    const committed = [];
    for (const task of input.tasks || []) {
        if (isZzName(task.name) || isZzName(task.project_name)) continue;
        const remaining = remainingHours(task, ctx);
        if (remaining <= 0) continue;
        const window = windowFor(task, ctx);
        if (!window) continue;
        const plan = [];
        const used = new Set();
        let left = remaining;
        while (left > 0.05 && plan.length < 3) {
            let best = null;
            for (const date of dates) {
                if (date < window.start || date > window.end) continue;
                for (const person of people) {
                    const slot = keyOf(person.id, date);
                    if (used.has(slot)) continue;
                    const open = roundHours(dailyCapacity(person) - bookedOn(ctx, person.id, date, committed));
                    const hours = roundHours(Math.min(left, open));
                    if (hours <= 0) continue;
                    const block = placementBlock({ ...ctx, catalogById: ctx.catalogById }, {
                        task: { ...task, remaining_hours: left },
                        talentId: person.id,
                        date,
                        hours,
                        extra: committed,
                    });
                    if (block) continue;
                    const scored = scorePlacement(ctx, task, person, date, committed);
                    const candidate = { person, date, hours, ...scored, personId: person.id };
                    if (better(candidate, best)) best = candidate;
                }
            }
            if (!best) break;
            const placed = {
                task_id: task.id,
                talent_id: best.person.id,
                suggested_date: best.date,
                hours: best.hours,
                score: best.score,
                reason: reasonFor(ctx, task, { ...best, personId: best.person.id }, best.date),
                assigned_date: best.date,
                kind: 'plan',
                slot_key: `${task.id}|${best.date}`,
            };
            plan.push(placed);
            committed.push(placed);
            used.add(keyOf(best.person.id, best.date));
            left = roundHours(left - best.hours);
        }
        const alternatives = [];
        const first = plan[0];
        if (first) {
            const ranked = [];
            for (const person of people) {
                if (String(person.id) === String(first.talent_id)) continue;
                const open = roundHours(dailyCapacity(person) - bookedOn(ctx, person.id, first.suggested_date, committed));
                const hours = roundHours(Math.min(first.hours, open, remaining));
                if (hours <= 0) continue;
                const block = placementBlock(ctx, {
                    task,
                    talentId: person.id,
                    date: first.suggested_date,
                    hours,
                    extra: committed,
                });
                if (block) continue;
                const scored = scorePlacement(ctx, task, person, first.suggested_date, committed);
                ranked.push({ person, hours, scored });
            }
            ranked.sort((a, b) => (better(
                { ...a.scored, person: a.person, continuity: a.scored.continuity, skillScore: a.scored.skillScore, load: a.scored.load, score: a.scored.score },
                { ...b.scored, person: b.person, continuity: b.scored.continuity, skillScore: b.scored.skillScore, load: b.scored.load, score: b.scored.score },
            ) ? -1 : 1));
            ranked.slice(0, 2).forEach((item) => {
                alternatives.push({
                    task_id: task.id,
                    talent_id: item.person.id,
                    suggested_date: first.suggested_date,
                    hours: item.hours,
                    score: item.scored.score,
                    reason: reasonFor(ctx, task, { ...item.scored, personId: item.person.id }, first.suggested_date),
                    kind: 'alternative',
                    slot_key: first.slot_key,
                });
            });
        }
        [...plan, ...alternatives].slice(0, maxPerTask).forEach((row, index) => {
            rows.push({ ...row, rank: index + 1 });
        });
    }
    return rows;
}
