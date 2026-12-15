import { approvalGroups, weekStartMonday } from './time-entries.js';

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function addDays(iso, days) {
    const [year, month, day] = String(iso).slice(0, 10).split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
}

export async function mountTimeApprovals({ supabase, element, showToast, people = [] }) {
    if (!element) return;
    let week = weekStartMonday(new Date().toISOString().slice(0, 10));

    const draw = async () => {
        const end = addDays(week, 6);
        const { data, error } = await supabase
            .from('time_entries')
            .select('id, talent_id, task_id, project_id, work_date, hours, notes, status, start_at, end_at')
            .eq('status', 'submitted')
            .gte('work_date', week)
            .lte('work_date', end)
            .order('work_date');
        if (error) {
            element.innerHTML = `<div class="talent-modal-empty">${escapeHtml(error.message)}</div>`;
            return;
        }
        const groups = approvalGroups(data || [], people);
        const rows = groups.map((group) => {
            const lines = group.entries.map((entry) => `
                <li>
                    ${escapeHtml(entry.work_date)} · ${escapeHtml(entry.hours)}h
                    ${entry.notes ? `· ${escapeHtml(entry.notes)}` : ''}
                    <button type="button" class="btn-primary" data-time-review="${escapeHtml(entry.id)}" data-decision="approve">Approve</button>
                    <button type="button" class="btn-secondary" data-time-review="${escapeHtml(entry.id)}" data-decision="reject">Reject</button>
                </li>`).join('');
            return `<section class="talent-time-week">
                <h3>${escapeHtml(group.name)} · week of ${escapeHtml(group.weekStart)} · ${escapeHtml(group.hours)}h</h3>
                <ul>${lines}</ul>
            </section>`;
        }).join('');
        element.innerHTML = `
            <div class="talent-time-approvals">
                <div class="talent-time-approvals-head">
                    <strong>Time to approve</strong>
                    <span>Week of ${escapeHtml(week)}</span>
                    <button type="button" id="time-week-prev" class="btn-secondary">Previous</button>
                    <button type="button" id="time-week-next" class="btn-secondary">Next</button>
                </div>
                ${rows || '<div class="talent-modal-empty">Nothing submitted this week.</div>'}
            </div>`;
        element.querySelector('#time-week-prev')?.addEventListener('click', () => {
            week = addDays(week, -7);
            draw();
        });
        element.querySelector('#time-week-next')?.addEventListener('click', () => {
            week = addDays(week, 7);
            draw();
        });
        element.querySelectorAll('[data-time-review]').forEach((button) => {
            button.addEventListener('click', async () => {
                button.disabled = true;
                const { error: reviewError } = await supabase.rpc('review_time_entry', {
                    p_entry_id: button.dataset.timeReview,
                    p_decision: button.dataset.decision,
                });
                if (reviewError) {
                    button.disabled = false;
                    showToast?.(reviewError.message, 'error');
                    return;
                }
                showToast?.(button.dataset.decision === 'approve' ? 'Time approved.' : 'Time rejected.');
                draw();
            });
        });
    };
    await draw();
}
