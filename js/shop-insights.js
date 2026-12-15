const FINISHED = new Set(['complete', 'completed']);

export function isoDate(value) {
    if (!value) return '';
    return String(value).slice(0, 10);
}

export function addDays(iso, days) {
    const [year, month, day] = isoDate(iso).split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    date.setUTCDate(date.getUTCDate() + Number(days || 0));
    return date.toISOString().slice(0, 10);
}

export function daysBetween(earlier, later) {
    const start = Date.parse(`${isoDate(earlier)}T00:00:00Z`);
    const end = Date.parse(`${isoDate(later)}T00:00:00Z`);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    return Math.round((end - start) / 86400000);
}

export function shopRunDate(now = new Date()) {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Chicago',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(now);
}

function finished(status) {
    return FINISHED.has(String(status || '').trim().toLowerCase());
}

function insight(partial) {
    return {
        project_id: partial.project_id ?? null,
        kind: partial.kind,
        severity: partial.severity,
        title: partial.title,
        detail: partial.detail,
        evidence: partial.evidence || {},
        change_order_id: partial.change_order_id ?? null,
        dedupe_key: partial.dedupe_key,
    };
}

function dailyCapacity(person) {
    const weekly = Number(person?.hours_per_week);
    return (Number.isFinite(weekly) && weekly > 0 ? weekly : 40) / 5;
}

function isOff(availability, talentId, date) {
    return (availability || []).some((row) => (
        String(row.talent_id) === String(talentId)
        && isoDate(row.date) === date
        && ['pto', 'unavailable'].includes(String(row.status || '').trim().toLowerCase())
    ));
}

export function findShopIssues(input = {}) {
    const today = isoDate(input.today);
    const projects = input.projects || [];
    const tasks = input.tasks || [];
    const assignments = input.assignments || [];
    const talent = input.talent || [];
    const availability = input.availability || [];
    const bom = input.bom || [];
    const dateChanges = input.dateChanges || [];
    const changeOrders = input.changeOrders || [];
    const timeRequests = input.timeRequests || [];
    const projectName = new Map(projects.map((project) => [String(project.id), project.name || `Project ${project.id}`]));
    const taskById = new Map(tasks.map((task) => [String(task.id), task]));
    const assignedTaskIds = new Set(assignments.map((row) => String(row.task_id)));
    const issues = [];

    for (const task of tasks) {
        if (finished(task.status)) continue;
        const end = isoDate(task.end_date);
        if (end && end < today) {
            issues.push(insight({
                project_id: task.project_id,
                kind: 'task_past_end',
                severity: 'high',
                title: `${task.name || 'Task'} is past its end date`,
                detail: `${projectName.get(String(task.project_id)) || 'Project'} · ended ${end}, still ${task.status || 'open'}.`,
                evidence: { task_id: task.id, end_date: end, status: task.status || null },
                dedupe_key: `task_past_end:${task.project_id}:${task.id}`,
            }));
        }
        if (!task.trade_id) {
            issues.push(insight({
                project_id: task.project_id,
                kind: 'task_no_trade',
                severity: 'low',
                title: `${task.name || 'Task'} has no trade`,
                detail: `${projectName.get(String(task.project_id)) || 'Project'} · no function assigned.`,
                evidence: { task_id: task.id },
                dedupe_key: `task_no_trade:${task.project_id}:${task.id}`,
            }));
        }
        const start = isoDate(task.start_date);
        if (start && start >= today && start <= addDays(today, 7) && !assignedTaskIds.has(String(task.id))) {
            const soon = start <= today;
            issues.push(insight({
                project_id: task.project_id,
                kind: 'task_unassigned',
                severity: soon ? 'high' : 'med',
                title: `${task.name || 'Task'} has nobody assigned`,
                detail: `${projectName.get(String(task.project_id)) || 'Project'} · starts ${start}.`,
                evidence: { task_id: task.id, start_date: start },
                dedupe_key: `task_unassigned:${task.project_id}:${task.id}`,
            }));
        }
        if (task.dependency_task_id) {
            const predecessor = taskById.get(String(task.dependency_task_id));
            const predEnd = isoDate(predecessor?.end_date);
            if (start && predEnd && start < predEnd) {
                issues.push(insight({
                    project_id: task.project_id,
                    kind: 'dependency_overlap',
                    severity: 'high',
                    title: `${task.name || 'Task'} starts before ${predecessor.name || 'its predecessor'} ends`,
                    detail: `Starts ${start}. ${predecessor.name || 'Predecessor'} ends ${predEnd}.`,
                    evidence: { task_id: task.id, predecessor_id: predecessor.id, start_date: start, predecessor_end: predEnd },
                    dedupe_key: `dependency_overlap:${task.project_id}:${task.id}`,
                }));
            }
        }
        const estimated = Number(task.estimated_hours);
        const actual = Number(task.actual_hours);
        if (Number.isFinite(estimated) && estimated > 0 && Number.isFinite(actual) && actual > estimated) {
            issues.push(insight({
                project_id: task.project_id,
                kind: 'task_hours_over',
                severity: actual >= estimated * 1.2 ? 'high' : 'med',
                title: `${task.name || 'Task'} is over its hours`,
                detail: `${actual}h logged against ${estimated}h estimated.`,
                evidence: { task_id: task.id, actual_hours: actual, estimated_hours: estimated },
                dedupe_key: `task_hours_over:${task.project_id}:${task.id}`,
            }));
        }
    }

    for (const project of projects) {
        if (finished(project.status)) continue;
        const openTasks = tasks.filter((task) => String(task.project_id) === String(project.id) && !finished(task.status));
        const end = isoDate(project.end_date);
        if (end && openTasks.length && end <= addDays(today, 7)) {
            issues.push(insight({
                project_id: project.id,
                kind: 'project_end_soon',
                severity: end < today ? 'high' : 'med',
                title: `${project.name || 'Project'} ends ${end < today ? 'past due' : 'within 7 days'}`,
                detail: `${openTasks.length} open task${openTasks.length === 1 ? '' : 's'}. End date ${end}.`,
                evidence: { end_date: end, open_tasks: openTasks.length },
                dedupe_key: `project_end_soon:${project.id}`,
            }));
        }
        let estimated = 0;
        let actual = 0;
        let comparable = false;
        for (const task of tasks.filter((row) => String(row.project_id) === String(project.id))) {
            const est = Number(task.estimated_hours);
            const act = Number(task.actual_hours);
            if (Number.isFinite(est) && est > 0) {
                estimated += est;
                actual += Number.isFinite(act) && act > 0 ? act : 0;
                comparable = true;
            }
        }
        if (comparable && actual > estimated) {
            issues.push(insight({
                project_id: project.id,
                kind: 'project_hours_over',
                severity: 'high',
                title: `${project.name || 'Project'} labor is over estimate`,
                detail: `${actual}h logged against ${estimated}h estimated across its tasks.`,
                evidence: { actual_hours: actual, estimated_hours: estimated },
                dedupe_key: `project_hours_over:${project.id}`,
            }));
        }
        if (project.material_budget != null && project.actual_material_spend != null) {
            const budget = Number(project.material_budget);
            const spend = Number(project.actual_material_spend);
            if (Number.isFinite(budget) && Number.isFinite(spend) && spend > budget) {
                issues.push(insight({
                    project_id: project.id,
                    kind: 'material_over_budget',
                    severity: 'high',
                    title: `${project.name || 'Project'} materials are over budget`,
                    detail: `$${spend} spent against a $${budget} material budget.`,
                    evidence: { material_budget: budget, actual_material_spend: spend },
                    dedupe_key: `material_over_budget:${project.id}`,
                }));
            }
        }
    }

    const windowEnd = addDays(today, 7);
    const byPersonDay = new Map();
    for (const row of assignments) {
        const date = isoDate(row.assigned_date);
        if (!date || date < today || date > windowEnd) continue;
        const person = talent.find((member) => String(member.id) === String(row.talent_id));
        if (!person) continue;
        const key = `${person.id}:${date}`;
        const bucket = byPersonDay.get(key) || { person, date, hours: 0, project_id: null };
        const hours = Number(row.hours);
        bucket.hours += Number.isFinite(hours) && hours > 0 ? hours : 0;
        const task = taskById.get(String(row.task_id));
        if (!bucket.project_id && task?.project_id) bucket.project_id = task.project_id;
        byPersonDay.set(key, bucket);
    }
    for (const bucket of byPersonDay.values()) {
        const off = isOff(availability, bucket.person.id, bucket.date);
        const capacity = off ? 0 : dailyCapacity(bucket.person);
        if (bucket.hours > capacity) {
            issues.push(insight({
                project_id: bucket.project_id,
                kind: 'crew_over_capacity',
                severity: off || bucket.hours > capacity + 2 ? 'high' : 'med',
                title: `${bucket.person.name || 'Crew'} is over capacity on ${bucket.date}`,
                detail: off
                    ? `${bucket.hours}h booked on a PTO or unavailable day.`
                    : `${bucket.hours}h booked against ${capacity}h (${bucket.person.hours_per_week || 40}h / 5).`,
                evidence: { talent_id: bucket.person.id, date: bucket.date, hours: bucket.hours, capacity, off },
                dedupe_key: `crew_over_capacity:${bucket.person.id}:${bucket.date}`,
            }));
        }
    }

    for (const line of bom) {
        const required = Number(line.qty_required);
        const allocated = Number(line.qty_allocated);
        if (!Number.isFinite(required) || required <= 0) continue;
        if (!Number.isFinite(allocated) || allocated >= required) continue;
        if (String(line.status || '').toLowerCase() === 'pulled') continue;
        issues.push(insight({
            project_id: line.project_id,
            kind: 'bom_short',
            severity: 'med',
            title: 'Material is short of what the job needs',
            detail: `${allocated} allocated of ${required} required.`,
            evidence: { bom_id: line.id, qty_allocated: allocated, qty_required: required },
            dedupe_key: `bom_short:${line.project_id}:${line.id}`,
        }));
    }

    for (const change of dateChanges) {
        const cause = String(change.cause || '').trim();
        if (!cause) {
            issues.push(insight({
                project_id: change.project_id,
                kind: 'date_change_no_cause',
                severity: 'med',
                title: 'A date change has no cause',
                detail: `${projectName.get(String(change.project_id)) || 'Project'} · ${change.field_changed || 'date'} was moved without internal or external.`,
                evidence: { date_change_id: change.id, field_changed: change.field_changed || null },
                dedupe_key: `date_change_no_cause:${change.project_id}:${change.id}`,
            }));
        } else if (cause === 'external' && !change.change_order_id) {
            issues.push(insight({
                project_id: change.project_id,
                kind: 'external_change_no_co',
                severity: 'high',
                title: 'An external date change has no change order',
                detail: `${projectName.get(String(change.project_id)) || 'Project'} · ${change.field_changed || 'date'} moved for an external cause.`,
                evidence: { date_change_id: change.id, field_changed: change.field_changed || null },
                dedupe_key: `external_change_no_co:${change.project_id}:${change.id}`,
            }));
        }
    }

    for (const order of changeOrders) {
        const status = String(order.status || '');
        if (status !== 'pending' && status !== 'pending_approval') continue;
        const age = daysBetween(order.created_at, today);
        if (age == null || age <= 5) continue;
        issues.push(insight({
            project_id: order.project_id,
            kind: 'change_order_stale',
            severity: age > 14 ? 'high' : 'med',
            title: `Change order waiting ${age} days`,
            detail: `${projectName.get(String(order.project_id)) || 'Project'} · status ${status}.`,
            evidence: { change_order_id: order.id, status },
            change_order_id: order.id,
            dedupe_key: `change_order_stale:${order.project_id}:${order.id}`,
        }));
    }

    for (const request of timeRequests) {
        if (request.status !== 'pending') continue;
        const age = daysBetween(request.created_at, today);
        if (age == null || age <= 1) continue;
        issues.push(insight({
            project_id: request.project_id,
            kind: 'time_request_stale',
            severity: age > 3 ? 'high' : 'med',
            title: `More-time request waiting ${age} days`,
            detail: `${projectName.get(String(request.project_id)) || 'Project'} · still pending.`,
            evidence: { time_request_id: request.id },
            dedupe_key: `time_request_stale:${request.project_id}:${request.id}`,
        }));
    }

    return issues;
}

export function fallbackSummary(findings) {
    const rows = (findings || []).filter((row) => row.kind !== 'summary');
    if (!rows.length) return 'No shop issues this morning.';
    const high = rows.filter((row) => row.severity === 'high').length;
    return `${rows.length} open shop issue${rows.length === 1 ? '' : 's'}, ${high} high. Review the list below.`;
}

export function shopBriefingPrompt({ persona, voice, instructions, findings }) {
    const lines = (findings || [])
        .filter((row) => row.kind !== 'summary')
        .map((row) => `- [${row.severity}] ${row.title}: ${row.detail}`)
        .join('\n') || 'No issues.';
    return [
        persona || 'You are the shop lead at TenWorks in Wichita.',
        `Voice: ${voice || 'Plain and specific.'}`,
        instructions || 'Summarize only the issues listed. Do not invent work.',
        '',
        'These issues were already found by shop rules. Do not add, remove, or change them. Write one short paragraph for the 6 AM shop meeting.',
        '',
        lines,
        '',
        'Return JSON {"summary":"..."} only.',
    ].join('\n');
}

export function summaryFromModel(text) {
    if (!text) return '';
    try {
        const parsed = JSON.parse(text);
        const summary = String(parsed?.summary || '').trim();
        return summary;
    } catch {
        return '';
    }
}

export function stableStringify(value) {
    if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
    if (value && typeof value === 'object') {
        const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
        return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

function evidenceChanged(existing, finding) {
    return stableStringify(existing.evidence || {}) !== stableStringify(finding.evidence || {});
}

export function planInsightWrites(existingRows, findings, runDate) {
    const known = new Map((existingRows || []).map((row) => [row.dedupe_key, row]));
    const inserts = [];
    const updates = [];
    for (const finding of findings || []) {
        const prev = known.get(finding.dedupe_key);
        if (!prev) {
            inserts.push({ ...finding, run_date: runDate, status: 'open' });
            continue;
        }
        if (finding.kind === 'summary') {
            updates.push(replacement(prev, finding, runDate));
            continue;
        }
        const material = prev.severity !== finding.severity || evidenceChanged(prev, finding);
        if (!material) continue;
        updates.push(replacement(prev, finding, runDate));
    }
    return { inserts, updates };
}

function replacement(prev, finding, runDate) {
    return {
        id: prev.id,
        title: finding.title,
        detail: finding.detail,
        severity: finding.severity,
        evidence: finding.evidence,
        status: 'open',
        generated_at: new Date().toISOString(),
        run_date: runDate,
    };
}
