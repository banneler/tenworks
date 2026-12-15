import { pendingCount, requestContextLabel, requestStatusLabel, TIME_REASON_CATEGORIES } from './time-extension.js';
import { ensurePushSubscription, notifyTimeRequest } from './push-client.js';

const CATEGORY_LABEL = Object.fromEntries(TIME_REASON_CATEGORIES);

function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
}

export async function mountTimeRequests({ supabase, element, showModal, showToast, accessToken, userId }) {
    if (!element || !supabase) return;
    void ensurePushSubscription(supabase, userId);
    const [{ data: ops }, requestRes] = await Promise.all([
        supabase.rpc('is_ops'),
        supabase.from('time_extension_requests').select('*').order('created_at', { ascending: false }).limit(40),
    ]);
    const canReview = ops === true;
    const missing = requestRes.error && /does not exist|schema cache|time_extension_requests/i.test(requestRes.error.message || '');
    const requests = requestRes.error ? [] : (requestRes.data || []);
    let context = { talent: new Map(), tasks: new Map(), projects: new Map() };
    if (!missing && requests.length) {
        try { context = await loadRequestContext(supabase, requests); } catch { /* the row still shows hours */ }
    }
    const pending = pendingCount(requests);
    const badge = pending > 0
        ? `<span style="display:inline-block;min-width:1.4rem;padding:0 6px;border-radius:999px;background:var(--primary-gold,#d4af37);color:#1a1a1a;font-size:0.8rem;text-align:center;">${pending}</span>`
        : '';
    const rows = missing
        ? '<p style="padding:12px 16px;color:var(--text-dim);">Time requests will show here after the database update is applied.</p>'
        : (requests.length ? requests.map((row) => requestRow(row, canReview, context)).join('') : '<p style="padding:12px 16px;color:var(--text-dim);">No requests yet.</p>');
    element.innerHTML = `
        <div class="section-card" style="margin-bottom: 20px;">
            <div class="section-card-header" style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
                <h2 class="section-title" style="margin:0;">Requests ${badge}</h2>
            </div>
            <div class="time-requests-list">${rows}</div>
        </div>
    `;
    if (!canReview) return;
    element.querySelectorAll('[data-decision]').forEach((button) => {
        button.addEventListener('click', () => {
            const request = requests.find((row) => String(row.id) === button.dataset.id);
            if (!request) return;
            openReview({ supabase, showModal, showToast, accessToken, request, decision: button.dataset.decision, reload: () => mountTimeRequests({ supabase, element, showModal, showToast, accessToken, userId }) });
        });
    });
}

async function loadRequestContext(supabase, requests) {
    const talentIds = uniqueIds(requests.map((row) => row.talent_id));
    const taskIds = uniqueIds(requests.map((row) => row.task_id));
    const [talentRes, taskRes] = await Promise.all([
        talentIds.length ? supabase.from('shop_talent').select('id, name').in('id', talentIds) : { data: [] },
        taskIds.length ? supabase.from('project_tasks').select('id, name, project_id').in('id', taskIds) : { data: [] },
    ]);
    const tasks = taskRes.data || [];
    const projectIds = uniqueIds([
        ...requests.map((row) => row.project_id),
        ...tasks.map((task) => task.project_id),
    ]);
    const projectRes = projectIds.length
        ? await supabase.from('projects').select('id, name').in('id', projectIds)
        : { data: [] };
    return {
        talent: new Map((talentRes.data || []).map((row) => [String(row.id), row])),
        tasks: new Map(tasks.map((row) => [String(row.id), row])),
        projects: new Map((projectRes.data || []).map((row) => [String(row.id), row])),
    };
}

function uniqueIds(values) {
    return [...new Set(values.filter((value) => value != null).map((value) => String(value)))];
}

function requestRow(row, canReview, context) {
    const pending = row.status === 'pending';
    const task = context.tasks.get(String(row.task_id));
    const project = context.projects.get(String(row.project_id)) || context.projects.get(String(task?.project_id));
    const label = requestContextLabel({
        request: row,
        talent: context.talent.get(String(row.talent_id)),
        task,
        project,
    });
    const actions = canReview && pending ? `
        <div style="display:flex;gap:8px;margin-top:8px;">
            <button type="button" class="btn-primary" data-decision="approve" data-id="${esc(row.id)}">Approve</button>
            <button type="button" class="btn-secondary" data-decision="deny" data-id="${esc(row.id)}">Deny</button>
        </div>` : '';
    return `
        <div class="time-request-row" style="padding:12px 16px;border-top:1px solid var(--border-color);">
            <div style="display:flex;justify-content:space-between;gap:12px;">
                <strong>${esc(label.crew)} · ${esc(label.hours)}h</strong>
                <span style="color:var(--text-dim);font-size:0.85rem;">${esc(requestStatusLabel(row))}</span>
            </div>
            <div style="margin-top:4px;">${esc(label.taskName)}</div>
            <div style="color:var(--text-medium);margin-top:2px;">${esc(label.projectLabel)}</div>
            <div style="color:var(--text-dim);margin-top:4px;">${esc(CATEGORY_LABEL[row.reason_category] || row.reason_category || '')}${row.reason ? ` · ${esc(row.reason)}` : ''}</div>
            ${row.review_note ? `<div style="color:var(--text-dim);margin-top:4px;">${esc(row.review_note)}</div>` : ''}
            ${actions}
        </div>
    `;
}

function openReview({ supabase, showModal, showToast, accessToken, request, decision, reload }) {
    if (decision === 'deny') {
        showModal('Deny request', `
            <label>Note</label>
            <textarea id="review-note" class="form-control" rows="3" placeholder="Why this was denied"></textarea>
        `, async (body) => {
            const note = body.querySelector('#review-note')?.value || '';
            const { error } = await supabase.rpc('review_time_extension', {
                p_request_id: request.id,
                p_decision: 'deny',
                p_note: note,
            });
            if (error) {
                showToast?.(error.message, 'error');
                return false;
            }
            await notifyTimeRequest(accessToken, { request_id: request.id, event: 'reviewed' });
            await reload();
        });
        return;
    }
    showModal('Approve request', `
        <label>Approved hours</label>
        <input id="review-hours" class="form-control" type="number" min="0.5" step="0.5" value="${esc(request.requested_hours)}">
        <label style="display:block;margin-top:10px;">Cause</label>
        <select id="review-cause" class="form-control">
            <option value="internal">Internal</option>
            <option value="external">External</option>
        </select>
        <label style="display:flex;gap:8px;align-items:center;margin-top:10px;">
            <input id="review-co" type="checkbox"> Draft a change order when the cause is external
        </label>
        <label style="display:block;margin-top:10px;">Note</label>
        <textarea id="review-note" class="form-control" rows="3"></textarea>
    `, async (body) => {
        const cause = body.querySelector('#review-cause')?.value;
        const hours = Number(body.querySelector('#review-hours')?.value);
        const note = body.querySelector('#review-note')?.value || '';
        const createOrder = body.querySelector('#review-co')?.checked === true && cause === 'external';
        if (cause !== 'internal' && cause !== 'external') {
            showToast?.('Choose internal or external.', 'error');
            return false;
        }
        if (!Number.isFinite(hours) || hours <= 0) {
            showToast?.('Approved hours must be greater than zero.', 'error');
            return false;
        }
        const { error } = await supabase.rpc('review_time_extension', {
            p_request_id: request.id,
            p_decision: 'approve',
            p_note: note,
            p_cause: cause,
            p_approved_hours: hours,
            p_create_change_order: createOrder,
        });
        if (error) {
            showToast?.(error.message, 'error');
            return false;
        }
        await notifyTimeRequest(accessToken, { request_id: request.id, event: 'reviewed' });
        await reload();
    });
}
