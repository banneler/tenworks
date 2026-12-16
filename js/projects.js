import { 
    SUPABASE_URL, 
    SUPABASE_ANON_KEY, 
    formatCurrency, 
    showModal, 
    hideModal, 
    setupModalListeners,
    showToast,
    showActionSuccess,
    setupUserMenuAndAuth, 
    loadSVGs,
    setupGlobalSearch,
    runWhenNavReady,
    hideGlobalLoader,
    invokeApi
} from './shared_constants.js';
import { buildScopeBaseline } from './scope-flags.js';
import { openSharedProjectLaunchModal } from './project_launch_shared.js';
import {
    changeOrderStatusLabel,
    nextChangeOrderNumber,
    projectDateChanges,
    revisedContractTotal,
    scheduleImpactDays,
    validHttpsUrl,
} from './change-orders.js';
import { approvedHoursForTask, blockDirectHours } from './time-entries.js';

const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const dayjs = window.dayjs;

// --- TRADE COLORS (Matches Schedule Page) ---
const TRADE_COLORS = {
    1: '#546E7A', 2: '#1E88E5', 3: '#D4AF37', 4: '#8D6E63', 5: '#66BB6A', 6: '#7E57C2'
};

const DEFAULT_LABOR_RATE = 75; // last-resort $/hr when a person and trade have no cost rate

const TODAY = () => new Date().toISOString().slice(0, 10);
const DAYS_AT_RISK = 14;

const STALE_AFTER_MS = 2 * 60 * 1000;
let state = {
    projects: [],
    trades: [],
    currentProject: null,
    linkedProposal: null,
    overdueProjectIds: new Set(),
    atRiskProjectIds: new Set(),
    tasks: [],
    contacts: [],
    files: [],
    notes: [],
    bom: [],
    taskAssignments: [],
    shopTalent: [],
    changeOrders: [],
    currentUser: null,
    hideZeroValue: true,
    lastLoadedAt: null
};

function activateProjectTab(tabName) {
    if (!tabName) return;
    const targetTab = String(tabName).toLowerCase();
    const targetLink = Array.from(document.querySelectorAll('.tab-link'))
        .find(btn => String(btn.dataset.tab || '').toLowerCase() === targetTab);
    const targetContent = document.getElementById(`tab-${targetTab}`);
    if (!targetLink || !targetContent) return;
    document.querySelectorAll('.tab-link').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
    targetLink.classList.add('active');
    targetContent.classList.add('active');
}

async function openProjectFromUrlParams() {
    const params = new URLSearchParams(window.location.search);
    const projectIdParam = params.get('project_id');
    const taskIdParam = params.get('task_id');
    const tabParam = params.get('tab');
    if (!projectIdParam) return;

    const targetProject = state.projects.find(p => String(p.id) === String(projectIdParam));
    if (!targetProject) return;

    await loadProjectDetails(targetProject.id);
    document.querySelectorAll('.list-item').forEach(row => {
        row.classList.toggle('selected', String(row.dataset.projectId) === String(targetProject.id));
    });

    if (tabParam) activateProjectTab(tabParam);

    if (taskIdParam) {
        activateProjectTab('timeline');
        setTimeout(() => {
            const taskSaveBtn = document.querySelector(`.task-save-actual[data-task-id="${taskIdParam}"]`);
            const row = taskSaveBtn ? taskSaveBtn.closest('tr') : null;
            if (!row) return;
            row.classList.add('talent-deeplink-highlight');
            row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            setTimeout(() => row.classList.remove('talent-deeplink-highlight'), 1800);
        }, 120);
    }

    history.replaceState({}, '', window.location.pathname);
}

function showStalenessBanner() {
    const el = document.getElementById('data-staleness-banner');
    if (el) { el.style.display = 'flex'; el.classList.remove('hidden'); }
}
function hideStalenessBanner() {
    const el = document.getElementById('data-staleness-banner');
    if (el) { el.style.display = 'none'; el.classList.add('hidden'); }
}
function checkStaleness() {
    if (state.lastLoadedAt != null && (Date.now() - state.lastLoadedAt) > STALE_AFTER_MS) showStalenessBanner();
}

document.addEventListener("DOMContentLoaded", async () => {
    runWhenNavReady(async () => {
        try {
        await loadSVGs();
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) { hideGlobalLoader(); window.location.href = 'index.html'; return; }

        state.currentUser = user;
        await setupUserMenuAndAuth(supabase, { currentUser: user });
        await setupGlobalSearch(supabase, user);

        const { data: trades } = await supabase.from('shop_trades').select('*').order('id');
        state.trades = trades || [];

        setupEventListeners();
        await loadProjectsList();
        await openProjectFromUrlParams();

        const launchDealId = new URLSearchParams(window.location.search).get('launch_deal_id');
        if (launchDealId) {
            history.replaceState({}, '', window.location.pathname);
            openLaunchProjectModal(launchDealId);
        }
        } finally {
            hideGlobalLoader();
        }
    });
});

// --- 1. DATA LOADING ---

async function loadProjectsList() {
    const { data, error } = await supabase
        .from('projects')
        .select('*')
        .order('created_at', { ascending: false });

    if (error) console.error("Error loading projects:", error);
    state.projects = data || [];

    const { data: tasksData } = await supabase.from('project_tasks').select('project_id, start_date, end_date, status, assigned_talent_id').neq('status', 'Completed');
    const allTasks = tasksData || [];
    const today = TODAY();
    const endPlus14 = new Date();
    endPlus14.setDate(endPlus14.getDate() + DAYS_AT_RISK);
    const endPlus14Str = endPlus14.toISOString().slice(0, 10);
    state.overdueProjectIds = new Set();
    state.atRiskProjectIds = new Set();
    state.projects.forEach(p => {
        if (!p.end_date || p.status === 'Completed') return;
        if (p.end_date < today) state.overdueProjectIds.add(p.id);
    });
    
    // At Risk Logic:
    // 1. Has an overdue task
    // 2. OR: Has a task that should have started by now but is still 'Pending'
    // 3. OR: Has a task that should have started by now but has no assigned talent
    const atRiskTaskProjectIds = new Set(allTasks.filter(t => {
        const isOverdue = t.end_date && t.end_date < today;
        const isUnstarted = t.start_date && t.start_date <= today && t.status === 'Pending';
        const isUnassigned = t.start_date && t.start_date <= today && !t.assigned_talent_id;
        return isOverdue || isUnstarted || isUnassigned;
    }).map(t => t.project_id));

    state.projects.forEach(p => {
        if (!p.end_date || p.status === 'Completed') return;
        if (p.end_date >= today && p.end_date <= endPlus14Str && atRiskTaskProjectIds.has(p.id)) state.atRiskProjectIds.add(p.id);
    });

    state.lastLoadedAt = Date.now();
    hideStalenessBanner();
    renderProjectList();
}

async function loadProjectDetails(projectId) {
    const { data: project } = await supabase.from('projects').select('*').eq('id', projectId).single();
    state.currentProject = project;
    state.currentProjectAccountName = '';
    if (project?.account_id) {
        const { data: account } = await supabase.from('accounts').select('name').eq('id', project.account_id).maybeSingle();
        state.currentProjectAccountName = account?.name || '';
    } else if (project?.deal_id) {
        const { data: deal } = await supabase.from('deals_tw').select('account_id').eq('id', project.deal_id).maybeSingle();
        if (deal?.account_id) {
            const { data: account } = await supabase.from('accounts').select('name').eq('id', deal.account_id).maybeSingle();
            state.currentProjectAccountName = account?.name || '';
        }
    }
    state.linkedProposal = null;
    if (project?.proposal_id) {
        const { data: prop } = await supabase.from('proposals_tw').select('id, title, updated_at').eq('id', project.proposal_id).maybeSingle();
        state.linkedProposal = prop || null;
    }

    const [tasksRes, contactsRes, notesRes, filesRes, bomRes, changeOrdersRes, crewRes, adminRes, opsRes, baselineRes, flagRes, timeEntriesRes] = await Promise.all([
        supabase.from('project_tasks').select('*').eq('project_id', projectId).order('start_date'),
        supabase.from('project_contacts').select('role, contacts(id, first_name, last_name, email, phone)').eq('project_id', projectId),
        supabase.from('project_notes').select('*').eq('project_id', projectId).order('created_at', { ascending: false }),
        supabase.storage.from('project_files').list(`${projectId}`),
        supabase.from('project_bom').select('*, inventory_items(sku, name, category, uom, cost_per_unit, qty_on_hand)').eq('project_id', projectId),
        supabase.from('project_change_orders').select('*').eq('project_id', projectId).order('created_at', { ascending: true }),
        supabase.from('shop_talent').select('id, name').eq('active', true).order('name'),
        supabase.rpc('is_admin'),
        supabase.rpc('is_ops'),
        supabase.from('project_scope_baselines').select('*').eq('project_id', projectId).maybeSingle(),
        supabase.from('scope_flags').select('*').eq('project_id', projectId).eq('source_type', 'note'),
        supabase.from('time_entries').select('task_id, hours, status').eq('project_id', projectId).eq('status', 'approved'),
    ]);

    state.tasks = tasksRes.data || [];
    state.timeEntries = timeEntriesRes?.error ? [] : (timeEntriesRes?.data || []);
    state.taskAssignments = [];
    state.shopTalent = [];
    const taskIds = state.tasks.map(t => t.id).filter(id => id != null);
    if (taskIds.length) {
        const { data: assignmentRows } = await supabase.from('task_assignments').select('task_id, talent_id, hours').in('task_id', taskIds);
        state.taskAssignments = assignmentRows || [];
    }
    const talentIds = [...new Set([
        ...state.taskAssignments.map(a => a.talent_id),
        ...state.tasks.map(t => t.assigned_talent_id)
    ].filter(id => id != null))];
    if (talentIds.length) {
        const { data: talentRows } = await supabase.from('shop_talent').select('id, name, cost_rate').in('id', talentIds);
        state.shopTalent = talentRows || [];
    }
    const [{ data: tradeRows }, { data: skillRows }] = await Promise.all([
        supabase.from('shop_trades').select('id, default_cost_rate'),
        supabase.from('talent_skills').select('talent_id, trade_id, is_primary')
    ]);
    state.costTrades = tradeRows || [];
    state.costSkills = skillRows || [];
    state.contacts = contactsRes.data || [];
    state.notes = notesRes.data || [];
    state.files = (filesRes.data || []).filter(f => f.name !== '.emptyFolderPlaceholder');
    state.bom = bomRes.data || [];
    state.changeOrders = changeOrdersRes.data || [];
    state.crewOptions = crewRes.data || [];
    state.isAdmin = adminRes.data === true;
    state.canEditBaseline = opsRes.data === true;
    state.scopeBaseline = baselineRes.error ? null : (baselineRes.data || null);
    state.scopeFlags = flagRes.error ? [] : (flagRes.data || []);

    renderDetailView();
}

// --- 2. RENDERING ---

function renderProjectList() {
    const listEl = document.getElementById('project-list');
    const search = document.getElementById('project-search').value.toLowerCase();
    const urlFilter = new URLSearchParams(window.location.search).get('filter');
    listEl.innerHTML = '';

    let filtered = state.projects.filter(p => {
        const matchesSearch = p.name.toLowerCase().includes(search);
        let pinnedId = null;
        try { pinnedId = sessionStorage.getItem('tw-show-project'); } catch (_) {}
        const matchesValue = !state.hideZeroValue || Number(p.project_value) > 0 || (pinnedId && String(p.id) === String(pinnedId));
        return matchesSearch && matchesValue;
    });
    if (urlFilter === 'overdue') filtered = filtered.filter(p => state.overdueProjectIds.has(p.id));
    if (urlFilter === 'at_risk') filtered = filtered.filter(p => state.atRiskProjectIds.has(p.id));

    filtered.forEach(p => {
        const isOverdue = state.overdueProjectIds.has(p.id);
        const isAtRisk = state.atRiskProjectIds.has(p.id);
        const badge = isOverdue
            ? '<span class="project-list-badge project-list-badge-overdue">Overdue</span>'
            : (isAtRisk ? '<span class="project-list-badge project-list-badge-risk">At risk</span>' : '');
        const statusClass = getProjectStatusClass(p.status);
        const el = document.createElement('div');
        el.className = 'list-item';
        el.dataset.projectId = String(p.id);
        if (state.currentProject && state.currentProject.id === p.id) el.classList.add('selected');

        el.innerHTML = `
            <div class="contact-info project-list-contact-info">
                <div class="contact-name">${p.name}${badge}</div>
                <div class="account-name">
                    <span class="project-list-status ${statusClass}">${p.status}</span> • ${formatCurrency(p.project_value)}
                </div>
            </div>
        `;
        el.onclick = () => {
            document.querySelectorAll('.list-item').forEach(row => row.classList.remove('selected'));
            el.classList.add('selected');
            loadProjectDetails(p.id);
        };
        listEl.appendChild(el);
    });
}

function renderDetailView() {
    const p = state.currentProject;
    if(!p) return;

    document.getElementById('empty-state').classList.add('hidden');
    document.getElementById('detail-content').classList.remove('hidden');
    if (window.matchMedia && window.matchMedia('(max-width: 600px)').matches) {
        const dc = document.getElementById('detail-content');
        if (dc && !document.getElementById('phone-back-to-list')) {
            const b = document.createElement('button');
            b.id = 'phone-back-to-list'; b.type = 'button'; b.className = 'btn-secondary phone-back-to-list';
            b.innerHTML = '<i class="fas fa-arrow-up"></i> All projects';
            b.addEventListener('click', () => document.querySelector('.item-list-container')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
            dc.prepend(b);
        }
        document.getElementById('project-detail-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    const proposalBtn = document.getElementById('btn-generate-proposal');
    if (proposalBtn) {
        proposalBtn.style.display = 'inline-flex';
        proposalBtn.href = `proposals.html?project_id=${p.id}`;
        if (p.deal_id) proposalBtn.href += `&deal_id=${p.deal_id}`;
    }
    const scheduleBtn = document.getElementById('btn-open-schedule');
    if (scheduleBtn) {
        scheduleBtn.style.display = 'inline-flex';
        scheduleBtn.href = `schedule.html?project_id=${p.id}`;
    }
    const talentBtn = document.getElementById('btn-open-talent');
    if (talentBtn) {
        talentBtn.style.display = 'inline-flex';
        talentBtn.href = `talent.html?project_id=${p.id}`;
    }
    const viewProposalBtn = document.getElementById('btn-view-proposal');
    if (viewProposalBtn) {
        if (state.linkedProposal) {
            viewProposalBtn.style.display = 'inline-flex';
            viewProposalBtn.href = `proposals.html?proposal_id=${state.linkedProposal.id}`;
            viewProposalBtn.title = state.linkedProposal.title || 'View linked proposal';
            viewProposalBtn.innerHTML = `<i class="fas fa-file-alt"></i> ${state.linkedProposal.title ? 'View: ' + state.linkedProposal.title : 'View proposal'}`;
        } else {
            viewProposalBtn.style.display = 'none';
        }
    }
    const shareStatusBtn = document.getElementById('btn-share-status-link');
    if (shareStatusBtn) shareStatusBtn.style.display = 'inline-flex';

    document.getElementById('detail-name').value = p.name || '';
    const accountEl = document.getElementById('detail-account');
    if (accountEl) {
        const accountName = state.currentProjectAccountName || '';
        const safeAccount = accountName.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        accountEl.style.display = accountName ? 'block' : 'none';
        accountEl.innerHTML = accountName
            ? `<div style="font-size:0.7rem; color:var(--text-dim); text-transform:uppercase; letter-spacing:0.5px;">Account</div><div style="color:var(--text-bright); font-size:0.95rem;">${safeAccount}</div>`
            : '';
    }
    const statusSel = document.getElementById('detail-status');
    // Keep legacy/other statuses (e.g. Onboarding, Fabrication, Internal) selectable so
    // saving a project never silently blanks or rewrites its status.
    if (p.status && !Array.from(statusSel.options).some(o => o.value === p.status)) {
        const opt = document.createElement('option');
        opt.value = p.status; opt.textContent = p.status;
        statusSel.appendChild(opt);
    }
    statusSel.value = p.status || 'Pre-Production';
    const paymentUrlEl = document.getElementById('detail-payment-url');
    if (paymentUrlEl) paymentUrlEl.value = p.payment_url || '';
    const clientSummaryEl = document.getElementById('detail-client-summary');
    if (clientSummaryEl) clientSummaryEl.value = p.client_summary || '';
    const promptEl = document.getElementById('client-summary-prompt');
    if (promptEl) {
        const updatedAt = p.client_summary_updated_at ? new Date(p.client_summary_updated_at) : null;
        const weekAgo = new Date(); weekAgo.setDate(weekAgo.getDate() - 7);
        const isStale = !updatedAt || updatedAt < weekAgo;
        if (isStale) {
            promptEl.style.display = 'block';
            promptEl.classList.remove('hidden');
        } else {
            promptEl.style.display = 'none';
            promptEl.classList.add('hidden');
        }
    }
    const originalValue = Number(p.project_value) || 0;
    const contract = revisedContractTotal(originalValue, state.changeOrders);
    const changeOrderTotal = contract.extra;
    const revisedValue = contract.revised;
    document.getElementById('header-value-display').textContent = formatCurrency(originalValue);
    const revEl = document.getElementById('header-revised-value');
    if (revEl) revEl.textContent = changeOrderTotal !== 0 ? `Revised: ${formatCurrency(revisedValue)}` : '';
    document.getElementById('detail-id').textContent = p.id;
    document.getElementById('detail-start-date').value = p.start_date || '';
    document.getElementById('detail-due-date').value = p.end_date || '';
    document.getElementById('detail-scope').value = p.description || ''; 

    const widget = document.getElementById('countdown-widget');
    if(p.end_date) {
        const diff = dayjs(p.end_date).diff(dayjs(), 'day');
        let countdownClass = 'countdown-badge-good';
        if (diff < 0) countdownClass = 'countdown-badge-overdue';
        else if (diff <= 7) countdownClass = 'countdown-badge-soon';
        
        widget.innerHTML = `<span class="countdown-badge ${countdownClass}">
            ${diff < 0 ? Math.abs(diff) + ' Days Overdue' : diff + ' Days Left'}
        </span>`;
    } else {
        widget.innerHTML = '';
    }

    const totalEst = state.tasks.reduce((sum, t) => sum + (t.estimated_hours || 0), 0);
    const totalAct = state.tasks.reduce((sum, t) => sum + (t.actual_hours || 0), 0);
    const progress = totalEst > 0 ? Math.round((totalAct / totalEst) * 100) : 0;
    const formatHours = (n) => {
        const rounded = Math.round((Number(n) || 0) * 10) / 10;
        return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    };

    document.getElementById('kpi-est').textContent = formatHours(totalEst);
    document.getElementById('kpi-act').textContent = formatHours(totalAct);
    document.getElementById('kpi-progress').textContent = `${progress}%`;

    const labor = laborCostFromCrew(totalAct);
    const laborCost = labor.cost;
    const materialCost = (state.bom || []).reduce((sum, row) => {
        const inv = row.inventory_items || {};
        const qty = Number(row.qty_allocated ?? row.qty_required) || 0;
        const cost = Number(inv.cost_per_unit) || 0;
        return sum + qty * cost;
    }, 0);
    const totalCost = laborCost + materialCost;
    const laborEl = document.getElementById('job-cost-labor');
    const materialEl = document.getElementById('job-cost-material');
    const totalEl = document.getElementById('job-cost-total');
    if (laborEl) laborEl.textContent = `Labor (${formatHours(labor.hours)} hrs × ${labor.label}): ${formatCurrency(laborCost)}`;
    if (materialEl) materialEl.textContent = `Material (BOM): ${formatCurrency(materialCost)}`;
    if (totalEl) totalEl.textContent = `Total cost: ${formatCurrency(totalCost)}`;

    const origEl = document.getElementById('contract-original');
    const coLineEl = document.getElementById('contract-change-orders');
    const revContractEl = document.getElementById('contract-revised');
    if (origEl) origEl.textContent = `Original: ${formatCurrency(originalValue)}`;
    if (coLineEl) coLineEl.textContent = changeOrderTotal !== 0 ? `Approved change orders: +${formatCurrency(changeOrderTotal)}` : 'Approved change orders: none';
    if (revContractEl) revContractEl.textContent = `Revised total: ${formatCurrency(revisedValue)}`;
    renderChangeOrderList();
    document.getElementById('btn-add-change-order').onclick = () => openAddChangeOrderModal();
    renderProjectManagerAndFolder(p);

    renderTeam();
    renderAssignedCrew();
    renderMiniGantt();
    renderTaskList();
    renderFiles();
    renderLogs();
    renderBOM();
    renderScopeBaseline();
}

function renderTaskList() {
    const tbody = document.getElementById('project-task-list-body');
    if (!tbody) return;
    tbody.innerHTML = '';
    state.tasks.forEach(t => {
        const tr = document.createElement('tr');
        const actualVal = t.actual_hours != null && t.actual_hours !== '' ? Number(t.actual_hours) : 0;
        const approvedLedger = approvedHoursForTask(state.timeEntries, t.id);
        tr.innerHTML = `
            <td class="project-task-name">${escHtml(t.name)}${assigneeNamesForTask(t).length ? `<span class="project-task-assignee">${escHtml(assigneeNamesForTask(t).join(', '))}</span>` : ''}${approvedLedger ? `<span class="project-task-assignee">Approved time ${approvedLedger}h</span>` : ''}</td>
            <td>${t.estimated_hours ?? '-'}</td>
            <td>
                <div style="display: flex; align-items: center; gap: 5px;">
                    <span style="font-size: 0.8rem; color: var(--text-dim); min-width: 30px;">${actualVal}h +</span>
                    <input type="number" min="0" step="0.25" data-task-id="${t.id}" class="task-actual-input form-control project-task-actual-input" value="0" placeholder="Add">
                </div>
            </td>
            <td>
                <select class="form-control task-status-select" data-task-id="${t.id}" data-project-id="${t.project_id}" style="padding: 4px 8px; font-size: 0.8rem; background: var(--bg-dark); border: 1px solid var(--border-color); color: var(--text-bright); border-radius: 4px;">
                    <option value="Pending" ${t.status === 'Pending' ? 'selected' : ''}>Pending</option>
                    <option value="In Progress" ${t.status === 'In Progress' ? 'selected' : ''}>In Progress</option>
                    <option value="Completed" ${t.status === 'Completed' ? 'selected' : ''}>Completed</option>
                </select>
            </td>
            <td><button type="button" class="btn-secondary task-save-actual project-task-save-btn" data-task-id="${t.id}"><i class="fas fa-save"></i></button></td>
        `;
        tbody.appendChild(tr);
    });
    tbody.querySelectorAll('.task-save-actual').forEach(btn => {
        btn.addEventListener('click', async () => {
            const taskId = btn.dataset.taskId;
            const input = tbody.querySelector(`.task-actual-input[data-task-id="${taskId}"]`);
            const statusSelect = tbody.querySelector(`.task-status-select[data-task-id="${taskId}"]`);
            const hoursToAdd = parseFloat(input?.value) || 0;
            const newStatus = statusSelect?.value || 'Pending';
            const projectId = statusSelect?.dataset.projectId;

            const task = state.tasks.find(t => t.id == taskId);
            const blocked = blockDirectHours(hoursToAdd, (state.timeEntries || []).filter((entry) => String(entry.task_id) === String(taskId) && entry.status === 'approved').length);
            if (blocked) { showToast(blocked, 'error'); return; }
            const newTotalHours = (task.actual_hours || 0) + hoursToAdd;

            const { error } = await supabase.from('project_tasks').update({ actual_hours: newTotalHours, status: newStatus }).eq('id', taskId);
            if (error) {
                showToast('Update failed: ' + error.message, 'error');
            } else {
                if (newStatus === 'Completed' && projectId) {
                    const { data: siblingTasks } = await supabase.from('project_tasks').select('status').eq('project_id', projectId);
                    if (siblingTasks && siblingTasks.every(t => t.status === 'Completed')) {
                        const { data: proj } = await supabase.from('projects').select('status').eq('id', projectId).single();
                        if (proj && proj.status !== 'Completed') {
                            // PRE-FLIGHT CLOSEOUT CHECKS
                            const unpulledBom = state.bom.filter(b => b.status !== 'Pulled');
                            if (unpulledBom.length > 0) {
                                showToast(`Cannot complete project: ${unpulledBom.length} BOM items are not marked as 'Pulled'.`, 'error');
                                return;
                            }

                            // Check if final portal summary exists (assuming it's a note with a specific keyword, or just any note for now)
                            // For a more robust check, you might want a specific 'final_summary' flag on notes or projects.
                            // For now, let's just warn them to ensure they've communicated.
                            const hasNotes = state.notes && state.notes.length > 0;
                            const confirmMessage = hasNotes 
                                ? "All tasks are completed and BOM is pulled. Do you want to mark the entire project as Completed?" 
                                : "Warning: No portal updates/notes have been added to this project. All tasks are completed. Mark project as Completed anyway?";

                            if (confirm(confirmMessage)) {
                                await supabase.from('projects').update({ status: 'Completed' }).eq('id', projectId);
                            }
                        }
                    }
                }
                if (state.currentProject) await loadProjectDetails(state.currentProject.id);
            }
        });
    });
}

function renderBOM() {
    const tbody = document.getElementById('bom-list-body');
    if(!tbody) return;
    
    tbody.innerHTML = state.bom.map(item => {
        const inv = item.inventory_items || { name: 'Unknown Item', sku: '???', category: 'Misc', uom: 'ea', qty_on_hand: 0 };
        
        const requiredQty = Number(item.qty_required) || 0;
        const onHandQty = Number(inv.qty_on_hand) || 0;
        const storedAlloc = Number(item.qty_allocated);
        const claimedQty = Number.isFinite(storedAlloc) && storedAlloc > 0 ? storedAlloc : requiredQty;
        const allocatedQty = item.status === 'Pulled' ? claimedQty : Math.min(claimedQty, onHandQty);
        const shortQty = item.status !== 'Pulled' ? Math.max(0, requiredQty - onHandQty) : 0;
        const isShortage = shortQty > 0;
        const shortageWarning = isShortage ? `<div style="color: var(--danger-red); font-size: 0.75rem; margin-top: 2px;"><i class="fas fa-exclamation-triangle"></i> Shortage (On Hand: ${onHandQty} ${inv.uom})</div>` : '';
        const allocatedCell = shortQty > 0
            ? `${allocatedQty} ${inv.uom}<div style="color: var(--danger-red); font-size: 0.75rem;">Short ${shortQty} ${inv.uom}</div>`
            : `${allocatedQty} ${inv.uom}`;

        return `
            <tr>
                <td>
                    <div class="project-bom-item-name">${inv.name}</div>
                    <div class="project-bom-item-sku">${inv.sku}</div>
                    ${shortageWarning}
                </td>
                <td><span class="project-bom-category-pill">${inv.category}</span></td>
                <td>${requiredQty} ${inv.uom}</td>
                <td>${allocatedCell}</td>
                <td>
                    <select class="form-control bom-status-select" data-bom-id="${item.id}" data-old-status="${item.status}" data-item-id="${item.inventory_item_id}" data-qty="${allocatedQty}" style="padding: 4px 8px; font-size: 0.8rem; background: var(--bg-dark); border: 1px solid var(--border-color); color: var(--text-bright); border-radius: 4px; width: 100px;">
                        <option value="Pending" ${item.status === 'Pending' ? 'selected' : ''}>Pending</option>
                        <option value="Ordered" ${item.status === 'Ordered' ? 'selected' : ''}>Ordered</option>
                        <option value="Pulled" ${item.status === 'Pulled' ? 'selected' : ''}>Pulled</option>
                    </select>
                </td>
                <td>
                    <button class="btn-secondary project-bom-delete-btn" onclick="window.deleteBOM(${item.id})"><i class="fas fa-trash"></i></button>
                </td>
            </tr>
        `;
    }).join('') || '<tr><td colspan="6" class="project-bom-empty">No materials added.</td></tr>';

    tbody.querySelectorAll('.bom-status-select').forEach(select => {
        select.addEventListener('change', async (e) => {
            const oldStatus = e.target.dataset.oldStatus;
            const newStatus = e.target.value;
            const bomId = e.target.dataset.bomId;
            const itemId = e.target.dataset.itemId;
            const qty = parseFloat(e.target.dataset.qty) || 0;

            if (oldStatus !== 'Pulled' && newStatus === 'Pulled') {
                const { data: inv } = await supabase.from('inventory_items').select('qty_on_hand').eq('id', itemId).single();
                if (inv) {
                    const newQty = (inv.qty_on_hand || 0) - qty;
                    if (newQty < 0) {
                        if (!confirm(`Warning: Pulling this item will result in negative inventory (${newQty}). Proceed anyway?`)) {
                            e.target.value = oldStatus; // Revert selection
                            return;
                        }
                    }
                    await supabase.from('inventory_items').update({ qty_on_hand: newQty }).eq('id', itemId);
                }
            } else if (oldStatus === 'Pulled' && newStatus !== 'Pulled') {
                const { data: inv } = await supabase.from('inventory_items').select('qty_on_hand').eq('id', itemId).single();
                if (inv) {
                    await supabase.from('inventory_items').update({ qty_on_hand: (inv.qty_on_hand || 0) + qty }).eq('id', itemId);
                }
            }

            const { error } = await supabase.from('project_bom').update({ status: newStatus }).eq('id', bomId);
            if (error) {
                showToast('Failed to update BOM status.', 'error');
                return;
            }
            showToast(`BOM item marked as ${newStatus}.`, 'success');

            // Ordered → optional Create PO for shortage (required − on hand)
            if (newStatus === 'Ordered' && oldStatus !== 'Ordered') {
                const bomRow = state.bom.find(b => String(b.id) === String(bomId));
                const req = Number(bomRow?.qty_required) || qty;
                const { data: invNow } = await supabase.from('inventory_items').select('qty_on_hand, name, sku').eq('id', itemId).single();
                const onHand = Number(invNow?.qty_on_hand) || 0;
                const shortage = Math.max(0, req - onHand);
                if (shortage > 0 && confirm(`Create purchase order for shortage of ${shortage} (${invNow?.sku || 'item'})?\nRequired ${req}, on hand ${onHand}.`)) {
                    const { error: poErr } = await supabase.from('purchase_orders').insert({
                        inventory_item_id: itemId,
                        qty_ordered: shortage,
                        qty_received: 0,
                        status: 'ordered',
                        notes: `From BOM #${bomId} · ${state.currentProject?.name || 'project'}`
                    });
                    if (poErr) showToast('PO create failed: ' + poErr.message, 'error');
                    else showToast(`PO created for ${shortage}.`, 'success');
                }
            }

            loadProjectDetails(state.currentProject.id);
        });
    });
}

function escHtml(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function talentNameById(id) {
    if (id == null) return '';
    return state.shopTalent.find(p => String(p.id) === String(id))?.name || '';
}

function assigneeNamesForTask(task) {
    const names = new Set();
    for (const row of state.taskAssignments || []) {
        if (String(row.task_id) !== String(task.id)) continue;
        const name = talentNameById(row.talent_id);
        if (name) names.add(name);
    }
    const primary = talentNameById(task.assigned_talent_id);
    if (primary) names.add(primary);
    return [...names];
}

function tradeNameById(id) {
    return state.trades.find(t => String(t.id) === String(id))?.name || '';
}

function costRateForTalent(talentId, task) {
    const person = (state.shopTalent || []).find(item => String(item.id) === String(talentId));
    const explicit = Number(person?.cost_rate);
    if (Number.isFinite(explicit) && explicit > 0) return explicit;
    const skills = (state.costSkills || []).filter(skill => String(skill.talent_id) === String(talentId));
    const primary = skills.find(skill => skill.is_primary) || skills.find(skill => task && String(skill.trade_id) === String(task.trade_id)) || skills[0];
    const trade = primary && (state.costTrades || []).find(item => String(item.id) === String(primary.trade_id));
    const tradeCost = Number(trade?.default_cost_rate);
    if (Number.isFinite(tradeCost) && tradeCost > 0) return tradeCost;
    return DEFAULT_LABOR_RATE;
}

function laborCostFromCrew(actualHours) {
    let cost = 0;
    let hours = 0;
    const rates = new Set();
    for (const task of state.tasks || []) {
        const rows = (state.taskAssignments || []).filter(row => String(row.task_id) === String(task.id));
        for (const row of rows) {
            const booked = bookedAssignmentHours(row, task);
            const rate = costRateForTalent(row.talent_id, task);
            cost += booked * rate;
            hours += booked;
            rates.add(rate);
        }
    }
    if (hours <= 0) {
        return { cost: actualHours * DEFAULT_LABOR_RATE, hours: actualHours, label: `$${DEFAULT_LABOR_RATE}/hr` };
    }
    const label = rates.size === 1 ? `$${[...rates][0]}/hr` : 'crew rates';
    return { cost, hours, label };
}

function bookedAssignmentHours(row, task) {
    const explicit = Number(row?.hours);
    if (Number.isFinite(explicit) && explicit > 0) return explicit;
    const est = Number(task?.estimated_hours);
    const normalized = Number.isFinite(est) && est > 0 ? est : 8;
    return Math.min(normalized, 8);
}

function assignedCrewRows() {
    const byId = new Map();
    const ensure = (id) => {
        const key = String(id);
        if (!byId.has(key)) byId.set(key, { name: talentNameById(id), trades: new Set(), hours: 0 });
        return byId.get(key);
    };
    for (const task of state.tasks || []) {
        const trade = tradeNameById(task.trade_id);
        const rows = (state.taskAssignments || []).filter(a => String(a.task_id) === String(task.id));
        if (rows.length) {
            for (const row of rows) {
                const person = ensure(row.talent_id);
                if (trade) person.trades.add(trade);
                person.hours += bookedAssignmentHours(row, task);
            }
        } else if (task.assigned_talent_id) {
            const person = ensure(task.assigned_talent_id);
            if (trade) person.trades.add(trade);
            const estimated = Number(task.estimated_hours);
            if (Number.isFinite(estimated) && estimated > 0) person.hours += estimated;
        }
    }
    return [...byId.values()].filter(p => p.name).sort((a, b) => a.name.localeCompare(b.name));
}

function renderAssignedCrew() {
    const crewEl = document.getElementById('assigned-crew-list');
    if (!crewEl) return;
    const crew = assignedCrewRows();
    crewEl.innerHTML = crew.map(person => {
        const trades = [...person.trades].join(', ') || '—';
        const hours = Number.isInteger(person.hours) ? String(person.hours) : String(Math.round(person.hours * 10) / 10);
        return `
            <div class="project-team-card">
                <div>
                    <div class="project-team-contact-link">${escHtml(person.name)}</div>
                    <div class="project-team-role">${escHtml(trades)}</div>
                </div>
                <div class="project-team-meta">${escHtml(hours)}h</div>
            </div>`;
    }).join('') || '<div class="project-team-empty">No shop staff assigned yet.</div>';
}

function renderTeam() {
    const teamEl = document.getElementById('team-list');
    teamEl.innerHTML = state.contacts.map(c => {
        const contact = c.contacts;
        if(!contact) return '';
        return `
            <div class="project-team-card">
                <div>
                    <a href="contacts.html?contactId=${contact.id}" class="project-team-contact-link">${contact.first_name} ${contact.last_name}</a>
                    <div class="project-team-role">${c.role || 'Stakeholder'}</div>
                </div>
                <div class="project-team-meta">
                    <div>${contact.email || ''}</div>
                    <div>${contact.phone || ''}</div>
                    <button type="button" class="btn-secondary copy-portal-btn project-team-portal-btn" data-contact-id="${contact.id}" title="Copy customer portal link (all projects for this contact)">Portal link</button>
                </div>
            </div>
        `;
    }).join('') || '<div class="project-team-empty">No contacts assigned.</div>';

    teamEl.querySelectorAll('.copy-portal-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
            const contactId = btn.dataset.contactId;
            if (!contactId) return;
            const id = Number(contactId);
            if (Number.isNaN(id)) { showToast('Invalid contact id.', 'error'); return; }
            const { data: token, error } = await supabase.rpc('get_or_create_contact_portal_token', { p_contact_id: id });
            if (error) { showToast('Could not get portal link: ' + error.message, 'error'); return; }
            const url = `${window.location.origin}${window.location.pathname.replace(/[^/]*$/, '')}status.html?portal=${token}`;
            try {
                await navigator.clipboard.writeText(url);
                if (window.showToast) window.showToast('Customer portal link copied.');
                else showToast('Portal link copied. Customer will see all their projects in one page.', 'success');
            } catch (_) {
                prompt('Copy this customer portal link:', url);
            }
        });
    });
}

function getPreferredPortalContactId() {
    if (!Array.isArray(state.contacts) || state.contacts.length === 0) return null;
    const ranked = [...state.contacts].sort((a, b) => {
        const aRole = (a?.role || '').toLowerCase();
        const bRole = (b?.role || '').toLowerCase();
        const score = (role) => {
            if (role.includes('client')) return 0;
            if (role.includes('owner')) return 1;
            if (role.includes('primary')) return 2;
            return 3;
        };
        return score(aRole) - score(bRole);
    });
    return ranked[0]?.contacts?.id || null;
}

function renderMiniGantt() {
    const header = document.getElementById('gantt-header');
    const body = document.getElementById('gantt-body');
    const project = state.currentProject;
    
    if(!state.tasks.length && !project.end_date) {
        body.innerHTML = '<div class="project-gantt-empty">No tasks scheduled.</div>';
        return;
    }

    let minDate = dayjs();
    let maxDate = dayjs().add(14, 'day');

    if(state.tasks.length > 0) {
        minDate = dayjs(state.tasks[0].start_date);
        maxDate = dayjs(state.tasks[0].end_date);
        
        state.tasks.forEach(t => {
            const s = dayjs(t.start_date);
            const e = dayjs(t.end_date);
            if(s.isBefore(minDate)) minDate = s;
            if(e.isAfter(maxDate)) maxDate = e;
        });
    }

    if(project.end_date) {
        const pEnd = dayjs(project.end_date);
        if(pEnd.isAfter(maxDate)) maxDate = pEnd;
        if(pEnd.isBefore(minDate)) minDate = pEnd.subtract(2, 'day');
    }

    const start = minDate.subtract(2, 'day');
    const end = maxDate.add(5, 'day');
    const totalDays = end.diff(start, 'day') + 1;
    const dayWidth = 50;

    const totalWidth = totalDays * dayWidth;
    header.style.width = `${totalWidth}px`;
    body.style.width = `${totalWidth}px`;
    header.innerHTML = '';
    body.innerHTML = '';

    for(let i=0; i<totalDays; i++) {
        const d = start.add(i, 'day');
        const cell = document.createElement('div');
        cell.className = 'gantt-date-cell';
        cell.style.width = `${dayWidth}px`;
        cell.textContent = d.format('DD MMM');
        if(d.day() === 0 || d.day() === 6) cell.style.background = 'rgba(255,255,255,0.03)';
        header.appendChild(cell);
    }

    let targetPixel = null;
    if(project.end_date) {
        const finishDate = dayjs(project.end_date);
        const diff = finishDate.diff(start, 'day');
        if(diff >= 0 && diff < totalDays) {
            targetPixel = (diff + 1) * dayWidth; 
            const line = document.createElement('div');
            line.className = 'gantt-finish-line';
            line.style.left = `${diff * dayWidth}px`; 
            line.title = `Due Date: ${finishDate.format('MMM D')}`;
            
            const flag = document.createElement('div');
            flag.className = 'gantt-finish-flag';
            flag.innerHTML = '<i class="fas fa-flag-checkered"></i>';
            
            line.appendChild(flag);
            body.appendChild(line);
        }
    }

    state.tasks.forEach((t, index) => {
        const tStart = dayjs(t.start_date);
        const tEnd = dayjs(t.end_date);
        const diffDays = tStart.diff(start, 'day');
        const duration = tEnd.diff(tStart, 'day') + 1;
        
        const barLeft = diffDays * dayWidth;
        const barWidth = (duration * dayWidth) - 10;
        
        const bar = document.createElement('div');
        bar.className = 'gantt-task-bar'; 
        bar.style.left = `${barLeft}px`;
        bar.style.width = `${barWidth}px`;
        bar.style.top = `${(index * 60) + 15}px`; 
        
        const baseColor = TRADE_COLORS[t.trade_id] || '#555';
        
        if (targetPixel !== null && (barLeft + barWidth) > targetPixel) {
             const safeWidth = Math.max(0, targetPixel - barLeft);
             const safePercent = (safeWidth / barWidth) * 100;
             bar.style.background = `linear-gradient(90deg, ${baseColor} ${safePercent}%, #ff4444 ${safePercent}%)`;
             bar.style.border = '1px solid #ff4444';
        } else {
             bar.style.backgroundColor = baseColor;
        }

        const percent = t.estimated_hours ? ((t.actual_hours || 0) / t.estimated_hours) : 0;
        const burnColor = percent > 1 ? '#ff4444' : 'rgba(255,255,255,0.8)';
        const assigneeLabel = assigneeNamesForTask(t).join(', ');
        const barLabel = assigneeLabel ? `${t.name} · ${assigneeLabel}` : t.name;
        
        bar.innerHTML = `
            <span class="gantt-task-info">${escHtml(barLabel)}</span>
            <div class="burn-line" style="width: ${Math.min(percent * 100, 100)}%; background: ${burnColor}; box-shadow: 0 0 5px ${burnColor}; pointer-events:none;"></div>
        `;
        bar.title = barLabel;

        body.appendChild(bar);
    });
}

function renderFiles() {
    const list = document.getElementById('file-list');
    list.innerHTML = state.files.map(f => `
        <div class="file-row">
            <div class="file-icon"><i class="fas fa-file-alt"></i></div>
            <div class="project-file-meta">
                <div class="project-file-name">${f.name}</div>
                <div class="project-file-size">${(f.metadata.size / 1024).toFixed(1)} KB</div>
            </div>
            <div class="file-actions">
                <button class="btn-file-action btn-view" onclick="window.previewFile('${f.name}')">View</button>
                <button class="btn-file-action btn-dl" onclick="window.downloadFile('${f.name}')">Download</button>
            </div>
        </div>
    `).join('') || '<div class="project-files-empty">No files uploaded.</div>';
}

function renderLogs() {
    const list = document.getElementById('log-feed');
    const flags = new Map((state.scopeFlags || []).map((flag) => [String(flag.source_id), flag]));
    list.innerHTML = state.notes.map(n => {
        let initials = 'TW';
        if(n.author_name) {
             const parts = n.author_name.split(' ');
             if(parts.length > 1) {
                 initials = (parts[0][0] + parts[parts.length-1][0]).toUpperCase();
             } else {
                 initials = n.author_name.substring(0,2).toUpperCase();
             }
        }
        const flag = flags.get(String(n.id));
        const flagHtml = flag && flag.status === 'open' ? `
            <div style="margin-top:10px; padding:10px; border:1px solid var(--warning-yellow); border-radius:6px;">
                <strong>Possible scope change: needs review</strong>
                ${flag.evidence ? `<div style="margin-top:6px; color:var(--text-bright);">“${escHtml(flag.evidence)}”</div>` : ''}
                ${flag.reason ? `<div style="margin-top:6px; color:var(--text-medium);">${escHtml(flag.reason)}</div>` : ''}
                <div style="display:flex; gap:8px; margin-top:8px;">
                    <button type="button" class="btn-secondary" data-flag-draft="${escHtml(flag.id)}">Draft change order</button>
                    <button type="button" class="btn-secondary" data-flag-dismiss="${escHtml(flag.id)}">Dismiss</button>
                </div>
            </div>` : '';

        return `
        <div class="log-card">
            <div class="log-meta">
                <div class="project-log-author-row">
                    <span class="log-avatar">${initials}</span>
                    <span class="project-log-author-name">${escHtml(n.author_name || 'System')}</span>
                </div>
                <span>${dayjs(n.created_at).format('MMM D, h:mm A')}</span>
            </div>
            <div class="project-log-content">${escHtml(n.content)}</div>
            ${flagHtml}
        </div>
    `}).join('');
    list.querySelectorAll('[data-flag-draft]').forEach((button) => {
        button.addEventListener('click', () => draftChangeOrderFromFlag(button.dataset.flagDraft, button));
    });
    list.querySelectorAll('[data-flag-dismiss]').forEach((button) => {
        button.addEventListener('click', () => dismissScopeFlag(button.dataset.flagDismiss));
    });
}

function renderScopeBaseline() {
    const sourceEl = document.getElementById('scope-baseline-source');
    const noteEl = document.getElementById('scope-baseline-note');
    const scopeEl = document.getElementById('baseline-scope');
    const exclusionsEl = document.getElementById('baseline-exclusions');
    const deliverablesEl = document.getElementById('baseline-deliverables');
    const lockedEl = document.getElementById('baseline-locked');
    const saveBtn = document.getElementById('btn-save-baseline');
    if (!scopeEl) return;
    const row = state.scopeBaseline;
    const canEdit = state.canEditBaseline === true;
    if (sourceEl) sourceEl.textContent = row ? row.source : '';
    if (noteEl) {
        noteEl.textContent = row
            ? (row.locked ? 'Locked. Uncheck Locked and save to edit.' : 'Captured from the proposal or the project description.')
            : 'No baseline yet. Admin or ops can save one from the description.';
    }
    scopeEl.value = row?.scope_text || '';
    exclusionsEl.value = row?.exclusions_text || '';
    deliverablesEl.value = row?.deliverables_text || '';
    lockedEl.checked = row?.locked === true;
    const locked = row?.locked === true;
    [scopeEl, exclusionsEl, deliverablesEl, lockedEl].forEach((el) => { el.disabled = !canEdit || (locked && el !== lockedEl); });
    if (lockedEl) lockedEl.disabled = !canEdit;
    if (saveBtn) saveBtn.hidden = !canEdit;
}

// --- 3. EVENT LISTENERS ---

function setupEventListeners() {
    setupModalListeners();
    document.getElementById('project-search').addEventListener('input', renderProjectList);
    document.getElementById('btn-launch-project').addEventListener('click', openLaunchProjectModal);
    document.getElementById('btn-new-project').addEventListener('click', openNewProjectModal);
    const doProjectsRefresh = async () => {
        const btn = document.getElementById('btn-refresh-projects');
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>'; }
        await loadProjectsList();
        if (state.currentProject) await loadProjectDetails(state.currentProject.id);
        if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-sync-alt"></i>'; }
    };
    document.getElementById('btn-refresh-projects').addEventListener('click', doProjectsRefresh);
    document.getElementById('staleness-refresh-btn')?.addEventListener('click', doProjectsRefresh);

    document.getElementById('dismiss-summary-prompt')?.addEventListener('click', () => {
        const el = document.getElementById('client-summary-prompt');
        if (el) { el.style.display = 'none'; el.classList.add('hidden'); }
    });

    document.getElementById('btn-share-status-link')?.addEventListener('click', async () => {
        if (!state.currentProject) return;

        const basePath = `${window.location.origin}${window.location.pathname.replace(/[^/]*$/, '')}`;
        const portalContactId = getPreferredPortalContactId();

        if (portalContactId != null) {
            const { data: portalToken, error: portalError } = await supabase.rpc('get_or_create_contact_portal_token', { p_contact_id: portalContactId });
            if (portalError) {
                showToast('Could not create portal link: ' + portalError.message, 'error');
                return;
            }
            const url = `${basePath}status.html?portal=${portalToken}&project=${state.currentProject.id}`;
            try {
                await navigator.clipboard.writeText(url);
                if (window.showToast) window.showToast('Customer portal link copied.');
                else showToast('Portal link copied. Customer will see all their projects.', 'success');
            } catch (_) {
                prompt('Copy this customer portal link:', url);
            }
            return;
        }

        // Fallback: if no contact is attached, keep sharing a single-project link.
        let token = state.currentProject.status_token;
        if (!token) {
            const newToken = crypto.randomUUID();
            const { error } = await supabase.from('projects').update({ status_token: newToken }).eq('id', state.currentProject.id);
            if (error) { showToast('Could not create status link: ' + error.message, 'error'); return; }
            state.currentProject.status_token = newToken;
            token = newToken;
        }
        const fallbackUrl = `${basePath}status.html?token=${token}`;
        try {
            await navigator.clipboard.writeText(fallbackUrl);
            if (window.showToast) window.showToast('No client contact on this project; copied single-project status link.');
            else showToast('Copied status link. Add a project contact to use portal links.', 'success');
        } catch (_) {
            prompt('Copy this project status link:', fallbackUrl);
        }
    });

    window.addEventListener('focus', checkStaleness);
    setInterval(checkStaleness, 30000);

    supabase.channel('projects-sync')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'project_tasks' }, async () => {
            await loadProjectsList();
            if (state.currentProject) await loadProjectDetails(state.currentProject.id);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'projects' }, async () => {
            await loadProjectsList();
            if (state.currentProject) await loadProjectDetails(state.currentProject.id);
        })
        .subscribe();
    
    // NEW: BOM Modal
    document.getElementById('btn-add-bom').addEventListener('click', openAddBOMModal);

    // NEW: Add Task Modal
    document.getElementById('btn-add-task')?.addEventListener('click', openAddTaskModal);

    document.getElementById('toggle-hide-zero').addEventListener('change', (e) => {
        state.hideZeroValue = e.target.checked;
        renderProjectList();
    });

    document.getElementById('btn-save-main').addEventListener('click', () => saveProjectDetail());

    document.getElementById('btn-delete-project').addEventListener('click', async () => {
        if (!state.currentProject) return;
        
        const confirmMsg = `Are you sure you want to delete project "${state.currentProject.name}"?\n\nThis will permanently remove the project and all associated tasks. This action cannot be undone.`;
        showModal('Delete Project', confirmMsg, async () => {
            const { error } = await supabase.from('projects').delete().eq('id', state.currentProject.id);

            if (error) {
                showToast('Error deleting project: ' + error.message, 'error');
                return;
            }

            showActionSuccess('Project deleted');
            state.currentProject = null;
            document.getElementById('detail-content').classList.add('hidden');
            document.getElementById('empty-state').classList.remove('hidden');
            await loadProjectsList();
        });
    });

    const btnUpload = document.getElementById('btn-upload-file');
    const fileInput = document.getElementById('file-input');
    const statusSpan = document.getElementById('upload-status');
    
    btnUpload.addEventListener('click', () => fileInput.click());
    
    fileInput.addEventListener('change', async (e) => {
        if(!e.target.files.length) return;
        statusSpan.style.display = 'inline-block';
        
        for(let file of e.target.files) {
            const path = `${state.currentProject.id}/${file.name}`;
            const { error } = await supabase.storage.from('project_files').upload(path, file);
            if(error && !error.message.includes('already exists')) showToast(`Error uploading ${file.name}: ${error.message}`, 'error');
        }
        
        statusSpan.style.display = 'none';
        loadProjectDetails(state.currentProject.id);
    });

    document.querySelectorAll('.tab-link').forEach(btn => {
        btn.addEventListener('click', () => {
            activateProjectTab(btn.dataset.tab);
        });
    });

    document.getElementById('btn-add-log').addEventListener('click', async () => {
        const txt = document.getElementById('new-log-input').value;
        if(!txt) return;
        await createSystemNote(txt);
        document.getElementById('new-log-input').value = '';
        loadProjectDetails(state.currentProject.id);
    });
    document.getElementById('btn-save-baseline')?.addEventListener('click', saveScopeBaseline);
    document.getElementById('baseline-locked')?.addEventListener('change', (event) => {
        const editable = state.canEditBaseline === true && !event.target.checked;
        ['baseline-scope', 'baseline-exclusions', 'baseline-deliverables'].forEach((id) => {
            const field = document.getElementById(id);
            if (field) field.disabled = !editable;
        });
    });
}

// --- HELPERS ---
async function createSystemNote(content) {
    let author = 'System';
    if(state.currentUser && state.currentUser.user_metadata && state.currentUser.user_metadata.full_name) {
        author = state.currentUser.user_metadata.full_name;
    } else if(state.currentUser) {
        author = state.currentUser.email;
    }

    const { data: note, error } = await supabase.from('project_notes').insert({
        project_id: state.currentProject.id,
        author_name: author,
        content: content
    }).select('id, project_id').single();
    if (error || !note?.id) return;
    await invokeApi(supabase, 'scan-note-scope', { body: { project_id: note.project_id, note_id: note.id } });
}

async function saveScopeBaseline() {
    if (!state.currentProject || !state.canEditBaseline) return;
    const payload = {
        project_id: state.currentProject.id,
        source: state.scopeBaseline?.source || 'manual',
        scope_text: document.getElementById('baseline-scope')?.value || '',
        exclusions_text: document.getElementById('baseline-exclusions')?.value || '',
        deliverables_text: document.getElementById('baseline-deliverables')?.value || '',
        locked: document.getElementById('baseline-locked')?.checked === true,
        captured_by: state.currentUser?.id || null,
    };
    const query = state.scopeBaseline?.id
        ? supabase.from('project_scope_baselines').update(payload).eq('id', state.scopeBaseline.id)
        : supabase.from('project_scope_baselines').insert(payload);
    const { error } = await query;
    if (error) { showToast(error.message, 'error'); return; }
    showToast('Scope baseline saved.');
    await loadProjectDetails(state.currentProject.id);
}

async function dismissScopeFlag(flagId) {
    const { error } = await supabase.from('scope_flags').update({
        status: 'dismissed',
        reviewed_by: state.currentUser?.id || null,
        reviewed_at: new Date().toISOString(),
    }).eq('id', flagId);
    if (error) { showToast(error.message, 'error'); return; }
    await loadProjectDetails(state.currentProject.id);
}

async function draftChangeOrderFromFlag(flagId, button) {
    if (!state.currentProject) return;
    if (button) button.disabled = true;
    const { data, error } = await supabase.rpc('draft_scope_change_order', { p_flag_id: flagId });
    if (error) {
        if (button) button.disabled = false;
        showToast(error.message, 'error');
        return;
    }
    showToast(data ? 'Draft change order ready.' : 'Draft change order created.');
    await loadProjectDetails(state.currentProject.id);
}

function addBusinessDays(date, daysToAdd) {
    let d = dayjs(date);
    let added = 0;
    if (daysToAdd === 0) return d;
    while (added < daysToAdd) {
        d = d.add(1, 'day');
        if (d.day() !== 0 && d.day() !== 6) added++;
    }
    return d;
}

// --- FILE HELPERS ---

window.previewFile = async (fileName) => {
    const { data, error } = await supabase.storage.from('project_files').createSignedUrl(`${state.currentProject.id}/${fileName}`, 3600);
    if(data) {
        const wrapper = document.getElementById('file-preview-wrapper');
        const frame = document.getElementById('preview-frame');
        wrapper.style.display = 'block';
        frame.src = data.signedUrl;
    } else {
        showToast("Could not load preview.", 'error');
    }
};

window.downloadFile = async (fileName) => {
    const { data } = await supabase.storage.from('project_files').createSignedUrl(`${state.currentProject.id}/${fileName}`, 60, { download: true });
    if(data) {
        const a = document.createElement('a');
        a.href = data.signedUrl;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    }
};

// --- BOM LOGIC ---
window.deleteBOM = async (id) => {
    showModal('Remove Material Allocation', 'Remove this material allocation?', async () => {
        await supabase.from('project_bom').delete().eq('id', id);
        loadProjectDetails(state.currentProject.id);
    });
}

async function openAddBOMModal() {
    // Fetch inventory
    const { data: items } = await supabase.from('inventory_items').select('*').order('name');
    const safeItems = items || [];

    const options = safeItems.map(i => {
        const unit = i.uom || 'ea';
        const onHand = Number(i.qty_on_hand) || 0;
        return `<option value="${i.id}">${i.sku} - ${i.name} (${onHand} ${unit} in stock)</option>`;
    }).join('');

    showModal('Add Material to BOM', `
        <div class="project-modal-field">
            <label>Select Item</label>
            <select id="bom-item-select" class="form-control project-modal-dark-input">
                <option value="">-- Choose Material --</option>
                ${options}
            </select>
            ${safeItems.length === 0 ? '<div class="project-modal-help">No inventory found. Add items in Inventory module first.</div>' : ''}
        </div>
        <div class="project-modal-grid-two">
            <div>
                <label>Qty Required</label>
                <input type="number" id="bom-req-qty" class="form-control" value="1">
            </div>
            <div>
                <label>Status</label>
                <select id="bom-status" class="form-control project-modal-dark-input">
                    <option value="Pending">Pending</option>
                    <option value="Pulled">Pulled</option>
                    <option value="Ordered">Ordered</option>
                </select>
            </div>
        </div>
        <button id="btn-save-bom" class="btn-primary project-modal-submit">Add Allocation</button>
    `, async () => {});

    setTimeout(() => {
        const saveBtn = document.getElementById('btn-save-bom');
        if(saveBtn) saveBtn.onclick = async () => {
            const itemId = document.getElementById('bom-item-select').value;
            const qty = document.getElementById('bom-req-qty').value;
            const status = document.getElementById('bom-status').value;

            if(!itemId) { showToast("Select an item.", 'error'); return; }

            const qtyNum = parseFloat(qty) || 0;
            const picked = safeItems.find(i => String(i.id) === String(itemId));
            const onHand = Number(picked?.qty_on_hand) || 0;
            await supabase.from('project_bom').insert({
                project_id: state.currentProject.id,
                inventory_item_id: itemId,
                qty_required: qtyNum,
                qty_allocated: Math.min(qtyNum, onHand),
                status: status
            });
            hideModal();
            loadProjectDetails(state.currentProject.id);
        }
    }, 100);
}

function openAddTaskModal() {
    if (!state.currentProject) return;

    const tradeOptions = state.trades.map(t => `<option value="${t.id}">${t.name}</option>`).join('');
    let dependencyOptions = `<option value="">-- None --</option>`;
    state.tasks.forEach(t => {
        dependencyOptions += `<option value="${t.id}">${t.name}</option>`;
    });

    showModal('Add Task', `
        <div class="project-modal-field">
            <label>Task Name</label>
            <input type="text" id="new-task-name" class="form-control project-modal-dark-input" placeholder="e.g. Fabrication">
        </div>
        <div class="project-modal-grid-two">
            <div>
                <label>Trade / Resource</label>
                <select id="new-task-trade" class="form-control project-modal-dark-input">
                    ${tradeOptions}
                </select>
            </div>
            <div>
                <label>Estimated Hours</label>
                <input type="number" id="new-task-est" class="form-control" value="0" min="0" step="0.5">
            </div>
        </div>
        <div class="project-modal-grid-two">
            <div>
                <label>Start Date</label>
                <input type="date" id="new-task-start" class="form-control project-modal-dark-input">
            </div>
            <div>
                <label>End Date</label>
                <input type="date" id="new-task-end" class="form-control project-modal-dark-input">
            </div>
        </div>
        <div class="project-modal-field" style="margin-top: 10px;">
            <label>Depends On</label>
            <select id="new-task-dependency" class="form-control project-modal-dark-input">
                ${dependencyOptions}
            </select>
        </div>
    `, async () => {
        const name = document.getElementById('new-task-name').value.trim();
        const tradeId = document.getElementById('new-task-trade').value;
        const estHrs = parseFloat(document.getElementById('new-task-est').value) || 0;
        const start = document.getElementById('new-task-start').value;
        const end = document.getElementById('new-task-end').value;
        const depId = document.getElementById('new-task-dependency').value || null;

        if(!name) { showToast("Enter a task name.", 'error'); return false; }

        const { error } = await supabase.from('project_tasks').insert({
            project_id: state.currentProject.id,
            name: name,
            trade_id: tradeId,
            estimated_hours: estHrs,
            start_date: start || null,
            end_date: end || null,
            status: 'Pending',
            dependency_task_id: depId
        });

        if (error) {
            showToast('Error adding task: ' + error.message, 'error');
            return false;
        }
        loadProjectDetails(state.currentProject.id);
    }, true, `<button type="button" id="modal-confirm-btn" class="btn-primary">Add Task</button><button type="button" id="modal-cancel-btn" class="btn-secondary">Cancel</button>`);
}

function renderProjectManagerAndFolder(project) {
    const select = document.getElementById('detail-project-manager');
    const urlInput = document.getElementById('detail-onedrive-url');
    const openLink = document.getElementById('detail-onedrive-link');
    if (select) {
        const current = project.project_manager_talent_id;
        const options = ['<option value="">No project manager</option>'].concat(
            (state.crewOptions || []).map(person =>
                `<option value="${person.id}"${String(person.id) === String(current) ? ' selected' : ''}>${escHtml(person.name)}</option>`
            )
        );
        select.innerHTML = options.join('');
    }
    if (urlInput) urlInput.value = project.onedrive_url || '';
    if (openLink) {
        const url = String(project.onedrive_url || '').trim();
        const ok = url && validHttpsUrl(url);
        openLink.hidden = !ok;
        if (ok) openLink.href = url;
    }
}

function renderChangeOrderList() {
    const coListEl = document.getElementById('change-orders-list');
    if (!coListEl) return;
    const orders = state.changeOrders || [];
    if (!orders.length) {
        coListEl.innerHTML = '<li class="project-co-empty">No change orders yet.</li>';
        return;
    }
    coListEl.innerHTML = orders.map(co => {
        const status = co.status || 'draft';
        const actions = [];
        if (status === 'draft') {
            actions.push(`<button type="button" class="btn-secondary project-co-action" data-co-action="submit" data-co-id="${co.id}">Submit for approval</button>`);
        }
        if (status === 'pending_approval' && state.isAdmin) {
            actions.push(`<button type="button" class="btn-primary project-co-action" data-co-action="approve" data-co-id="${co.id}">Approve</button>`);
        }
        if (status === 'approved' && state.isAdmin) {
            actions.push(`<button type="button" class="btn-secondary project-co-action" data-co-action="send" data-co-id="${co.id}">Send to client</button>`);
        }
        const locked = status === 'approved' || status === 'sent_to_client' || status === 'client_approved' || status === 'client_rejected';
        if ((status === 'draft' || status === 'pending' || status === 'pending_approval') || (locked && state.isAdmin)) {
            actions.push(`<button type="button" class="btn-secondary project-co-remove-btn" data-co-action="remove" data-co-id="${co.id}">Remove</button>`);
        }
        const days = co.schedule_impact_days == null ? '' : ` · ${co.schedule_impact_days} days`;
        const cause = co.cause ? ` · ${escHtml(co.cause)}` : '';
        return `<li class="project-co-item">
            <span class="project-co-number">${escHtml(co.co_number || 'CO')}</span>
            ${escHtml(co.description || '—')} · ${formatCurrency(co.amount)}${days}${cause}
            <span class="project-co-chip project-co-chip-${escHtml(status)}">${escHtml(changeOrderStatusLabel(status))}</span>
            ${actions.join(' ')}
        </li>`;
    }).join('');
    coListEl.querySelectorAll('[data-co-action]').forEach(button => {
        button.addEventListener('click', () => handleChangeOrderAction(button.dataset.coAction, button.dataset.coId));
    });
}

async function handleChangeOrderAction(action, id) {
    if (!state.currentProject || !id) return;
    if (action === 'remove') {
        window.deleteChangeOrder(id);
        return;
    }
    const next = { submit: 'pending_approval', approve: 'approved', send: 'sent_to_client' }[action];
    if (!next) return;
    const { error } = await supabase.from('project_change_orders').update({ status: next }).eq('id', id);
    if (error) { showToast(error.message, 'error'); return; }
    await loadProjectDetails(state.currentProject.id);
}

function askDateChange(changes) {
    const impact = scheduleImpactDays(changes);
    const impactText = impact == null
        ? 'A date was cleared or set for the first time.'
        : `Schedule impact: ${impact > 0 ? '+' : ''}${impact} day${Math.abs(impact) === 1 ? '' : 's'}.`;
    const lines = changes.map(change => `${change.field === 'end_date' ? 'Due date' : 'Start date'}: ${change.oldValue || 'none'} → ${change.newValue || 'none'}`).join('<br>');
    return new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            resolve(value);
        };
        showModal('Why did the date change?', `
            <p class="project-modal-help">${lines}</p>
            <p class="project-modal-help">${impactText}</p>
            <div class="project-modal-field-sm">
                <label>Cause</label>
                <label class="project-co-cause"><input type="radio" name="date-cause" value="internal"> Internal</label>
                <label class="project-co-cause"><input type="radio" name="date-cause" value="external"> External</label>
            </div>
            <div class="project-modal-field-sm">
                <label>Reason</label>
                <textarea id="date-change-reason" class="form-control project-modal-dark-input" rows="3" placeholder="Short reason"></textarea>
            </div>
        `, null, false, `
            <button type="button" id="modal-cancel-btn" class="btn-secondary">Cancel</button>
            <button type="button" id="date-change-save" class="btn-primary">Save</button>
            <button type="button" id="date-change-co" class="btn-primary" hidden>Start a change order</button>
        `, () => finish(null));
        document.getElementById('modal-backdrop')?.addEventListener('click', (event) => {
            if (event.target?.id === 'modal-backdrop') finish(null);
        });
        const reasonEl = document.getElementById('date-change-reason');
        const coBtn = document.getElementById('date-change-co');
        const read = () => {
            const cause = document.querySelector('input[name="date-cause"]:checked')?.value || '';
            const reason = reasonEl?.value.trim() || '';
            if (coBtn) coBtn.hidden = cause !== 'external';
            return { cause, reason };
        };
        document.querySelectorAll('input[name="date-cause"]').forEach(input => input.addEventListener('change', read));
        const submit = (startChangeOrder) => {
            const { cause, reason } = read();
            if (cause !== 'internal' && cause !== 'external') { showToast('Choose internal or external.', 'error'); return; }
            if (reason.length < 3) { showToast('Enter a short reason.', 'error'); return; }
            hideModal();
            finish({ cause, reason, startChangeOrder, scheduleImpactDays: impact });
        };
        document.getElementById('date-change-save')?.addEventListener('click', () => submit(false));
        coBtn?.addEventListener('click', () => submit(true));
    });
}

async function saveProjectDetail() {
    if (!state.currentProject) return;
    const project = state.currentProject;
    const newName = document.getElementById('detail-name').value;
    const newStatus = document.getElementById('detail-status').value;
    const newScope = document.getElementById('detail-scope').value;
    const newStartDate = document.getElementById('detail-start-date').value;
    const newDueDate = document.getElementById('detail-due-date').value;
    const newPaymentUrl = document.getElementById('detail-payment-url')?.value?.trim() || null;
    const newClientSummary = document.getElementById('detail-client-summary')?.value?.trim() || null;
    const newFolder = document.getElementById('detail-onedrive-url')?.value?.trim() || null;
    const newManager = document.getElementById('detail-project-manager')?.value || null;
    if (!validHttpsUrl(newFolder)) {
        showToast('Project folder must be an https link.', 'error');
        return;
    }
    const dateChanges = projectDateChanges(project, { start_date: newStartDate, end_date: newDueDate });
    let dateMeta = null;
    if (dateChanges.length) {
        dateMeta = await askDateChange(dateChanges);
        if (!dateMeta) return;
    }
    const summaryChanged = newClientSummary !== (project.client_summary || '');
    const { error } = await supabase.from('projects').update({
        name: newName,
        status: newStatus,
        description: newScope,
        start_date: newStartDate || null,
        end_date: newDueDate || null,
        payment_url: newPaymentUrl,
        client_summary: newClientSummary,
        client_summary_updated_at: summaryChanged ? new Date().toISOString() : project.client_summary_updated_at,
        onedrive_url: newFolder,
        project_manager_talent_id: newManager ? Number(newManager) : null,
    }).eq('id', project.id);
    if (error) {
        console.error('Save Error:', error);
        showToast('Save failed (Check console). Note: Scope saved to logs as backup.', 'error');
        return;
    }
    if (dateMeta) {
        const { error: logError } = await supabase.from('project_date_changes').insert(dateChanges.map(change => ({
            project_id: project.id,
            field_changed: change.field,
            old_value: change.oldValue,
            new_value: change.newValue,
            cause: dateMeta.cause,
            reason: dateMeta.reason,
        })));
        if (logError) showToast('Date saved, but the change log failed: ' + logError.message, 'error');
    }
    if (!state.scopeBaseline && String(newScope || '').trim()) {
        const baseline = buildScopeBaseline({
            projectId: project.id,
            description: newScope,
            userId: state.currentUser?.id || null,
        });
        if (baseline) {
            const { error: baselineError } = await supabase.from('project_scope_baselines').insert(baseline);
            if (baselineError && !/schema cache|does not exist|project_scope_baselines/i.test(baselineError.message || '')) {
                showToast('Project saved. The scope baseline was not saved: ' + baselineError.message, 'error');
            }
        }
    }
    if (newScope !== (project.description || '')) await createSystemNote(`Updated Scope: ${newScope}`);
    if (dateChanges.some(change => change.field === 'end_date')) {
        const due = dateChanges.find(change => change.field === 'end_date');
        await createSystemNote(`Changed Due Date from ${due.oldValue || 'N/A'} to ${due.newValue || 'N/A'} (${dateMeta.cause})`);
    }
    showActionSuccess('Project saved');
    await loadProjectsList();
    await loadProjectDetails(project.id);
    if (dateMeta?.startChangeOrder) {
        openAddChangeOrderModal({
            reason: dateMeta.reason,
            cause: dateMeta.cause,
            scheduleImpactDays: dateMeta.scheduleImpactDays,
            description: dateMeta.reason,
        });
    }
}

function openAddChangeOrderModal(prefill = {}) {
    if (!state.currentProject) return;
    const number = nextChangeOrderNumber((state.changeOrders || []).map(order => order.co_number));
    const reason = prefill.reason || '';
    const description = prefill.description || '';
    const days = prefill.scheduleImpactDays == null ? '' : String(prefill.scheduleImpactDays);
    const cause = prefill.cause === 'external' || prefill.cause === 'internal' ? prefill.cause : '';
    showModal(`Add change order ${number}`, `
        <div class="project-modal-field-sm">
            <label>Description</label>
            <input type="text" id="co-description" class="form-control project-modal-dark-input" value="${escHtml(description).replace(/"/g, '&quot;')}" placeholder="What is changing">
        </div>
        <div class="project-modal-field-sm">
            <label>Reason</label>
            <textarea id="co-reason" class="form-control project-modal-dark-input" rows="3">${escHtml(reason)}</textarea>
        </div>
        <div class="project-modal-grid-two">
            <div>
                <label>Cost impact ($)</label>
                <input type="number" id="co-amount" class="form-control project-modal-dark-input" step="0.01" value="0">
            </div>
            <div>
                <label>Schedule impact (days)</label>
                <input type="number" id="co-days" class="form-control project-modal-dark-input" step="1" value="${escHtml(days)}">
            </div>
        </div>
        <div>
            <label>Cause</label>
            <select id="co-cause" class="form-control project-modal-dark-input">
                <option value="">Select</option>
                <option value="internal" ${cause === 'internal' ? 'selected' : ''}>Internal</option>
                <option value="external" ${cause === 'external' ? 'selected' : ''}>External</option>
            </select>
        </div>
    `, async (modalBody) => {
        const desc = (modalBody.querySelector('#co-description')?.value || '').trim();
        const why = (modalBody.querySelector('#co-reason')?.value || '').trim();
        const amount = parseFloat(modalBody.querySelector('#co-amount')?.value, 10);
        const dayText = modalBody.querySelector('#co-days')?.value;
        const selectedCause = modalBody.querySelector('#co-cause')?.value || null;
        if (!desc) { showToast('Enter a description.', 'error'); return false; }
        if (isNaN(amount)) { showToast('Enter a cost impact.', 'error'); return false; }
        const payload = {
            project_id: state.currentProject.id,
            co_number: number,
            description: desc,
            reason: why || null,
            amount,
            cause: selectedCause,
            status: 'draft',
        };
        if (dayText !== '' && dayText != null) payload.schedule_impact_days = parseInt(dayText, 10);
        const { error } = await supabase.from('project_change_orders').insert(payload);
        if (error) { showToast('Error adding change order: ' + error.message, 'error'); return false; }
        await loadProjectDetails(state.currentProject.id);
    });
}

window.deleteChangeOrder = async (id) => {
    showModal('Remove Change Order', 'Remove this change order?', async () => {
        await supabase.from('project_change_orders').delete().eq('id', id);
        if (state.currentProject) loadProjectDetails(state.currentProject.id);
    });
};

// --- NEW PROJECT (no deal) ---
async function openNewProjectModal() {
    const [{ data: accounts }, { data: templates }, { data: templateTasks }] = await Promise.all([
        supabase.from('accounts').select('id, name').order('name'),
        supabase.from('project_templates').select('id, name').order('name'),
        supabase.from('project_template_tasks').select('template_id, trade_id, name, estimated_hours, sort_order').order('sort_order')
    ]);
    const accountOptions = (accounts || []).map(account =>
        `<option value="${account.id}">${String(account.name || '').replace(/</g, '&lt;')}</option>`
    ).join('');
    const templateOptions = (templates || []).map(template =>
        `<option value="${template.id}">${String(template.name || '').replace(/</g, '&lt;')}</option>`
    ).join('');
    const today = dayjs().format('YYYY-MM-DD');

    showModal('New Project', `
        <div class="form-group">
            <label>Account (optional)</label>
            <select id="new-project-account" class="form-control"><option value="">No account</option>${accountOptions}</select>
        </div>
        <div class="form-group">
            <label>Project name</label>
            <input type="text" id="new-project-name" class="form-control">
        </div>
        <div class="form-group">
            <label>Value</label>
            <input type="number" id="new-project-value" class="form-control" min="0" step="0.01" value="0">
        </div>
        <div class="form-group">
            <label>Template</label>
            <select id="new-project-template" class="form-control">
                ${templateOptions || '<option value="">No templates yet</option>'}
                <option value="blank">Blank project (no tasks)</option>
            </select>
        </div>
        <div class="form-group">
            <label>Start date</label>
            <input type="date" id="new-project-start" class="form-control" value="${today}">
        </div>
        <div class="form-group">
            <label>Description</label>
            <textarea id="new-project-description" class="form-control" rows="3" placeholder="Scope of the work"></textarea>
        </div>
    `, async () => {
        const confirmBtn = document.getElementById('modal-confirm-btn');
        const release = () => {
            if (!confirmBtn) return;
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Create';
        };
        const name = document.getElementById('new-project-name')?.value.trim();
        if (!name) { showToast('Project name is required.', 'error'); return false; }
        if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = 'Creating…'; }

        const accountId = document.getElementById('new-project-account')?.value || '';
        const templateId = document.getElementById('new-project-template')?.value || 'blank';
        const startValue = document.getElementById('new-project-start')?.value || today;
        const value = parseFloat(document.getElementById('new-project-value')?.value) || 0;
        const description = document.getElementById('new-project-description')?.value?.trim() || '';
        const tasks = templateId && templateId !== 'blank'
            ? (templateTasks || []).filter(task => String(task.template_id) === String(templateId)).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
            : [];

        let cursor = dayjs(startValue);
        let endDate = startValue;
        const scheduled = tasks.map(task => {
            const end = addBusinessDays(cursor, 5);
            const row = { ...task, start: cursor.format('YYYY-MM-DD'), end: end.format('YYYY-MM-DD') };
            endDate = row.end;
            cursor = addBusinessDays(end, 1);
            return row;
        });

        const payload = {
            name,
            start_date: startValue,
            end_date: endDate,
            project_value: value,
            description: description || null,
            status: 'Pre-Production',
            client_summary: null,
            client_summary_updated_at: null
        };
        if (accountId) payload.account_id = Number(accountId);

        const { data: projectRows, error } = await supabase.from('projects').insert([payload]).select();
        if (error) { release(); showToast(error.message, 'error'); return false; }
        const projectId = projectRows?.[0]?.id;
        if (!projectId) { release(); showToast('Project creation failed: missing inserted id.', 'error'); return false; }
        try { sessionStorage.setItem('tw-show-project', String(projectId)); } catch (_) {}
        const baseline = buildScopeBaseline({
            projectId,
            description,
            userId: state.currentUser?.id || null,
        });
        if (baseline) {
            const { error: baselineError } = await supabase.from('project_scope_baselines').insert(baseline);
            if (baselineError && !/schema cache|does not exist|project_scope_baselines/i.test(baselineError.message || '')) {
                showToast('Project created. The scope baseline was not saved: ' + baselineError.message, 'error');
            }
        }

        let prevTaskId = null;
        for (const task of scheduled) {
            const { data: taskData } = await supabase.from('project_tasks').insert({
                project_id: projectId,
                trade_id: task.trade_id || null,
                name: task.name,
                start_date: task.start,
                end_date: task.end,
                estimated_hours: task.estimated_hours || 0,
                dependency_task_id: prevTaskId
            }).select().single();
            if (taskData?.id) prevTaskId = taskData.id;
        }

        if (accountId) {
            const { data: accountContacts } = await supabase.from('contacts').select('id').eq('account_id', accountId);
            if (accountContacts?.length) {
                await supabase.from('project_contacts').insert(
                    accountContacts.map(contact => ({ project_id: projectId, contact_id: contact.id, role: 'Client' }))
                );
            }
        }

        await loadProjectsList();
        await loadProjectDetails(projectId);
        showToast('Project created.', 'success');
    }, true, `<button type="button" id="modal-confirm-btn" class="btn-primary">Create</button><button type="button" id="modal-cancel-btn" class="btn-secondary">Cancel</button>`);
}

// --- LAUNCH MODAL ---
async function openLaunchProjectModal(preSelectDealId) {
    await openSharedProjectLaunchModal({
        supabase,
        dayjs,
        addBusinessDays,
        showModal,
        showToast,
        formatCurrency,
        trades: state.trades,
        preSelectDealId,
        onSuccess: async () => {
            await loadProjectsList();
        }
    });
}

function getProjectStatusClass(status) {
    if (status === 'In Progress') return 'project-list-status-inprogress';
    if (status === 'Completed') return 'project-list-status-completed';
    return 'project-list-status-default';
}
