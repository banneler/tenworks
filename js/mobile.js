import { SUPABASE_URL, SUPABASE_ANON_KEY, hideGlobalLoader } from './shared_constants.js';
import { groupLeaderTaskCards } from './mobile-tasks.js';
import { crewMobileRole, latestRequestForAssignment, needsMoreTime, requestStatusLabel, TIME_REASON_CATEGORIES, validateTimeRequest } from './time-extension.js';
import { blockDirectHours, canEditEntry, hoursForNeedMoreTime, runningTimer, todayTotal, validateManualHours } from './time-entries.js';
import { ensurePushSubscription, notifyTimeRequest } from './push-client.js';

console.log("Mobile JS starting...");

const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const dayjs = window.dayjs;

let state = {
    user: null,
    profile: null,
    talentRecord: null,
    isLeader: false,
    tasks: [],
    assignments: [],
    projects: [],
    team: [],
    availability: [],
    bom: [],
    timeRequests: [],
    timeEntries: [],
    accessToken: ''
};

document.addEventListener('DOMContentLoaded', async () => {
    console.log("DOM loaded, initializing mobile app...");
    // Register SW for PWA
    // Offline indicator: the app shell works offline, but data needs a connection.
    const offlineBar = document.createElement('div');
    offlineBar.id = 'offline-bar';
    offlineBar.textContent = 'Offline. Showing the last loaded screen; changes need a connection.';
    offlineBar.style.cssText = 'display:none;position:fixed;top:0;left:0;right:0;z-index:3000;padding:calc(6px + env(safe-area-inset-top)) 12px 6px;background:#b45309;color:#fff;font-size:13px;text-align:center;';
    document.body.appendChild(offlineBar);
    const syncOnline = () => { offlineBar.style.display = navigator.onLine ? 'none' : 'block'; };
    window.addEventListener('online', syncOnline); window.addEventListener('offline', syncOnline); syncOnline();
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('/sw.js').catch(err => console.error('SW registration failed:', err));
    }

    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();

    if (sessionError) {
        hideGlobalLoader();
        console.error("Session Error:", sessionError);
        alert("Session error: " + sessionError.message);
        return;
    }
    
    const session = sessionData?.session;
    if (!session || !session.user) {
        console.log("No valid session, redirecting to index.html");
        window.location.href = 'index.html';
        return;
    }
    state.user = session.user;
    state.accessToken = session.access_token || '';
    void ensurePushSubscription(supabase, state.user.id);
    console.log("User authenticated:", state.user.email);

    document.getElementById('mobile-user-menu').addEventListener('click', async (e) => {
        e.stopPropagation(); // Prevent the document click listener from immediately closing it
        // Toggle a simple dropdown for the user menu in mobile
        let menu = document.getElementById('mobile-dropdown-menu');
        if (!menu) {
            menu = document.createElement('div');
            menu.id = 'mobile-dropdown-menu';
            menu.style.position = 'absolute';
            menu.style.top = '60px';
            menu.style.right = '20px';
            menu.style.background = 'var(--bg-dark)';
            menu.style.border = '1px solid var(--border-color)';
            menu.style.borderRadius = '8px';
            menu.style.padding = '10px';
            menu.style.zIndex = '1000';
            menu.style.boxShadow = '0 4px 12px rgba(0,0,0,0.5)';
            
            menu.innerHTML = `
                <div id="mobile-role-label" style="margin-bottom: 15px; border-bottom: 1px solid var(--border-color); padding-bottom: 10px; font-size: 0.85rem; color: var(--text-dim);">
                    Checking your crew link…
                </div>
                <button id="mobile-logout-btn" class="mobile-logout-btn" style="width: 100%; background: none; border: none; color: var(--danger-red); text-align: left; font-size: 1rem; cursor: pointer;">
                    <i class="fas fa-sign-out-alt"></i> Log Out
                </button>
            `;
            document.body.appendChild(menu);

            document.getElementById('mobile-logout-btn').addEventListener('click', async () => {
                if(confirm('Log out?')) {
                    await supabase.auth.signOut();
                    window.location.href = 'index.html';
                }
            });

            // Close menu if clicking outside
            document.addEventListener('click', (e) => {
                if (!menu.contains(e.target) && !e.target.closest('#mobile-user-menu')) {
                    menu.style.display = 'none';
                }
            });
        } else {
            menu.style.display = menu.style.display === 'none' ? 'block' : 'none';
        }
    });

    // Bottom Nav listener
    document.querySelectorAll('.mobile-bottom-nav .nav-item').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const targetId = e.currentTarget.dataset.target;
            document.querySelectorAll('.mobile-bottom-nav .nav-item').forEach(b => b.classList.remove('active'));
            e.currentTarget.classList.add('active');
            
            document.getElementById('leader-tab-dash').classList.add('hidden');
            document.getElementById('leader-tab-tasks').classList.add('hidden');
            document.getElementById('leader-tab-team').classList.add('hidden');
            document.getElementById(targetId).classList.remove('hidden');
        });
    });

    await loadData();
});

async function loadData() {
    console.log("Starting loadData...");
    // We removed the hardcoded loader from HTML, so we don't need to manipulate it here.
    document.getElementById('view-laborer').classList.add('hidden');
    document.getElementById('view-leader').classList.add('hidden');

    try {
        const { data: talent, error: talentErr } = await supabase.from('shop_talent').select('*').eq('active', true);
        if (talentErr) {
            console.error("Talent Error:", talentErr);
            throw talentErr;
        }
        state.team = talent || [];
        
        state.talentRecord = state.team.find(t => t.auth_user_id && String(t.auth_user_id) === String(state.user.id)) || null;
        const [adminRes, opsRes] = await Promise.all([
            supabase.rpc('is_admin'),
            supabase.rpc('is_ops'),
        ]);
        const role = crewMobileRole(state.talentRecord, { isAdmin: adminRes.data === true, isOps: opsRes.data === true });
        state.isLeader = role.isLeader;
        const roleLabel = document.getElementById('mobile-role-label');
        if (roleLabel) {
            roleLabel.textContent = role.unlinkedMessage
                ? 'This login is not linked to a crew member. Ask an admin to link it on the Talent page.'
                : (role.isLeader ? 'Leader' : 'Laborer');
        }

        // 2. Fetch Tasks & Assignments for Today
        const todayStr = dayjs().format('YYYY-MM-DD');
        console.log("Fetching tasks for today:", todayStr);
        
        const [assignRes, tasksRes, projRes, availRes, bomRes] = await Promise.all([
            supabase.from('task_assignments').select('*'), // Fetch all to calculate weekly load
            supabase.from('project_tasks').select('*'),
            supabase.from('projects').select('*'),
            supabase.from('talent_availability').select('*'),
            supabase.from('project_bom').select('*, inventory_items(id, name, sku, uom, qty_on_hand)')
        ]);

        if (assignRes.error) { console.error("Assign Error:", assignRes.error); throw assignRes.error; }
        if (tasksRes.error) { console.error("Tasks Error:", tasksRes.error); throw tasksRes.error; }
        if (projRes.error) { console.error("Proj Error:", projRes.error); throw projRes.error; }
        if (availRes.error) { console.error("Avail Error:", availRes.error); throw availRes.error; }

        state.assignments = assignRes.data || [];
        state.tasks = tasksRes.data || [];
        state.projects = projRes.data || [];
        state.availability = availRes.data || [];
        state.bom = bomRes?.data || [];
        if (bomRes?.error) console.error('BOM Error:', bomRes.error);
        const requestRes = await supabase.from('time_extension_requests').select('*').order('created_at', { ascending: false }).limit(100);
        state.timeRequests = requestRes.error ? [] : (requestRes.data || []);
        const entryRes = await supabase.from('time_entries').select('*').order('work_date', { ascending: false }).limit(200);
        state.timeEntries = entryRes.error ? [] : (entryRes.data || []);
        
        console.log(`Loaded ${state.assignments.length} assignments, ${state.tasks.length} tasks, ${state.projects.length} projects`);

    } catch (error) {
        hideGlobalLoader();
        console.error("Error loading data:", error);
        alert("Failed to load data: " + error.message);
    } finally {
        console.log("loadData complete");
        hideGlobalLoader();
    }

    if (state.isLeader) {
        console.log("Rendering Leader View");
        document.getElementById('view-leader').classList.remove('hidden');
        document.getElementById('view-leader').style.display = 'block';
        document.getElementById('mobile-bottom-nav').classList.remove('hidden');
        document.getElementById('mobile-bottom-nav').style.display = 'flex';
        renderLeaderView();
    } else {
        console.log("Rendering Laborer View");
        document.getElementById('view-laborer').classList.remove('hidden');
        document.getElementById('view-laborer').style.display = 'block';
        renderLaborerView();
    }
}

function getTaskDetails(taskId) {
    const task = state.tasks.find(t => t.id === taskId);
    if (!task) return null;
    const project = state.projects.find(p => p.id === task.project_id);
    return { task, project };
}

function idsMatch(a, b) {
    return String(a ?? '') === String(b ?? '');
}

function isSameDayValue(dateValue, targetYmd) {
    if (!dateValue) return false;
    const raw = String(dateValue);
    const normalized = raw.length >= 10 ? raw.slice(0, 10) : raw;
    return normalized === targetYmd;
}

function getAssignmentBookedHours(assignment) {
    const explicit = Number(assignment?.hours);
    if (Number.isFinite(explicit) && explicit > 0) return explicit;

    const task = state.tasks.find(t => String(t.id) === String(assignment?.task_id));
    const est = Number(task?.estimated_hours);
    const normalized = Number.isFinite(est) && est > 0 ? est : 8;
    if (task) return Math.min(normalized, 8);
    return 0;
}

function getPendingBomForProject(projectId) {
    if (!projectId) return [];
    return (state.bom || []).filter(b => String(b.project_id) === String(projectId) && b.status !== 'Pulled');
}

function renderMaterialsStrip(projectId, { collapsed = false } = {}) {
    const lines = getPendingBomForProject(projectId);
    if (!lines.length) {
        return `<div class="mobile-materials-strip" style="margin-top:10px;padding-top:8px;border-top:1px solid var(--border-color);"><div style="font-size:0.75rem;color:var(--text-dim);">Materials: none pending</div></div>`;
    }
    const rows = lines.map(b => {
        const inv = b.inventory_items || {};
        const name = inv.name || 'Item';
        const sku = inv.sku || '';
        const req = Number(b.qty_required) || 0;
        const uom = inv.uom || 'ea';
        const status = b.status || 'Pending';
        return `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px;">
            <div style="min-width:0;">
                <div style="font-size:0.85rem;color:var(--text-bright);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${name}</div>
                <div style="font-size:0.7rem;color:var(--text-dim);">${sku} · ${req} ${uom} · ${status}</div>
            </div>
            <button class="mobile-btn mobile-btn-secondary" style="padding:4px 8px;font-size:0.75rem;flex-shrink:0;" onclick="window.markBomPulled(${b.id})">Mark Pulled</button>
        </div>`;
    }).join('');
    const body = `<div class="mobile-materials-body${collapsed ? ' hidden' : ''}">${rows}</div>`;
    const heading = collapsed
        ? `<button type="button" class="mobile-materials-toggle" aria-expanded="false" onclick="window.toggleTaskMaterials(this)">Materials (${lines.length})</button>`
        : `<div style="font-size:0.75rem;color:var(--primary-gold);font-weight:600;letter-spacing:0.04em;">MATERIALS</div>`;
    return `<div class="mobile-materials-strip" style="margin-top:10px;padding-top:8px;border-top:1px solid var(--border-color);">
        ${heading}
        ${body}
    </div>`;
}

window.toggleTaskMaterials = (button) => {
    const body = button?.nextElementSibling;
    if (!body) return;
    const hidden = body.classList.toggle('hidden');
    button.setAttribute('aria-expanded', hidden ? 'false' : 'true');
};

window.markBomPulled = async (bomId) => {
    const row = (state.bom || []).find(b => String(b.id) === String(bomId));
    if (!row) { alert('BOM line not found.'); return; }
    if (row.status === 'Pulled') return;
    const inv = row.inventory_items || {};
    const qty = Number(row.qty_allocated) > 0 ? Number(row.qty_allocated) : (Number(row.qty_required) || 0);
    const itemId = row.inventory_item_id;
    if (!confirm(`Mark ${inv.name || 'item'} pulled and deduct ${qty} from stock?`)) return;
    const { data: invNow, error: invErr } = await supabase.from('inventory_items').select('qty_on_hand').eq('id', itemId).single();
    if (invErr) { alert('Inventory read failed: ' + invErr.message); return; }
    const newQty = (Number(invNow?.qty_on_hand) || 0) - qty;
    if (newQty < 0 && !confirm(`Warning: stock will go negative (${newQty}). Proceed?`)) return;
    const { error: upInv } = await supabase.from('inventory_items').update({ qty_on_hand: newQty }).eq('id', itemId);
    if (upInv) { alert('Stock update failed: ' + upInv.message); return; }
    const { error: upBom } = await supabase.from('project_bom').update({ status: 'Pulled' }).eq('id', bomId);
    if (upBom) { alert('BOM update failed: ' + upBom.message); return; }
    await loadData();
};

function requestStatusHtml(assignmentId) {
    const request = latestRequestForAssignment(state.timeRequests, assignmentId);
    if (!request) return '';
    const ownPending = request.status === 'pending' && idsMatch(request.talent_id, state.talentRecord?.id);
    const cancel = ownPending
        ? `<button type="button" class="mobile-btn mobile-btn-secondary" style="flex:0;padding:6px 10px;margin-top:6px;" onclick="window.cancelTimeRequest(${JSON.stringify(request.id)})">Cancel</button>`
        : '';
    return `<div class="mobile-request-status">${escHtml(requestStatusLabel(request))}${cancel}</div>`;
}

function loggedForAssignment(assignment, task) {
    return (state.timeEntries || []).filter((entry) => (
        idsMatch(entry.task_id, task?.id) && idsMatch(entry.talent_id, assignment?.talent_id)
    ));
}

function needMoreTimeButton(assignment, task) {
    const hot = needsMoreTime(
        hoursForNeedMoreTime(task?.actual_hours, loggedForAssignment(assignment, task)),
        getAssignmentBookedHours(assignment)
    );
    return `<button class="mobile-btn mobile-btn-secondary mobile-btn-need-time${hot ? ' is-hot' : ''}" onclick="window.openNeedMoreTime(${JSON.stringify(assignment.id)})">Need more time</button>`;
}

function renderLeaderPending() {
    const pending = (state.timeRequests || []).filter((row) => row.status === 'pending');
    if (!pending.length) return '';
    const rows = pending.map((row) => {
        const person = state.team.find((member) => idsMatch(member.id, row.talent_id));
        const task = state.tasks.find((item) => idsMatch(item.id, row.task_id));
        return `<div class="mobile-card" style="margin-bottom:8px;"><div class="mobile-card-title" style="font-size:1rem;">${escHtml(person?.name || 'Crew')} · ${escHtml(row.requested_hours)}h</div><div class="mobile-card-subtitle">${escHtml(task?.name || 'Task')} · ${escHtml(row.reason || row.reason_category || '')}</div></div>`;
    }).join('');
    return `<h3 style="margin:0 0 8px;font-size:1rem;">Team requests</h3>${rows}`;
}

// --- LABORER VIEW ---
function renderTimeBar() {
    const bar = document.getElementById('time-entry-bar');
    if (!bar || !state.talentRecord) {
        if (bar) bar.innerHTML = '';
        return;
    }
    const today = dayjs().format('YYYY-MM-DD');
    const ownEntries = (state.timeEntries || []).filter((entry) => idsMatch(entry.talent_id, state.talentRecord.id));
    const total = todayTotal(ownEntries, today, new Date());
    const timer = runningTimer(state.timeEntries, state.talentRecord.id);
    const timerTask = timer ? state.tasks.find((task) => idsMatch(task.id, timer.task_id)) : null;
    const mine = (state.timeEntries || []).filter((entry) => (
        idsMatch(entry.talent_id, state.talentRecord.id)
        && String(entry.work_date).slice(0, 10) === today
        && entry.status !== 'rejected'
    ));
    const rows = mine.map((entry) => {
        const task = state.tasks.find((item) => idsMatch(item.id, entry.task_id));
        const live = entry.start_at && !entry.end_at;
        const label = live ? 'Running' : `${entry.hours || 0}h · ${entry.status}`;
        const edit = !live && canEditEntry(entry, { actorTalentId: state.talentRecord.id })
            ? `<button type="button" class="mobile-btn mobile-btn-secondary" onclick="window.openLogTimeModal(${entry.task_id}, ${JSON.stringify(entry.id)})">Edit</button>`
            : '';
        return `<div class="mobile-time-row"><span>${escHtml(task?.name || 'Task')} · ${escHtml(label)}</span>${edit}</div>`;
    }).join('');
    bar.innerHTML = `
        <div class="mobile-time-total">Today ${total}h${timerTask ? ` · ${escHtml(timerTask.name)}` : ''}</div>
        ${rows}`;
}

function renderLaborerView() {
    renderTimeBar();
    const list = document.getElementById('laborer-tasks-list');
    if (!state.talentRecord) {
        list.innerHTML = '<p style="color:var(--text-dim);">This login is not linked to a crew member. Ask an admin to link it on the Talent page.</p>';
        return;
    }

    const todayStr = dayjs().format('YYYY-MM-DD');
    const myAssignments = state.assignments.filter(
        a => idsMatch(a.talent_id, state.talentRecord.id) && isSameDayValue(a.assigned_date, todayStr)
    );

    if (myAssignments.length === 0) {
        list.innerHTML = '<p style="color:var(--text-dim);">No tasks assigned for today.</p>';
        return;
    }

    list.innerHTML = myAssignments.map(a => {
        const details = getTaskDetails(a.task_id);
        if (!details) return '';
        const { task, project } = details;
        
        return `
            <div class="mobile-card">
                <div class="mobile-card-title">${task.name}</div>
                <div class="mobile-card-subtitle">${project ? project.name : 'Unknown Project'}</div>
                <div class="mobile-card-meta">
                    <span>Allocated: ${getAssignmentBookedHours(a)}h</span>
                    <span style="color: ${task.status === 'Completed' ? 'var(--success-green)' : 'var(--text-bright)'}">${task.status || 'Pending'}</span>
                </div>
                ${requestStatusHtml(a.id)}
                <div class="mobile-card-actions">
                    ${timerButton(task)}
                    <button class="mobile-btn mobile-btn-secondary" onclick="window.openLogTimeModal(${task.id})">Add hours</button>
                    ${needMoreTimeButton(a, task)}
                    ${task.status === 'Pending' ? `<button class="mobile-btn mobile-btn-primary" onclick="window.updateTaskStatus(${task.id}, 'In Progress')">Start</button>` : ''}
                    ${task.status === 'In Progress' ? `<button class="mobile-btn mobile-btn-success" onclick="window.updateTaskStatus(${task.id}, 'Completed')">Complete</button>` : ''}
                </div>
                ${renderMaterialsStrip(project?.id)}
            </div>
        `;
    }).join('');
}

// --- LEADER VIEW ---
function timerButton(task) {
    if (!state.talentRecord) return '';
    const timer = runningTimer(state.timeEntries, state.talentRecord.id);
    if (timer && idsMatch(timer.task_id, task.id)) {
        return `<button class="mobile-btn mobile-btn-primary" onclick="window.stopTaskTimer(${JSON.stringify(timer.id)})">Stop</button>`;
    }
    return `<button class="mobile-btn mobile-btn-secondary" onclick="window.startTaskTimer(${task.id})">Start timer</button>`;
}

function renderLeaderView() {
    renderTimeBar();
    renderLeaderDashboard();
    
    const tasksList = document.getElementById('leader-tasks-list');
    const teamList = document.getElementById('leader-team-list');

    const todayStr = dayjs().format('YYYY-MM-DD');
    const todayAssignments = state.assignments.filter(a => isSameDayValue(a.assigned_date, todayStr));

    // Render Tasks
    if (todayAssignments.length === 0) {
        tasksList.innerHTML = renderLeaderPending() + '<p style="color:var(--text-dim);">No tasks scheduled for today.</p>';
    } else {
        const cards = groupLeaderTaskCards(todayAssignments, {
            tasks: state.tasks,
            team: state.team,
            projects: state.projects,
        });
        const pendingHtml = renderLeaderPending();
        tasksList.innerHTML = pendingHtml + cards.map(({ task, project, people }) => {
            const peopleHtml = people.map((person) => `
                <div class="mobile-task-person">
                    <span class="mobile-task-person-name"><i class="fas fa-user"></i> ${escHtml(person.name)}</span>
                    <span class="mobile-task-person-status">${escHtml(person.status)}</span>
                    ${requestStatusHtml(person.assignmentId)}
                    <button class="mobile-btn mobile-btn-secondary" onclick="window.openReassignModal(${JSON.stringify(person.assignmentId)}, ${task.id})">Reassign</button>
                </div>
            `).join('');
            const ownAssignment = people.find((person) => idsMatch(person.talentId, state.talentRecord?.id));
            const buttonAssignment = state.assignments.find((row) => idsMatch(row.id, (ownAssignment || people[0])?.assignmentId));
            return `
                <div class="mobile-card">
                    <div class="mobile-card-title">${escHtml(task.name)}</div>
                    <div class="mobile-card-subtitle">${project ? escHtml(project.name) : 'Unknown'}</div>
                    <div class="mobile-task-people">${peopleHtml}</div>
                    <div class="mobile-card-actions">
                        ${state.talentRecord ? timerButton(task) : ''}
                        ${state.talentRecord ? `<button class="mobile-btn mobile-btn-secondary" onclick="window.openLogTimeModal(${task.id})">Add hours</button>` : ''}
                        ${buttonAssignment ? needMoreTimeButton(buttonAssignment, task) : ''}
                        <button class="mobile-btn mobile-btn-primary" onclick="window.openLeaderUpdateModal(${task.id})">Update</button>
                    </div>
                    ${renderMaterialsStrip(project?.id, { collapsed: true })}
                </div>
            `;
        }).join('');
    }

    // Render Team
    const todayStrTeam = dayjs().format('YYYY-MM-DD');
    const todayAssignmentsTeam = state.assignments.filter(a => isSameDayValue(a.assigned_date, todayStrTeam));

    teamList.innerHTML = state.team.map(t => {
        const personAssignments = todayAssignmentsTeam.filter(a => idsMatch(a.talent_id, t.id));
        
        const totalHours = personAssignments.reduce((sum, a) => sum + getAssignmentBookedHours(a), 0);
        
        let statusLine = '<span style="color:var(--text-dim);">Idle</span>';
        let detailLine = '<span style="color:var(--text-dim);">No assignments today</span>';

        if (personAssignments.length > 0) {
            // Check if any of their tasks are "In Progress"
            const activeTask = personAssignments.find(a => {
                const task = state.tasks.find(tsk => tsk.id === a.task_id);
                return task && task.status === 'In Progress';
            });

            const taskCount = personAssignments.length;
            const taskLabel = taskCount === 1 ? 'task' : 'tasks';
            const hourSuffix = totalHours > 0 ? ` • ${totalHours}h` : '';

            if (activeTask) {
                const task = state.tasks.find(tsk => tsk.id === activeTask.task_id);
                const project = state.projects.find(p => p.id === task.project_id);
                const projName = project ? project.name : 'Unknown';
                statusLine = '<span style="color:var(--primary-blue); font-weight:600;">In Progress</span>';
                detailLine = `<span style="color:var(--text-bright);"><i class="fas fa-cog fa-spin"></i> ${projName} - ${task.name}</span>`;
            } else {
                statusLine = '<span style="color:var(--warning-yellow); font-weight:600;">Assigned</span>';
                detailLine = `<span style="color:var(--text-bright);">${taskCount} ${taskLabel}${hourSuffix}</span>`;
            }
        }
        
        return `
            <div class="mobile-team-member" style="display:flex; flex-direction:column; align-items:flex-start; gap:4px;">
                <div class="mobile-team-name">${t.name}</div>
                <div class="mobile-team-status" style="font-size:0.85rem;">${statusLine}</div>
                <div class="mobile-team-status" style="font-size:0.82rem; color:var(--text-dim);">${detailLine}</div>
            </div>
        `;
    }).join('');
}

function renderLeaderDashboard() {
    // 1. Metrics
    const activeProjects = state.projects.filter(p => p.status !== 'Completed');
    const overdueProjects = activeProjects.filter(p => p.end_date && dayjs(p.end_date).isBefore(dayjs(), 'day'));
    
    document.getElementById('mobile-metric-active').textContent = activeProjects.length;
    document.getElementById('mobile-metric-overdue').textContent = overdueProjects.length;
    setOverdueCaption(document.getElementById('mobile-metric-overdue'), overdueProjects);

    // Capacity (This Week)
    const DEFAULT_HOURS_PER_WEEK = 40;
    const weekStart = dayjs().startOf('week');
    const weekEnd = dayjs().startOf('week').add(6, 'day');

    const totalCapacity = state.team.reduce((sum, t) => sum + (Number(t.hours_per_week) || DEFAULT_HOURS_PER_WEEK), 0);
    const weekAssignments = state.assignments.filter(a => {
        const assigned = dayjs(String(a?.assigned_date || '').slice(0, 10));
        return assigned.isValid() && !assigned.isBefore(weekStart, 'day') && !assigned.isAfter(weekEnd, 'day');
    });
    const totalLoad = weekAssignments.reduce((sum, a) => sum + getAssignmentBookedHours(a), 0);

    const pct = totalCapacity > 0 ? Math.round((totalLoad / totalCapacity) * 100) : 0;
    const barPct = Math.min(pct, 100);

    document.getElementById('mobile-metric-load').textContent = `${pct}%`;
    setLoadCaption(document.getElementById('mobile-metric-load'), totalLoad, totalCapacity, weekAssignments.length, state.assignments);
    const loadBar = document.getElementById('mobile-metric-load-bar');
    if (loadBar) {
        loadBar.style.width = `${barPct}%`;
        loadBar.style.backgroundColor = pct > 100 ? 'var(--danger-red)' : (pct > 85 ? 'var(--warning-yellow)' : 'var(--primary-blue)');
    }

    // 2. PTO List
    const todayStr = dayjs().format('YYYY-MM-DD');
    const upcomingPTO = state.availability
        .filter(a => a.status === 'PTO' && a.date >= todayStr)
        .sort((a, b) => new Date(a.date) - new Date(b.date));

    const ptoList = document.getElementById('leader-pto-list');
    if (upcomingPTO.length === 0) {
        ptoList.innerHTML = '<p style="color:var(--text-dim); font-size:0.85rem;">No upcoming time off.</p>';
    } else {
        ptoList.innerHTML = upcomingPTO.map(pto => {
            const person = state.team.find(t => t.id === pto.talent_id);
            const isToday = pto.date === todayStr;
            return `
                <div class="mobile-card" style="padding: 10px 15px; margin-bottom: 10px;">
                    <div style="display:flex; justify-content:space-between; align-items:center;">
                        <span style="font-weight:600;">${person ? person.name : 'Unknown'}</span>
                        <span style="${isToday ? 'color:var(--danger-red); font-weight:600;' : 'color:var(--text-dim);'}">${dayjs(pto.date).format('MMM D')}</span>
                    </div>
                </div>
            `;
        }).join('');
    }

    // 3. Overdue Projects List
    const overdueList = document.getElementById('leader-overdue-list');
    if (overdueProjects.length === 0) {
        overdueList.innerHTML = '<p style="color:var(--text-dim); font-size:0.85rem;">No overdue projects.</p>';
    } else {
        overdueList.innerHTML = overdueProjects.sort((a, b) => new Date(a.end_date) - new Date(b.end_date)).map(p => `
            <div class="mobile-card" style="padding: 10px 15px; margin-bottom: 10px; border-left: 3px solid var(--danger-red);">
                <div class="mobile-card-title" style="font-size:1rem;">${escHtml(p.name)}</div>
                <div class="mobile-card-meta" style="margin-bottom:0;">
                    <span>Due ${dayjs(p.end_date).format('MMM D')} · <span class="overdue-days-badge">${dayjs().startOf('day').diff(dayjs(p.end_date), 'day')}d overdue</span></span>
                    <span>${escHtml(p.status || 'Active')}</span>
                </div>
            </div>
        `).join('');
    }
}

// --- ACTIONS ---
window.startTaskTimer = async (taskId) => {
    if (!state.talentRecord) return;
    const existing = runningTimer(state.timeEntries, state.talentRecord.id);
    if (existing) {
        alert('Stop the timer that is already running.');
        return;
    }
    const task = state.tasks.find((item) => idsMatch(item.id, taskId));
    if (!task) return;
    const { error } = await supabase.from('time_entries').insert({
        talent_id: state.talentRecord.id,
        task_id: task.id,
        project_id: task.project_id,
        work_date: dayjs().format('YYYY-MM-DD'),
        start_at: new Date().toISOString(),
        status: 'open',
    });
    if (error) alert(error.message);
    else await loadData();
};

window.stopTaskTimer = async (entryId) => {
    const { error } = await supabase.from('time_entries').update({
        end_at: new Date().toISOString(),
        status: 'submitted',
    }).eq('id', entryId);
    if (error) alert(error.message);
    else await loadData();
};

window.openLogTimeModal = (taskId, entryId) => {
    const task = state.tasks.find(t => idsMatch(t.id, taskId));
    if (!task || !state.talentRecord) return;
    const existing = entryId ? (state.timeEntries || []).find((entry) => String(entry.id) === String(entryId)) : null;
    const modal = document.getElementById('mobile-modal-backdrop');
    document.getElementById('mobile-modal-title').textContent = existing ? 'Edit hours' : 'Add hours';
    document.getElementById('mobile-modal-body').innerHTML = `
        <p style="margin-bottom:10px; font-size:0.9rem; color:var(--text-dim);">Task: ${escHtml(task.name)}</p>
        <label style="display:block; margin-bottom:5px;">Hours</label>
        <input type="number" id="mobile-add-hours" class="mobile-input" step="0.25" min="0.25" max="24" value="${existing?.hours || ''}" placeholder="e.g. 2.5">
        <label style="display:block; margin:10px 0 5px;">Note</label>
        <input type="text" id="mobile-time-note" class="mobile-input" value="${escHtml(existing?.notes || '')}" placeholder="Optional">
    `;
    
    document.getElementById('mobile-modal-actions').innerHTML = `
        <button class="mobile-btn mobile-btn-secondary" id="btn-cancel-modal">Cancel</button>
        <button class="mobile-btn mobile-btn-primary" id="btn-save-modal">Submit</button>
    `;

    modal.classList.remove('hidden');

    document.getElementById('btn-cancel-modal').onclick = () => modal.classList.add('hidden');
    document.getElementById('btn-save-modal').onclick = async () => {
        const hours = document.getElementById('mobile-add-hours').value;
        const problem = validateManualHours(hours);
        if (problem) { alert(problem); return; }
        const notes = document.getElementById('mobile-time-note').value.trim();
        const workDate = existing?.work_date || dayjs().format('YYYY-MM-DD');
        let error = null;
        if (existing) {
            ({ error } = await supabase.from('time_entries').update({
                hours: Number(hours),
                notes,
                work_date: workDate,
                start_at: null,
                end_at: null,
                status: 'submitted',
            }).eq('id', existing.id));
        } else {
            const inserted = await supabase.from('time_entries').insert({
                talent_id: state.talentRecord.id,
                task_id: task.id,
                project_id: task.project_id,
                work_date: workDate,
                hours: Number(hours),
                notes,
                status: 'open',
            }).select('id').single();
            error = inserted.error;
            if (!error) {
                const submitted = await supabase.from('time_entries').update({ status: 'submitted' }).eq('id', inserted.data.id);
                error = submitted.error;
            }
        }
        if (error) alert(error.message);
        else { modal.classList.add('hidden'); await loadData(); }
    };
};

window.updateTaskStatus = async (taskId, newStatus) => {
    if(confirm(`Mark this task as ${newStatus}?`)) {
        const { error } = await supabase.from('project_tasks').update({ status: newStatus }).eq('id', taskId);
        if (error) {
            alert('Error: ' + error.message);
        } else {
            await loadData();
        }
    }
};

window.openReassignModal = (assignmentId, taskId) => {
    const task = state.tasks.find(t => t.id === taskId);
    const assignment = state.assignments.find(a => a.id === assignmentId);
    if (!task || !assignment) return;

    const options = state.team.map(t => `<option value="${t.id}" ${t.id === assignment.talent_id ? 'selected' : ''}>${t.name}</option>`).join('');

    const modal = document.getElementById('mobile-modal-backdrop');
    document.getElementById('mobile-modal-title').textContent = 'Reassign Task';
    document.getElementById('mobile-modal-body').innerHTML = `
        <p style="margin-bottom:10px; font-size:0.9rem; color:var(--text-dim);">${task.name}</p>
        <label style="display:block; margin-bottom:5px;">Assign To</label>
        <select id="mobile-reassign-talent" class="mobile-input mobile-select">
            ${options}
        </select>
    `;
    
    document.getElementById('mobile-modal-actions').innerHTML = `
        <button class="mobile-btn mobile-btn-secondary" id="btn-cancel-modal">Cancel</button>
        <button class="mobile-btn mobile-btn-primary" id="btn-save-modal">Save</button>
    `;

    modal.classList.remove('hidden');

    document.getElementById('btn-cancel-modal').onclick = () => modal.classList.add('hidden');
    document.getElementById('btn-save-modal').onclick = async () => {
        const newTalentId = document.getElementById('mobile-reassign-talent').value;
        const { error } = await supabase.from('task_assignments').update({ talent_id: newTalentId }).eq('id', assignmentId);
        if (error) {
            alert('Error: ' + error.message);
        } else {
            modal.classList.add('hidden');
            await loadData();
        }
    };
};

window.openLeaderUpdateModal = (taskId) => {
    const task = state.tasks.find(t => t.id === taskId);
    if (!task) return;

    const modal = document.getElementById('mobile-modal-backdrop');
    document.getElementById('mobile-modal-title').textContent = 'Update Task';
    document.getElementById('mobile-modal-body').innerHTML = `
        <p style="margin-bottom:10px; font-size:0.9rem; color:var(--text-dim);">${task.name}</p>
        <label style="display:block; margin-bottom:5px;">Status</label>
        <select id="mobile-update-status" class="mobile-input mobile-select">
            <option value="Pending" ${task.status === 'Pending' ? 'selected' : ''}>Pending</option>
            <option value="In Progress" ${task.status === 'In Progress' ? 'selected' : ''}>In Progress</option>
            <option value="Completed" ${task.status === 'Completed' ? 'selected' : ''}>Completed</option>
        </select>
        <p style="margin-top:15px; margin-bottom:5px; font-size:0.8rem; color:var(--text-bright);">Currently Logged: ${task.actual_hours || 0} hrs</p>
        <label style="display:block; margin-bottom:5px;">Add Hours</label>
        <input type="number" id="mobile-update-hours" class="mobile-input" step="0.25" min="0" value="0" placeholder="e.g. 2.5">
    `;
    
    document.getElementById('mobile-modal-actions').innerHTML = `
        <button class="mobile-btn mobile-btn-secondary" id="btn-cancel-modal">Cancel</button>
        <button class="mobile-btn mobile-btn-primary" id="btn-save-modal">Save</button>
    `;

    modal.classList.remove('hidden');

    document.getElementById('btn-cancel-modal').onclick = () => modal.classList.add('hidden');
    document.getElementById('btn-save-modal').onclick = async () => {
        const status = document.getElementById('mobile-update-status').value;
        const hoursToAdd = parseFloat(document.getElementById('mobile-update-hours').value) || 0;
        const approvedCount = (state.timeEntries || []).filter((entry) => idsMatch(entry.task_id, task.id) && entry.status === 'approved').length;
        const blocked = blockDirectHours(hoursToAdd, approvedCount);
        if (blocked) { alert(blocked); return; }
        const newTotal = (task.actual_hours || 0) + hoursToAdd;
        
        const { error } = await supabase.from('project_tasks').update({ status, actual_hours: newTotal }).eq('id', taskId);
        if (error) {
            alert('Error: ' + error.message);
        } else {
            modal.classList.add('hidden');
            await loadData();
        }
    };
};

window.cancelTimeRequest = async (requestId) => {
    if (!confirm('Cancel this request?')) return;
    const { error } = await supabase.from('time_extension_requests').update({ status: 'cancelled' }).eq('id', requestId).eq('status', 'pending');
    if (error) { alert(error.message); return; }
    await loadData();
};

window.openNeedMoreTime = (assignmentId) => {
    if (!state.talentRecord) {
        alert('This login is not linked to a crew member. Ask an admin to link it on the Talent page.');
        return;
    }
    const assignment = state.assignments.find((row) => idsMatch(row.id, assignmentId));
    const details = assignment ? getTaskDetails(assignment.task_id) : null;
    if (!assignment || !details) return;
    if (!idsMatch(assignment.talent_id, state.talentRecord.id)) {
        alert('You can request more time on your own assignment.');
        return;
    }
    const options = TIME_REASON_CATEGORIES.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
    const modal = document.getElementById('mobile-modal-backdrop');
    document.getElementById('mobile-modal-title').textContent = 'Need more time';
    document.getElementById('mobile-modal-body').innerHTML = `
        <p style="margin-bottom:10px; font-size:0.9rem; color:var(--text-dim);">${escHtml(details.task.name)}</p>
        <label style="display:block; margin-bottom:5px;">Additional hours</label>
        <input type="number" id="mobile-extra-hours" class="mobile-input" step="0.5" min="0.5" value="1">
        <label style="display:block; margin:10px 0 5px;">Category</label>
        <select id="mobile-extra-category" class="mobile-input mobile-select">${options}</select>
        <label style="display:block; margin:10px 0 5px;">Reason</label>
        <textarea id="mobile-extra-reason" class="mobile-input" rows="3" placeholder="What happened"></textarea>
    `;
    document.getElementById('mobile-modal-actions').innerHTML = `
        <button class="mobile-btn mobile-btn-secondary" id="btn-cancel-modal">Cancel</button>
        <button class="mobile-btn mobile-btn-primary" id="btn-save-modal">Send</button>
    `;
    modal.classList.remove('hidden');
    document.getElementById('btn-cancel-modal').onclick = () => modal.classList.add('hidden');
    document.getElementById('btn-save-modal').onclick = async () => {
        const requestedHours = document.getElementById('mobile-extra-hours').value;
        const reasonCategory = document.getElementById('mobile-extra-category').value;
        const reason = document.getElementById('mobile-extra-reason').value;
        const problem = validateTimeRequest({ requestedHours, reasonCategory, reason });
        if (problem) { alert(problem); return; }
        const { data, error } = await supabase.from('time_extension_requests').insert({
            assignment_id: assignment.id,
            task_id: assignment.task_id,
            project_id: details.task.project_id,
            talent_id: state.talentRecord.id,
            requested_by: state.user.id,
            assigned_hours: getAssignmentBookedHours(assignment),
            hours_logged_so_far: details.task.actual_hours || 0,
            requested_hours: Number(requestedHours),
            reason: reason.trim(),
            reason_category: reasonCategory,
            status: 'pending',
        }).select('id').single();
        if (error) { alert(error.message); return; }
        modal.classList.add('hidden');
        await notifyTimeRequest(state.accessToken, { request_id: data.id, event: 'created' });
        await loadData();
    };
};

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
