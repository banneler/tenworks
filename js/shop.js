import {
    SUPABASE_URL,
    SUPABASE_ANON_KEY,
    setupModalListeners,
    showModal,
    hideModal,
    setupUserMenuAndAuth,
    loadSVGs,
    setupGlobalSearch,
    runWhenNavReady,
    hideGlobalLoader,
    showToast,
    invokeApi
} from './shared_constants.js';
import { projectNeedsClientSummary } from './client-summary.js';
import { mountTimeRequests } from './time-requests-ui.js';

document.addEventListener("DOMContentLoaded", async () => {
    const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

    let state = {
        currentUser: null,
        task_assignments: [],
        project_tasks: [],
        projects: [],
        shop_talent: [],
        talent_availability: []
    };

    const prodTasksList = document.getElementById("production-tasks-list");
    const ptoList = document.getElementById("pto-list");
    const overdueList = document.getElementById("overdue-projects-list");
    const staleList = document.getElementById("stale-projects-list");
    const refreshBtn = document.getElementById("shop-refresh-btn");

    async function loadAllData() {
        if (!state.currentUser) {
            hideGlobalLoader();
            return;
        }

        if (prodTasksList) prodTasksList.innerHTML = '<p class="my-tasks-empty text-sm" style="color: var(--text-medium); padding: 1rem;">Loading tasks...</p>';
        
        try {
            const [assignmentsRes, tasksRes, projectsRes, talentRes, availRes] = await Promise.all([
                supabase.from('task_assignments').select('*'),
                supabase.from('project_tasks').select('*'),
                supabase.from('projects').select('*'),
                supabase.from('shop_talent').select('*').eq('active', true),
                supabase.from('talent_availability').select('*')
            ]);

            state.task_assignments = assignmentsRes.data || [];
            state.project_tasks = tasksRes.data || [];
            state.projects = projectsRes.data || [];
            state.shop_talent = talentRes.data || [];
            state.talent_availability = availRes.data || [];

        } catch (error) {
            console.error("Error loading shop data:", error);
            showToast("Failed to load shop data", "error");
        } finally {
            hideGlobalLoader();
        }
        
        renderDashboard();
        void loadShopBriefing();
        void mountTimeRequests({
            supabase,
            element: document.getElementById('time-requests-panel'),
            showModal,
            showToast,
            accessToken: state.accessToken,
            userId: state.currentUser?.id,
        });
    }

    async function loadShopBriefing() {
        const summaryEl = document.getElementById('shop-briefing-summary');
        const listEl = document.getElementById('shop-briefing-list');
        const refresh = document.getElementById('shop-briefing-refresh');
        if (!summaryEl || !listEl) return;
        const { data: ops } = await supabase.rpc('is_ops');
        if (refresh) refresh.hidden = ops !== true;
        const { data, error } = await supabase
            .from('shop_insights')
            .select('id, project_id, kind, severity, title, detail, status, generated_at')
            .eq('status', 'open')
            .order('generated_at', { ascending: false })
            .limit(80);
        if (error) {
            const missing = /does not exist|schema cache|shop_insights/i.test(error.message || '');
            summaryEl.textContent = missing
                ? 'The shop briefing will show here after the database update is applied.'
                : 'The shop briefing could not be loaded.';
            listEl.innerHTML = '';
            return;
        }
        const rows = data || [];
        const summary = rows.find((row) => row.kind === 'summary');
        const issues = rows.filter((row) => row.kind !== 'summary');
        summaryEl.textContent = summary?.detail || (issues.length ? 'Open issues are listed below.' : 'No open shop issues.');
        listEl.innerHTML = issues.map((row) => shopInsightRow(row)).join('');
        listEl.querySelectorAll('[data-insight-status]').forEach((button) => {
            button.addEventListener('click', async () => {
                const { error: updateError } = await supabase
                    .from('shop_insights')
                    .update({ status: button.dataset.insightStatus })
                    .eq('id', button.dataset.id);
                if (updateError) {
                    showToast(updateError.message, 'error');
                    return;
                }
                await loadShopBriefing();
            });
        });
    }

    function shopInsightRow(row) {
        const project = state.projects.find((item) => String(item.id) === String(row.project_id));
        const link = project
            ? `<a href="projects.html?id=${encodeURIComponent(project.id)}">${escHtml(project.name)}</a>`
            : '';
        return `
            <div style="padding: 10px 0; border-top: 1px solid var(--border-color);">
                <div style="display:flex; justify-content:space-between; gap:12px; align-items:center;">
                    <strong>${escHtml(row.title)}</strong>
                    <span style="font-size:0.75rem; letter-spacing:0.04em; text-transform:uppercase; color:${row.severity === 'high' ? 'var(--danger-red)' : row.severity === 'med' ? 'var(--warning-yellow)' : 'var(--text-dim)'};">${escHtml(row.severity)}</span>
                </div>
                <div style="color:var(--text-medium); margin-top:4px;">${escHtml(row.detail || '')}</div>
                <div style="display:flex; gap:8px; align-items:center; margin-top:8px; flex-wrap:wrap;">
                    ${link}
                    <button type="button" class="btn-secondary" data-insight-status="ack" data-id="${escHtml(row.id)}">Ack</button>
                    <button type="button" class="btn-secondary" data-insight-status="dismissed" data-id="${escHtml(row.id)}">Dismiss</button>
                </div>
            </div>`;
    }

    function renderDashboard() {
        renderProductionTasks();
        renderPTO();
        renderOverdueProjects();
        renderStaleProjects();
        renderMetrics();
    }

    function getAssignmentBookedHours(assignment) {
        const explicit = Number(assignment?.hours);
        if (Number.isFinite(explicit) && explicit > 0) return explicit;

        const task = state.project_tasks.find(t => String(t.id) === String(assignment?.task_id));
        const est = Number(task?.estimated_hours);
        const normalized = Number.isFinite(est) && est > 0 ? est : 8;
        if (task) return Math.min(normalized, 8);
        return 0;
    }

    function renderMetrics() {
        const activeProjects = state.projects.filter(p => p.status !== 'Completed');
        const overdueProjects = activeProjects.filter(p => p.end_date && dayjs(p.end_date).isBefore(dayjs(), 'day'));
        
        const staleProjects = activeProjects.filter(projectNeedsClientSummary);

        document.getElementById('metric-active-projects').textContent = activeProjects.length;
        document.getElementById('metric-overdue').textContent = overdueProjects.length;
        setOverdueCaption(document.getElementById('metric-overdue'), overdueProjects);
        document.getElementById('metric-stale').textContent = staleProjects.length;

        // Capacity
        const DEFAULT_HOURS_PER_WEEK = 40;
        const weekStart = dayjs().startOf('week');
        const weekEnd = weekStart.add(6, 'day');
        const weekStartStr = weekStart.format('YYYY-MM-DD');
        const weekEndStr = weekEnd.format('YYYY-MM-DD');

        const totalCapacity = state.shop_talent.reduce((sum, t) => sum + (Number(t.hours_per_week) || DEFAULT_HOURS_PER_WEEK), 0);
        const weekAssignments = state.task_assignments.filter(a => {
            const assigned = dayjs(String(a?.assigned_date || '').slice(0, 10));
            return assigned.isValid() && !assigned.isBefore(weekStart, 'day') && !assigned.isAfter(weekEnd, 'day');
        });
        const totalLoad = weekAssignments.reduce((sum, a) => sum + getAssignmentBookedHours(a), 0);

        const pct = totalCapacity > 0 ? Math.round((totalLoad / totalCapacity) * 100) : 0;
        const barPct = totalCapacity > 0 ? Math.min((totalLoad / totalCapacity) * 100, 100) : 0;

        document.getElementById('metric-capacity').textContent = `${pct}%`;
        setLoadCaption(document.getElementById('metric-capacity'), totalLoad, totalCapacity, weekAssignments.length, state.task_assignments);
        const capBar = document.getElementById('metric-capacity-bar');
        if (capBar) {
            capBar.style.width = `${barPct}%`;
            capBar.style.backgroundColor = pct > 100 ? 'var(--danger-red)' : (pct > 85 ? 'var(--warning-yellow)' : 'var(--primary-blue)');
        }
    }

    function renderProductionTasks() {
        if (!prodTasksList) return;
        prodTasksList.innerHTML = "";
        
        const startOfToday = new Date();
        startOfToday.setHours(0, 0, 0, 0);
        const todayStr = startOfToday.toISOString().split('T')[0];
        const todayAssignments = state.task_assignments.filter(a => a.assigned_date === todayStr);

        if (todayAssignments.length > 0) {
            todayAssignments.forEach(assignment => {
                const task = state.project_tasks.find(t => t.id === assignment.task_id);
                if (!task) return;
                const project = state.projects.find(p => p.id === task.project_id);
                const projectName = project ? project.name : 'Unknown Project';
                const talent = state.shop_talent.find(t => t.id === assignment.talent_id);
                const talentName = talent ? talent.name : '';
                
                const item = document.createElement("div");
                item.className = `task-item`;
                item.innerHTML = `
                    <div class="task-due">${getAssignmentBookedHours(assignment)}h</div>
                    <div class="task-content">
                        <div class="task-linked"><a href="projects.html?id=${task.project_id}" class="contact-name-link">${projectName}</a>${talentName ? ` (${talentName})` : ''}</div>
                        <div class="task-description">${task.name} <span style="color:var(--text-dim); font-size:0.8rem;">- ${task.status || 'Pending'}</span></div>
                    </div>
                    <div class="task-actions">
                        <a href="schedule.html?project_id=${task.project_id}" class="btn-secondary btn-icon-only" title="View Schedule"><i class="fa-solid fa-calendar"></i></a>
                    </div>
                `;
                prodTasksList.appendChild(item);
            });
        } else {
            prodTasksList.innerHTML = '<div class="empty-state"><strong>Shop is clear today</strong><p>No tasks are assigned for today.</p></div>';
        }
    }

    function renderPTO() {
        if (!ptoList) return;
        ptoList.innerHTML = "";

        const todayStr = dayjs().format('YYYY-MM-DD');
        const upcomingPTO = state.talent_availability
            .filter(a => a.status === 'PTO' && a.date >= todayStr)
            .sort((a, b) => new Date(a.date) - new Date(b.date));

        if (upcomingPTO.length > 0) {
            upcomingPTO.forEach(pto => {
                const talent = state.shop_talent.find(t => t.id === pto.talent_id);
                const talentName = talent ? talent.name : 'Unknown';
                const isToday = pto.date === todayStr;
                
                const item = document.createElement("div");
                item.className = `task-item ${isToday ? 'past-due' : ''}`;
                item.innerHTML = `
                    <div class="task-due" style="${isToday ? 'color: var(--danger-red);' : ''}">${dayjs(pto.date).format('MMM D')}</div>
                    <div class="task-content">
                        <div class="task-linked">${talentName}</div>
                        <div class="task-description">Time Off (PTO)</div>
                    </div>
                    <div class="task-actions">
                        <a href="talent.html" class="btn-secondary btn-icon-only" title="View Talent Matrix"><i class="fa-solid fa-users"></i></a>
                    </div>
                `;
                ptoList.appendChild(item);
            });
        } else {
            ptoList.innerHTML = '<div class="empty-state"><strong>No time off on the books</strong><p>Upcoming PTO will show up here.</p></div>';
        }
    }

    function renderOverdueProjects() {
        if (!overdueList) return;
        overdueList.innerHTML = "";

        const overdueProjects = state.projects
            .filter(p => p.status !== 'Completed' && p.end_date && dayjs(p.end_date).isBefore(dayjs(), 'day'))
            .sort((a, b) => new Date(a.end_date) - new Date(b.end_date));

        if (overdueProjects.length > 0) {
            overdueProjects.forEach(project => {
                const item = document.createElement("div");
                item.className = `task-item past-due`;
                const days = dayjs().startOf('day').diff(dayjs(project.end_date), 'day');
                item.innerHTML = `
                    <div class="task-due">${dayjs(project.end_date).format('MMM D')}</div>
                    <div class="task-content">
                        <div class="task-linked"><a href="projects.html?project_id=${project.id}" class="contact-name-link">${escHtml(project.name)}</a></div>
                        <div class="task-description">Status: ${escHtml(project.status || 'Active')} <span class="overdue-days-badge">${days}d overdue</span></div>
                    </div>
                    <div class="task-actions">
                        <a href="schedule.html?project_id=${project.id}" class="btn-secondary btn-icon-only" title="View Schedule" aria-label="View schedule"><i class="fa-solid fa-calendar"></i></a>
                    </div>
                `;
                overdueList.appendChild(item);
            });
        } else {
            overdueList.innerHTML = '<div class="empty-state"><strong>Nothing overdue</strong><p>Active projects are still inside their end dates.</p></div>';
        }
    }

    function renderStaleProjects() {
        if (!staleList) return;
        staleList.innerHTML = "";

        const staleProjects = state.projects
            .filter(projectNeedsClientSummary)
            .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

        if (staleProjects.length > 0) {
            staleProjects.forEach(project => {
                const item = document.createElement("div");
                item.className = `task-item`;
                item.innerHTML = `
                    <div class="task-due" style="color: var(--warning-yellow);">Missing</div>
                    <div class="task-content">
                        <div class="task-linked"><a href="projects.html?id=${project.id}" class="contact-name-link">${project.name}</a></div>
                        <div class="task-description">Needs a client summary</div>
                    </div>
                    <div class="task-actions">
                        <a href="projects.html?id=${project.id}" class="btn-secondary btn-icon-only" title="Update Project"><i class="fa-solid fa-pen"></i></a>
                    </div>
                `;
                staleList.appendChild(item);
            });
        } else {
            staleList.innerHTML = '<div class="empty-state"><strong>Client summaries are in good shape</strong><p>Every active project has one for the status page.</p></div>';
        }
    }

    if (refreshBtn) {
        refreshBtn.addEventListener("click", async () => {
            refreshBtn.disabled = true;
            refreshBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Refreshing...';
            await loadAllData();
            refreshBtn.disabled = false;
            refreshBtn.innerHTML = '<i class="fas fa-sync-alt"></i> Refresh';
        });
    }

    // --- Initialization ---
    async function init() {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) {
            window.location.href = 'index.html';
            return;
        }
        state.currentUser = session.user;
        state.accessToken = session.access_token || '';

        runWhenNavReady(() => {
            setupUserMenuAndAuth(supabase, state);
            loadSVGs();
            setupGlobalSearch(supabase, state.currentUser);
            setupModalListeners();
        });

        await loadAllData();
        const briefingRefresh = document.getElementById('shop-briefing-refresh');
        if (briefingRefresh) {
            briefingRefresh.addEventListener('click', async () => {
                briefingRefresh.disabled = true;
                briefingRefresh.textContent = 'Refreshing…';
                const { error } = await invokeApi(supabase, 'get-shop-briefing');
                briefingRefresh.disabled = false;
                briefingRefresh.textContent = 'Refresh now';
                if (error) {
                    showToast(error.message, 'error');
                    return;
                }
                await loadShopBriefing();
            });
        }
    }

    init();
});

// --- Dashboard captions (shared logic with mobile.js) ---
function escHtml(v) { return String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function captionFor(el, id) {
    if (!el) return null;
    let cap = document.getElementById(id);
    if (!cap) {
        cap = document.createElement('div'); cap.id = id; cap.className = 'metric-caption';
        (el.closest('.metric-card, .mobile-metric-card') || el.parentElement).appendChild(cap);
    }
    return cap;
}
function setLoadCaption(el, load, capacity, weekCount, allAssignments) {
    const cap = captionFor(el, 'metric-capacity-caption'); if (!cap) return;
    if (weekCount > 0) { cap.textContent = `${Math.round(load)}h booked of ${Math.round(capacity)}h capacity`; return; }
    const last = (allAssignments || []).map(a => String(a.assigned_date || '').slice(0, 10)).filter(Boolean).sort().pop();
    cap.textContent = last ? `Nothing booked this week · last booking ${dayjs(last).format('MMM D')}` : 'Nothing booked yet';
}
function setOverdueCaption(el, overdue) {
    const cap = captionFor(el, 'metric-overdue-caption'); if (!cap) return;
    if (!overdue.length) { cap.textContent = 'All on track'; return; }
    const worst = Math.max(...overdue.map(p => dayjs().startOf('day').diff(dayjs(p.end_date), 'day')));
    const recent = overdue.filter(p => dayjs().startOf('day').diff(dayjs(p.end_date), 'day') <= 14).length;
    cap.textContent = `${recent} slipped in last 2 wks · oldest ${worst}d`;
}
