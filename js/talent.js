import { 
    SUPABASE_URL, 
    SUPABASE_ANON_KEY, 
    showModal, 
    hideModal, 
    setupUserMenuAndAuth, 
    loadSVGs,
    setupGlobalSearch,
    runWhenNavReady,
    hideGlobalLoader,
    showToast
} from './shared_constants.js';
import { mountTimeRequests } from './time-requests-ui.js';
import { mountTimeApprovals } from './time-entry-ui.js';
import { talentLoginStatus } from './time-extension.js';
import { coverageBlock, placementBlock, renderSuggestionCard, suggestCrew } from './schedule-suggestions.js';

const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const dayjs = window.dayjs;

document.addEventListener("DOMContentLoaded", async () => {
    runWhenNavReady(async () => {
        try {
    // ------------------------------------------------------------------------
    // 1. INITIALIZATION
    // ------------------------------------------------------------------------
    await loadSVGs();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { hideGlobalLoader(); window.location.href = 'index.html'; return; }
    await setupUserMenuAndAuth(supabase, { currentUser: user });
    await setupGlobalSearch(supabase, user);

    // ------------------------------------------------------------------------
    // 2. STATE
    // ------------------------------------------------------------------------
    const STALE_AFTER_MS = 2 * 60 * 1000;
    let state = {
        talent: [],
        trades: [],
        skills: [],
        availability: [],
        assignments: [],
        activeTasks: [],
        unassignedTasks: [],
        internalProjectID: null,
        // Default timeline starts at today (forward-looking by default).
        viewDate: dayjs().startOf('day'),
        daysToShow: 30,
        filterTradeId: null,
        filterProjectId: null,
        filterProjectName: null,
        lastLoadedAt: null,
        isAdmin: false,
        isOps: false,
        seeds: [],
        accessToken: '',
        logins: []
    };
    const sessionRes = await supabase.auth.getSession();
    state.accessToken = sessionRes.data?.session?.access_token || '';
    const [adminRes, opsRes] = await Promise.all([
        supabase.rpc('is_admin'),
        supabase.rpc('is_ops'),
    ]);
    state.isAdmin = adminRes.data === true;
    state.isOps = opsRes.data === true;
    document.getElementById('btn-suggest-crew')?.classList.toggle('hidden', !state.isOps);
    document.getElementById('btn-trade-seeds')?.classList.toggle('hidden', !state.isAdmin);
    if (state.isAdmin) {
        const { data: logins } = await supabase.rpc('admin_users_list');
        state.logins = logins || [];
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

    const TRADE_COLORS = { 1: '#546E7A', 2: '#1E88E5', 3: '#D4AF37', 4: '#8D6E63', 5: '#66BB6A', 6: '#7E57C2' };
    const DEFAULT_HOURS_PER_WEEK = 40;
    function getTradeColor(id) { return TRADE_COLORS[id] || 'var(--primary-gold)'; }
    function getAssignmentBookedHours(assignment) {
        const explicit = Number(assignment?.hours);
        if (Number.isFinite(explicit) && explicit > 0) return explicit;
        const linkedTask = assignment?.project_tasks || state.activeTasks.find(t => String(t.id) === String(assignment?.task_id));
        const est = Number(linkedTask?.estimated_hours);
        const normalized = Number.isFinite(est) && est > 0 ? est : 8;
        if (linkedTask) return Math.min(normalized, 8);
        return 0;
    }
    function formatHours(value) {
        const n = Number(value);
        if (!Number.isFinite(n)) return '0';
        return String(Math.round(n * 10) / 10);
    }
    function isZzTestCrew(person) {
        return String(person?.name || '').startsWith('ZZ ');
    }
    function isClosedTaskStatus(status) {
        const s = String(status || '').trim().toLowerCase();
        return s === 'completed' || s === 'complete';
    }

    // ------------------------------------------------------------------------
    // 3. LISTENERS
    // ------------------------------------------------------------------------
    const prevBtn = document.getElementById('prev-week-btn');
    const nextBtn = document.getElementById('next-week-btn');
    const filterEl = document.getElementById('trade-filter');
    const internalBtn = document.getElementById('btn-internal-task');

    if (prevBtn) prevBtn.addEventListener('click', () => { state.viewDate = state.viewDate.subtract(7, 'day'); renderMatrix(); });
    if (nextBtn) nextBtn.addEventListener('click', () => { state.viewDate = state.viewDate.add(7, 'day'); renderMatrix(); });
    if (filterEl) filterEl.addEventListener('change', (e) => { state.filterTradeId = e.target.value ? parseInt(e.target.value) : null; renderMatrix(); });
    if (internalBtn) internalBtn.addEventListener('click', openInternalTaskModal);
    document.getElementById('btn-capacity-report')?.addEventListener('click', openCapacityReportModal);
    document.getElementById('btn-suggest-crew')?.addEventListener('click', openSuggestCrewModal);
    document.getElementById('btn-trade-seeds')?.addEventListener('click', openTradeSeedsModal);

    const talentRefreshBtn = document.getElementById('talent-refresh-btn');
    const doTalentRefresh = async () => {
        if (talentRefreshBtn) { talentRefreshBtn.disabled = true; talentRefreshBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Refresh'; }
        await loadTalentData();
        if (talentRefreshBtn) { talentRefreshBtn.disabled = false; talentRefreshBtn.innerHTML = '<i class="fas fa-sync-alt"></i> Refresh'; }
    };
    if (talentRefreshBtn) talentRefreshBtn.addEventListener('click', doTalentRefresh);
    document.getElementById('staleness-refresh-btn')?.addEventListener('click', doTalentRefresh);

    window.addEventListener('focus', checkStaleness);
    setInterval(checkStaleness, 30000);

    supabase.channel('talent-sync')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'project_tasks' }, () => loadTalentData())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'projects' }, () => loadTalentData())
        .subscribe();

    const gridCanvas = document.getElementById('matrix-grid-canvas');
    const sidebarList = document.getElementById('matrix-resource-list');
    const dateHeader = document.getElementById('matrix-date-header');
    
    if (gridCanvas && sidebarList && dateHeader) {
        gridCanvas.addEventListener('scroll', () => {
            dateHeader.scrollLeft = gridCanvas.scrollLeft;
            sidebarList.scrollTop = gridCanvas.scrollTop;
        });
    }

    // ------------------------------------------------------------------------
    // 4. DATA FETCHING (project_tasks + task_assignments = real-time vs Schedule/Projects)
    // ------------------------------------------------------------------------
    async function loadTalentData() {
        console.log("Loading Talent Matrix Data...");
        
        let { data: internalProj } = await supabase.from('projects').select('id').eq('name', 'Shop Infrastructure').single();
        if (!internalProj) {
            const { data: newProj } = await supabase.from('projects').insert({ name: 'Shop Infrastructure', status: 'Internal', project_value: 0 }).select().single();
            state.internalProjectID = newProj?.id;
        } else {
            state.internalProjectID = internalProj.id;
        }

        const [talentRes, tradeRes, skillRes, availRes, assignRes, activeRes, seedRes] = await Promise.all([
            supabase.from('shop_talent').select('*').eq('active', true).order('name'),
            supabase.from('shop_trades').select('*').order('name'),
            supabase.from('talent_skills').select('*'),
            supabase.from('talent_availability').select('*'),
            supabase.from('task_assignments').select(`*, project_tasks (id, project_id, name, trade_id, estimated_hours, projects(name, account_id))`),
            supabase.from('project_tasks').select('*, projects(name, account_id), shop_trades(name)').neq('status', 'Completed').neq('status', 'Complete'),
            supabase.from('schedule_trade_seeds').select('id, trade_id, talent_id')
        ]);

        state.talent = talentRes.data || [];
        state.trades = tradeRes.data || [];
        state.skills = skillRes.data || [];
        state.availability = availRes.data || [];
        state.assignments = assignRes.data || [];
        state.seeds = seedRes.error ? [] : (seedRes.data || []);
        state.activeTasks = (activeRes.data || []).filter(task => !isClosedTaskStatus(task.status));

        state.lastLoadedAt = Date.now();
        hideStalenessBanner();
        recalcStagingLane(); 
        populateFilterDropdown();
        renderMatrix();
        void mountTimeRequests({
            supabase,
            element: document.getElementById('time-requests-panel'),
            showModal,
            showToast,
            accessToken: state.accessToken,
            userId: user.id,
        });
        const me = state.talent.find((person) => String(person.auth_user_id) === String(user.id));
        const approvalPanel = document.getElementById('time-approval-panel');
        if (state.isOps || me?.is_leader === true) {
            void mountTimeApprovals({
                supabase,
                element: approvalPanel,
                showToast,
                people: state.talent,
            });
        } else if (approvalPanel) {
            approvalPanel.innerHTML = '';
        }
    }

    function recalcStagingLane() {
        const tasksSource = state.filterProjectId
            ? state.activeTasks.filter(t => t.project_id == state.filterProjectId)
            : state.activeTasks;
        state.unassignedTasks = tasksSource.filter(task => {
            const hoursBooked = state.assignments
                .filter(a => String(a.task_id) === String(task.id))
                .reduce((sum, a) => sum + getAssignmentBookedHours(a), 0);
            const remaining = (task.estimated_hours || 0) - hoursBooked;

            task.remaining_hours = remaining > 0 ? remaining : 0;
            task.hours_booked = hoursBooked;

            return remaining > 0;
        }).sort((a, b) => dayjs(a.start_date).diff(dayjs(b.start_date)));

        renderStagingLane();
    }

    function populateFilterDropdown() {
        const sel = document.getElementById('trade-filter');
        if(!sel) return;
        const currentVal = sel.value;
        sel.innerHTML = '<option value="">ALL FUNCTIONS</option>';
        state.trades.forEach(trade => {
            sel.innerHTML += `<option value="${trade.id}">${trade.name.toUpperCase()}</option>`;
        });
        if(currentVal) sel.value = currentVal;
    }

    // ------------------------------------------------------------------------
    // 5. RENDER STAGING LANE
    // ------------------------------------------------------------------------
    function renderStagingLane() {
        const list = document.getElementById('unassigned-pool-list');
        const count = document.getElementById('pool-count');
        const filterChip = document.getElementById('staging-project-filter-chip');
        if (!list) return;

        list.innerHTML = '';
        count.textContent = `${state.unassignedTasks.length} Pending`;

        if (filterChip) {
            if (state.filterProjectId && state.filterProjectName) {
                filterChip.style.display = 'flex';
                filterChip.innerHTML = `<span class="talent-filter-label">Showing:</span> <span class="talent-filter-value">${state.filterProjectName}</span> <a href="talent.html" id="staging-clear-filter" class="talent-filter-clear-link">Clear</a>`;
                const clearBtn = document.getElementById('staging-clear-filter');
                if (clearBtn) clearBtn.addEventListener('click', (e) => { e.preventDefault(); state.filterProjectId = null; state.filterProjectName = null; history.replaceState({}, '', 'talent.html'); recalcStagingLane(); renderMatrix(); });
            } else {
                filterChip.style.display = 'none';
                filterChip.innerHTML = '';
            }
        }

        state.unassignedTasks.forEach(task => {
            const card = document.createElement('div');
            card.className = 'pool-card';
            card.draggable = true;

            const color = getTradeColor(task.trade_id);
            card.style.borderTopColor = color;
            const tradeLabel = String(task.shop_trades?.name || '').trim();

            const total = task.estimated_hours || 8;
            const booked = task.hours_booked || 0;
            const remaining = task.remaining_hours;
            const percent = Math.min((booked / total) * 100, 100);
            const s = dayjs(task.start_date).format('MMM D');
            const projectId = task.project_id;
            const scheduleUrl = projectId ? `schedule.html?project_id=${projectId}` : 'schedule.html';
            const projectsUrl = projectId ? `projects.html` : 'projects.html';

            card.innerHTML = `
                <div>
                    <div class="talent-pool-card-header">
                        <span class="talent-pool-trade" style="color:${color};">${tradeLabel}</span>
                        <span class="talent-pool-hours-pill">
                            ${formatHours(booked)} / ${formatHours(total)} hrs
                        </span>
                    </div>
                    <div class="talent-pool-task-name">${task.name}</div>
                    <div class="talent-pool-project-name">${task.projects?.name}</div>
                </div>
                <div class="talent-pool-footer">
                    <div class="talent-pool-progress-wrap">
                        <div style="width:${percent}%; height:100%; background:${color};"></div>
                    </div>
                    <div class="talent-pool-meta-row">
                        <span class="talent-pool-date"><i class="far fa-calendar"></i> ${s}</span>
                        <span class="talent-pool-remaining" style="color:${color};">${formatHours(remaining)}h left</span>
                        <a href="${scheduleUrl}" class="staging-link talent-pool-schedule-link" title="View on Schedule" onclick="event.stopPropagation();">Schedule</a>
                    </div>
                </div>
            `;
            card.addEventListener('dragstart', (e) => handleDragStart(e, task, { mode: 'copy' }));
            card.addEventListener('dragend', handleDragEnd);
            list.appendChild(card);
        });
    }

    // ------------------------------------------------------------------------
    // 6. RENDER MATRIX (HORIZONTAL TIME BLOCKS)
    // ------------------------------------------------------------------------
    function renderMatrix() {
        // Hide Internal duplicate roster rows in the matrix (safer than merging IDs).
        let visibleTalent = state.talent.filter(t => String(t.resource_type || '').toLowerCase() !== 'internal');
        if (state.filterTradeId) {
            const skilledTalentIds = state.skills.filter(s => s.trade_id === state.filterTradeId).map(s => s.talent_id);
            visibleTalent = visibleTalent.filter(t => skilledTalentIds.includes(t.id));
        }

        const endViewDate = state.viewDate.add(state.daysToShow - 1, 'day');
        document.getElementById('current-week-label').textContent = `${state.viewDate.format('MMM D')} - ${endViewDate.format('MMM D')}`;

        const containerEl = document.getElementById('matrix-grid-canvas');
        const containerHeight = containerEl ? containerEl.clientHeight : 600;
        const totalRows = visibleTalent.length || 1;
        let calculatedHeight = Math.floor((containerHeight - 20) / totalRows); 
        if (calculatedHeight < 60) calculatedHeight = 60; 
        const rowHeightStyle = `${calculatedHeight}px`;

        const dateHeaderEl = document.getElementById('matrix-date-header');
        let headerHtml = '';
        const colWidth = 140; // Wider columns for horizontal stacking

        for(let i = 0; i < state.daysToShow; i++) {
            const d = state.viewDate.add(i, 'day');
            const dateStr = d.format('YYYY-MM-DD');
            const isWeekend = d.day() === 0 || d.day() === 6;
            const isToday = d.isSame(dayjs(), 'day');

            // This is "Total Shop Load" for that day across ALL visible people
            // But we want "Load vs Capacity" for the header
            // Let's sum up individual capacities
            const capacityTalent = visibleTalent.filter(t => !isZzTestCrew(t));
            const capacityIds = capacityTalent.map(t => t.id);
            const ptoIds = new Set(state.availability.filter(a => a.date === dateStr && a.status === 'PTO' && capacityIds.includes(a.talent_id)).map(a => a.talent_id));
            // Day capacity = Σ(hours_per_week)/5 for real crew not on PTO. ZZ test names stay on the rows only.
            const totalCapacityHours = capacityTalent.reduce((sum, t) => {
                if (ptoIds.has(t.id)) return sum;
                const hpw = Number(t.hours_per_week);
                return sum + ((Number.isFinite(hpw) && hpw > 0 ? hpw : 40) / 5);
            }, 0);
            
            const visibleBookings = state.assignments.filter(a => a.assigned_date === dateStr && capacityIds.includes(a.talent_id));
            const visibleLoadHours = visibleBookings.reduce((sum, a) => sum + getAssignmentBookedHours(a), 0);

            const metricClass = visibleLoadHours > totalCapacityHours
                ? 'talent-header-metric-over'
                : (visibleLoadHours > 0 && visibleLoadHours >= totalCapacityHours * 0.9 ? 'talent-header-metric-warn' : (visibleLoadHours > 0 ? 'talent-header-metric-good' : ''));

            headerHtml += `
                <div class="talent-header-cell ${isWeekend ? 'talent-header-weekend' : ''} ${isToday ? 'talent-header-today' : ''}" style="min-width:${colWidth}px; width:${colWidth}px;">
                    <div class="talent-header-day ${isToday ? 'talent-header-day-today' : ''}">${d.format('DD')}</div>
                    <div class="talent-header-weekday">${d.format('ddd')}</div>
                    <div class="talent-header-metric ${metricClass}">
                        ${formatHours(visibleLoadHours)}h / ${formatHours(totalCapacityHours)}h
                    </div>
                </div>`;
        }
        dateHeaderEl.innerHTML = headerHtml;

        const resList = document.getElementById('matrix-resource-list');
        const gridCanvas = document.getElementById('matrix-grid-canvas');
        resList.innerHTML = '';
        gridCanvas.innerHTML = '';

        visibleTalent.forEach((person) => {
            const rowBg = 'rgba(255,255,255,0.02)';
            const sidebarItem = document.createElement('div');
            sidebarItem.className = 'talent-row-item'; 
            sidebarItem.dataset.talentId = person.id;
            sidebarItem.style.height = rowHeightStyle;
            sidebarItem.style.backgroundColor = rowBg;
            sidebarItem.style.display = 'flex';
            sidebarItem.style.alignItems = 'center';
            sidebarItem.style.padding = '0 15px';
            sidebarItem.style.borderBottom = '1px solid var(--border-color)';
            sidebarItem.style.transition = 'opacity 0.2s';
            
            const personSkills = state.skills.filter(s => s.talent_id === person.id).map(s => {
                const t = state.trades.find(tr => tr.id === s.trade_id); return t ? t.name : '';
            }).join(', ');

            const login = state.logins.find((row) => String(row.user_id) === String(person.auth_user_id));
            const loginStatus = talentLoginStatus(person, login);
            sidebarItem.innerHTML = `
                <div class="talent-avatar-pill">${getInitials(person.name)}</div>
                <div class="talent-person-meta">
                    <div class="talent-name-clickable talent-name-strong">${person.name} <span style="font-size:0.7rem;font-weight:500;color:var(--text-dim);">${loginStatus}</span></div>
                    <div class="talent-skills-summary">${personSkills || 'No Skills'}</div>
                </div>`;
            sidebarItem.querySelector('.talent-name-clickable').addEventListener('click', () => openSkillsModal(person));
            resList.appendChild(sidebarItem);

            const gridRow = document.createElement('div');
            gridRow.className = 'matrix-grid-row';
            gridRow.dataset.talentId = person.id;
            gridRow.style.height = rowHeightStyle;
            gridRow.style.backgroundColor = rowBg;
            gridRow.style.borderBottom = '1px solid var(--border-color)';
            gridRow.style.transition = 'opacity 0.2s, background 0.2s';

            for(let i = 0; i < state.daysToShow; i++) {
                const d = state.viewDate.add(i, 'day');
                const dateStr = d.format('YYYY-MM-DD');
                const isWeekend = d.day() === 0 || d.day() === 6;

                const avail = state.availability.find(a => a.talent_id === person.id && a.date === dateStr);
                let dailyAssignments = state.assignments.filter(a => a.talent_id === person.id && a.assigned_date === dateStr);
                if (state.filterProjectId) {
                    dailyAssignments = dailyAssignments.filter(a => {
                        const t = state.activeTasks.find(task => task.id === a.task_id);
                        return t && t.project_id == state.filterProjectId;
                    });
                }

                const cell = document.createElement('div');
                cell.className = 'grid-cell';
                cell.dataset.date = dateStr;
                cell.dataset.talentId = person.id;
                
                cell.style.minWidth = `${colWidth}px`;
                cell.style.width = `${colWidth}px`;
                cell.style.height = '100%';
                cell.style.borderRight = '1px solid var(--border-color)';
                cell.style.cursor = 'pointer';
                cell.style.display = 'flex';
                cell.style.flexDirection = 'row'; // HORIZONTAL STACKING
                cell.style.alignItems = 'center'; // Center vertically
                cell.style.padding = '4px'; 
                cell.style.gap = '2px';
                cell.style.overflow = 'hidden';
                cell.style.boxSizing = 'border-box';
                cell.style.minWidth = '0';
                cell.style.position = 'relative';
                cell.style.transition = 'background 0.2s';
                
                if (isWeekend) cell.style.backgroundColor = 'rgba(255, 50, 50, 0.08)';

                if (avail && avail.status === 'PTO') {
                    cell.style.background = 'repeating-linear-gradient(45deg, rgba(255,255,255,0.05), rgba(255,255,255,0.05) 10px, rgba(255,255,255,0.02) 10px, rgba(255,255,255,0.02) 20px)';
                    cell.style.justifyContent = 'center';
                    cell.innerHTML = '<i class="fas fa-plane talent-pto-icon"></i>';
                } else if (dailyAssignments.length > 0) {
                    
                    const dayHours = dailyAssignments.reduce((sum, assign) => sum + getAssignmentBookedHours(assign), 0);
                    const overHours = dayHours - 8;
                    if (overHours > 0) {
                        cell.classList.add('talent-cell-over');
                        const badge = document.createElement('span');
                        badge.className = 'talent-overbook-badge';
                        badge.textContent = `+${formatHours(overHours)}h`;
                        cell.appendChild(badge);
                    }
                    dailyAssignments.forEach(assign => {
                        const task = assign.project_tasks;
                        const tradeColor = getTradeColor(task.trade_id);
                        
                        const hours = getAssignmentBookedHours(assign);
                        const share = dayHours > 8 ? hours / dayHours : hours / 8;

                        const chip = document.createElement('div');
                        chip.className = 'talent-chip';
                        chip.style.backgroundColor = 'rgba(255, 255, 255, 0.1)';
                        chip.style.borderLeft = `3px solid ${tradeColor}`;
                        chip.style.color = 'white';
                        chip.style.fontSize = '0.65rem';
                        chip.style.height = '80%';
                        chip.style.flex = dayHours > 8 ? `${hours} 1 0px` : `0 1 ${share * 100}%`;
                        chip.style.width = dayHours > 8 ? 'auto' : `${share * 100}%`;
                        chip.style.maxWidth = dayHours > 8 ? '100%' : `${share * 100}%`;
                        chip.style.minWidth = '0';
                        chip.style.boxSizing = 'border-box';
                        chip.style.borderRadius = '2px';
                        chip.style.overflow = 'hidden';
                        chip.style.display = 'flex';
                        chip.style.flexDirection = 'column';
                        chip.style.justifyContent = 'center';
                        chip.style.padding = '0 4px';
                        chip.style.cursor = 'grab';
                        chip.draggable = true;
                        
                        chip.innerHTML = `
                            <div class="talent-chip-hours" style="color:${tradeColor};">${formatHours(hours)}h</div>
                            <div class="talent-chip-name">${task.name}</div>
                        `;
                        chip.title = `${task.projects?.name} - ${task.name} (${formatHours(hours)} hrs)`;
                        chip.addEventListener('dragstart', (e) => handleDragStart(e, task, {
                            mode: 'move',
                            sourceTalentId: person.id,
                            sourceDate: dateStr
                        }));
                        chip.addEventListener('click', (e) => {
                            e.stopPropagation();
                            openAssignedChipDetailModal(person, dateStr, assign, avail);
                        });
                        chip.addEventListener('dragend', handleDragEnd);
                        
                        cell.appendChild(chip);
                    });
                }

                cell.addEventListener('mouseenter', () => { if(dailyAssignments.length === 0 && !avail) cell.style.backgroundColor = 'var(--bg-medium)'; });
                cell.addEventListener('mouseleave', () => { if(dailyAssignments.length === 0 && !avail) cell.style.backgroundColor = isWeekend ? 'rgba(255, 50, 50, 0.08)' : 'transparent'; });
                cell.addEventListener('click', () => handleCellClick(person, dateStr, avail, dailyAssignments[0]));
                cell.addEventListener('dragover', handleDragOver);
                cell.addEventListener('dragenter', handleDragEnter);
                cell.addEventListener('dragleave', handleDragLeave);
                cell.addEventListener('drop', (e) => handleDrop(e, person, dateStr));

                gridRow.appendChild(cell);
            }
            gridCanvas.appendChild(gridRow);
        });
    }

    // ------------------------------------------------------------------------
    // 7. DRAG AND DROP (OPTIMIZED & OPTIMISTIC)
    // ------------------------------------------------------------------------
    let draggingPayload = null;

    function handleDragStart(e, task, options = {}) {
        draggingPayload = {
            task,
            mode: options.mode || 'copy',
            sourceTalentId: options.sourceTalentId ?? null,
            sourceDate: options.sourceDate ?? null
        };
        e.dataTransfer.setData('text/plain', JSON.stringify({ taskId: task.id }));
        e.dataTransfer.effectAllowed = draggingPayload.mode === 'move' ? 'move' : 'copy';
        const matchingTalentIds = state.skills.filter(s => s.trade_id === task.trade_id).map(s => s.talent_id);
        document.querySelectorAll('.talent-row-item').forEach(item => {
            const tId = parseInt(item.dataset.talentId);
            if (matchingTalentIds.includes(tId)) item.classList.add('talent-row-highlight');
            else item.classList.add('talent-row-dimmed');
        });
    }

    function handleDragEnd(e) {
        draggingPayload = null;
        document.querySelectorAll('.talent-row-item').forEach(item => item.classList.remove('talent-row-highlight', 'talent-row-dimmed'));
        document.querySelectorAll('.grid-cell').forEach(cell => cell.classList.remove('grid-cell-droppable'));
    }

    function handleDragOver(e) {
        e.preventDefault();
        e.dataTransfer.dropEffect = draggingPayload?.mode === 'move' ? 'move' : 'copy';
    }

    async function writeTaskAssignment({ task, person, dateStr, hours }) {
        const { error: upsertError } = await supabase.from('task_assignments').upsert({
            task_id: task.id,
            talent_id: person.id,
            assigned_date: dateStr,
            hours,
        }, { onConflict: 'task_id, talent_id, assigned_date' });
        if (upsertError) return upsertError;
        const { error: availError } = await supabase.from('talent_availability').delete().match({
            talent_id: person.id,
            date: dateStr,
        });
        if (availError) return availError;
        if (!task.assigned_talent_id) {
            const { error: taskError } = await supabase.from('project_tasks').update({
                assigned_talent_id: person.id,
            }).eq('id', task.id);
            if (taskError) return taskError;
            task.assigned_talent_id = person.id;
        }
        return null;
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function suggestionWorld(rangeStart, rangeEnd, catalog) {
        return {
            tasks: state.unassignedTasks.filter(task => !isZzTestCrew({ name: task.name }) && !isZzTestCrew({ name: task.projects?.name })).map(task => ({
                id: task.id,
                name: task.name,
                project_id: task.project_id,
                project_name: task.projects?.name || '',
                account_id: task.projects?.account_id ?? null,
                trade_id: task.trade_id,
                estimated_hours: task.estimated_hours,
                remaining_hours: task.remaining_hours,
                start_date: task.start_date,
                end_date: task.end_date,
                dependency_task_id: task.dependency_task_id,
            })),
            catalog: catalog || [],
            people: state.talent,
            skills: state.skills,
            availability: state.availability,
            assignments: state.assignments.map(row => ({
                task_id: row.task_id,
                talent_id: row.talent_id,
                assigned_date: row.assigned_date,
                hours: getAssignmentBookedHours(row),
                trade_id: row.project_tasks?.trade_id ?? null,
                task_name: row.project_tasks?.name || '',
                project_id: row.project_tasks?.project_id ?? null,
                project_name: row.project_tasks?.projects?.name || '',
                account_id: row.project_tasks?.projects?.account_id ?? null,
                talent_name: state.talent.find(person => String(person.id) === String(row.talent_id))?.name || '',
            })),
            seeds: state.seeds,
            trades: state.trades,
            rangeStart,
            rangeEnd,
            today: dayjs().format('YYYY-MM-DD'),
        };
    }
    function handleDragEnter(e) { e.preventDefault(); if (e.target.classList.contains('grid-cell')) e.target.classList.add('grid-cell-droppable'); }
    function handleDragLeave(e) { if (e.target.classList.contains('grid-cell')) e.target.classList.remove('grid-cell-droppable'); }

    async function handleDrop(e, person, dateStr) {
        e.preventDefault();
        e.target.classList.remove('grid-cell-droppable');
        if (!draggingPayload?.task) return;
        const { task: draggingTask, mode, sourceTalentId, sourceDate } = draggingPayload;

        // No-op for dropping moved chip into the same cell.
        if (mode === 'move' && sourceTalentId === person.id && sourceDate === dateStr) {
            draggingPayload = null;
            return;
        }

        const hasSkill = state.skills.some(s => s.talent_id === person.id && s.trade_id === draggingTask.trade_id);
        if (!hasSkill && !confirm(`${person.name} is not tagged for this trade. Assign anyway?`)) return;

        // Prompt for explicit hours. Default is a string so OK on the untouched value returns "8", not a blank.
        let explicitHours = null;
        const estimated = Number(draggingTask.estimated_hours);
        const defaultHours = String(Number.isFinite(estimated) && estimated > 0 ? Math.min(estimated, 8) : 8);
        const hoursInput = prompt(`How many hours will ${person.name} work on this task on ${dayjs(dateStr).format('MMM D')}?`, defaultHours);

        if (hoursInput === null) {
            draggingPayload = null;
            return;
        }

        const hoursText = String(hoursInput).trim();
        const parsedHours = /^\d+(\.\d+)?$/.test(hoursText) ? Number(hoursText) : NaN;
        if (!Number.isFinite(parsedHours) || parsedHours <= 0) {
            alert('Invalid hours entered. Enter a number greater than 0.');
            draggingPayload = null;
            return;
        }
        explicitHours = parsedHours;

        // --- OPTIMISTIC UI UPDATE START ---
        // 1. Create a fake assignment object mimicking DB structure
        const optimisticAssignment = {
            task_id: draggingTask.id,
            talent_id: person.id,
            assigned_date: dateStr,
            hours: explicitHours, // Add explicit hours
            project_tasks: draggingTask // Nested object for renderer
        };

        // 2. Push/update local state
        if (mode === 'move' && sourceTalentId != null && sourceDate) {
            state.assignments = state.assignments.filter(a =>
                !(a.task_id === draggingTask.id && a.talent_id === sourceTalentId && a.assigned_date === sourceDate)
            );
        }
        const alreadyAssignedHere = state.assignments.some(a =>
            a.task_id === draggingTask.id && a.talent_id === person.id && a.assigned_date === dateStr
        );
        if (!alreadyAssignedHere) {
            state.assignments.push(optimisticAssignment);
        } else {
            // Update existing optimistic assignment with new hours
            const existing = state.assignments.find(a => a.task_id === draggingTask.id && a.talent_id === person.id && a.assigned_date === dateStr);
            if (existing) existing.hours = explicitHours;
        }

        // 3. Remove from pool (visually) if it was the last chunk (simple logic: just refresh pool)
        // We trigger re-renders immediately
        renderMatrix();
        recalcStagingLane(); // Updates pool visuals
        // --- OPTIMISTIC UI UPDATE END ---

        // 4. PERFORM DATABASE OPERATIONS
        let error = null;
        if (mode === 'move' && sourceTalentId != null && sourceDate) {
            const { error: deleteError } = await supabase
                .from('task_assignments')
                .delete()
                .match({ task_id: draggingTask.id, talent_id: sourceTalentId, assigned_date: sourceDate });
            if (deleteError) error = deleteError;
        }
        if (!error) {
            error = await writeTaskAssignment({
                task: draggingTask,
                person,
                dateStr,
                hours: explicitHours,
            });
        }

        if (!error) {
            // Background sync to ensure consistency (DB is source of truth)
            setTimeout(() => loadTalentData(), 500); 
        } else {
            console.error("Drop Error:", error);
            alert("Could not schedule task.");
            // Rollback via source-of-truth refresh.
            await loadTalentData();
        }
        draggingPayload = null;
    }

    // ------------------------------------------------------------------------
    // 8. INTERNAL TASK MODAL
    // ------------------------------------------------------------------------
    function openInternalTaskModal() {
        const tradeOptions = state.trades.map(t => `<option value="${t.id}">${t.name}</option>`).join('');
        showModal('Create Internal Task', `
            <div class="talent-modal-intro">
                Schedule maintenance, shop cleanup, or internal projects.
            </div>
            <div class="form-grid talent-modal-grid-two">
                <div><label>Category</label><select id="int-task-trade" class="form-control talent-modal-dark-select">${tradeOptions}</select></div>
                <div><label>Name</label><input type="text" id="int-task-name" class="form-control" placeholder="e.g. Machine Maintenance"></div>
                <div><label>Start Date</label><input type="date" id="int-task-start" class="form-control" value="${dayjs().format('YYYY-MM-DD')}"></div>
                <div><label>Duration (Hours)</label><input type="number" id="int-task-hours" class="form-control" value="8"></div>
            </div>
            <button id="btn-save-internal" class="btn-primary talent-modal-full-btn">Add to Schedule</button>
        `, async () => {});

        setTimeout(() => {
            const saveBtn = document.getElementById('btn-save-internal');
            if(saveBtn) saveBtn.onclick = async () => {
                const name = document.getElementById('int-task-name').value;
                const tradeId = document.getElementById('int-task-trade').value;
                const start = document.getElementById('int-task-start').value;
                const hours = parseInt(document.getElementById('int-task-hours').value) || 8;
                if (!name) return;
                await supabase.from('project_tasks').insert({
                    project_id: state.internalProjectID,
                    trade_id: tradeId,
                    name: name,
                    start_date: start,
                    end_date: start,
                    estimated_hours: hours,
                    status: 'Pending'
                });
                hideModal(); loadTalentData();
            };
        }, 100);
    }

    // ------------------------------------------------------------------------
    // 9. ASSIGNMENT MODAL & HELPERS
    // ------------------------------------------------------------------------
    function getInitials(name) { return name ? name.split(' ').map(n => n[0]).join('').substring(0,2).toUpperCase() : 'TW'; }
    
    function openSkillsModal(person) {
        const escapeHtml = (value) => String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
        const currentSkillIds = state.skills.filter(s => s.talent_id === person.id).map(s => s.trade_id);
        const skillPills = state.trades.map(trade => {
            const isChecked = currentSkillIds.includes(trade.id);
            return `
                <button
                    type="button"
                    class="talent-skill-pill ${isChecked ? 'active' : ''}"
                    data-trade-id="${trade.id}"
                    aria-pressed="${isChecked ? 'true' : 'false'}"
                >
                    ${escapeHtml(trade.name)}
                </button>
            `;
        }).join('');
        const loginFields = state.isAdmin ? `
            <div style="margin-top:16px;padding-top:12px;border-top:1px solid var(--border-color);">
                <label style="display:flex;gap:8px;align-items:center;margin-bottom:10px;">
                    <input id="talent-is-leader" type="checkbox" ${person.is_leader ? 'checked' : ''}> Leader
                </label>
                <div class="talent-modal-intro">Link a login. Pick an email, paste one, or invite them.</div>
                <div id="talent-login-status" style="margin-bottom:8px;color:var(--text-dim);">${escapeHtml(talentLoginStatus(person, state.logins.find((row) => String(row.user_id) === String(person.auth_user_id))))}</div>
                <select id="talent-login-select" class="form-control" style="margin-bottom:8px;">
                    <option value="">${person.auth_user_id ? 'Keep the current link' : 'Not linked'}</option>
                </select>
                <input id="talent-login-email" class="form-control" type="email" placeholder="name@company.com">
                <button type="button" id="talent-invite-btn" class="btn-secondary" style="margin-top:8px;">Invite to app</button>
            </div>` : '';
        const modalBodyEl = showModal(
            `Manage Skills: ${person.name}`,
            `
                <div class="talent-skills-modal-body">
                    <div class="talent-modal-intro talent-modal-intro-lg">Select capabilities.</div>
                    <div id="skills-checklist-container" class="talent-skills-grid">
                        ${skillPills || '<div class="talent-modal-empty">No trades found.</div>'}
                    </div>
                    ${loginFields}
                </div>
            `,
            async () => {
                const container = document.getElementById('skills-checklist-container');
                if (!container) return false;
                if (state.isAdmin) {
                    const isLeader = document.getElementById('talent-is-leader')?.checked === true;
                    const { error: roleError } = await supabase.from('shop_talent').update({ is_leader: isLeader }).eq('id', person.id);
                    if (roleError) { showToast(roleError.message, 'error'); return false; }
                    const email = (document.getElementById('talent-login-email')?.value || '').trim();
                    const picked = document.getElementById('talent-login-select')?.value || '';
                    if (email) {
                        const { error } = await supabase.rpc('admin_link_crew_by_email', { p_talent_id: person.id, p_email: email });
                        if (error) { showToast(error.message, 'error'); return false; }
                    } else if (picked) {
                        const { error } = await supabase.from('shop_talent').update({ auth_user_id: picked }).eq('id', person.id);
                        if (error) { showToast(error.message, 'error'); return false; }
                    }
                }
                const selectedTradeIds = Array.from(container.querySelectorAll('.talent-skill-pill.active'))
                    .map(el => parseInt(el.dataset.tradeId, 10))
                    .filter(Number.isFinite);
                await supabase.from('talent_skills').delete().eq('talent_id', person.id);
                if (selectedTradeIds.length > 0) {
                    await supabase
                        .from('talent_skills')
                        .insert(selectedTradeIds.map(tid => ({ talent_id: person.id, trade_id: tid })));
                }
                loadTalentData();
                return true;
            }
        );
        if (state.isAdmin) {
            document.getElementById('talent-invite-btn')?.addEventListener('click', async () => {
                const email = (document.getElementById('talent-login-email')?.value || '').trim();
                if (!email) { showToast('Enter an email to invite.', 'error'); return; }
                const button = document.getElementById('talent-invite-btn');
                if (button) button.disabled = true;
                try {
                    const res = await fetch('/api/invite', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            Authorization: `Bearer ${state.accessToken}`,
                        },
                        body: JSON.stringify({ talent_id: person.id, email }),
                    });
                    const payload = await res.json().catch(() => ({}));
                    if (!res.ok) { showToast(payload.error || 'Invite failed.', 'error'); return; }
                    showToast('Invite sent.');
                    hideModal();
                    const { data: logins } = await supabase.rpc('admin_users_list');
                    state.logins = logins || [];
                    loadTalentData();
                } finally {
                    if (button) button.disabled = false;
                }
            });
            supabase.rpc('admin_users_list').then(({ data }) => {
                const select = document.getElementById('talent-login-select');
                if (!select || !data) return;
                const options = data.map((login) => {
                    const selected = String(login.user_id) === String(person.auth_user_id) ? 'selected' : '';
                    const label = login.email || login.full_name || login.user_id;
                    return `<option value="${escapeHtml(login.user_id)}" ${selected}>${escapeHtml(label)}</option>`;
                }).join('');
                select.insertAdjacentHTML('beforeend', options);
            });
        }

        if (modalBodyEl) {
            const container = modalBodyEl.querySelector('#skills-checklist-container');
            container?.addEventListener('click', (e) => {
                const pill = e.target.closest('.talent-skill-pill');
                if (!pill) return;
                const nextState = !pill.classList.contains('active');
                pill.classList.toggle('active', nextState);
                pill.setAttribute('aria-pressed', nextState ? 'true' : 'false');
            });
        }
    }

    function handleCellClick(person, dateStr, avail, currentAssignment) {
        const d = dayjs(dateStr);
        const viableTasks = state.activeTasks.filter(t => {
            const active = (d.isSame(dayjs(t.start_date)) || d.isAfter(dayjs(t.start_date))) && (d.isSame(dayjs(t.end_date)) || d.isBefore(dayjs(t.end_date)));
            if(state.filterTradeId) return active && t.trade_id === state.filterTradeId;
            return active;
        });
        const currentTask = currentAssignment
            ? (currentAssignment.project_tasks || state.activeTasks.find(t => t.id === currentAssignment.task_id))
            : null;
        const mergedTasks = [...viableTasks];
        if (currentTask && !mergedTasks.some(t => t.id === currentTask.id)) {
            mergedTasks.unshift(currentTask);
        }
        const assignedTaskId = currentAssignment ? currentAssignment.task_id : '';
        const taskOptions = mergedTasks.map(t => `<option value="${t.id}" ${assignedTaskId == t.id ? 'selected' : ''}>${t.projects?.name || 'Project'} - ${t.name}</option>`).join('');
        const isPTO = avail && avail.status === 'PTO';

        showModal(`Schedule: ${person.name}`, `
            <div class="talent-schedule-modal-header"><h4 class="talent-schedule-modal-date">${dayjs(dateStr).format('dddd, MMM D, YYYY')}</h4></div>
            <div class="talent-schedule-modal-grid">
                <div class="talent-schedule-panel">
                    <label class="talent-schedule-label">Assign Task (Range)</label>
                    <div class="talent-schedule-range-row"><input type="date" id="assign-start" class="form-control talent-modal-flex-input" value="${dateStr}"><input type="date" id="assign-end" class="form-control talent-modal-flex-input" value="${dateStr}"></div>
                    ${mergedTasks.length > 0 ? `<select id="assign-task-select" class="form-control talent-modal-dark-select talent-schedule-select"><option value="">-- No Assignment --</option>${taskOptions}</select><button id="btn-save-assign" class="btn-primary talent-modal-full-btn">Save Allocation</button>` : `<div class="talent-modal-empty">No tasks found.</div>`}
                </div>
                <div class="talent-schedule-panel">
                    <label class="talent-schedule-label">PTO Range</label>
                    <div class="talent-schedule-range-row"><input type="date" id="pto-start-date" class="form-control talent-modal-flex-input" value="${dateStr}"><input type="date" id="pto-end-date" class="form-control talent-modal-flex-input" value="${dateStr}"></div>
                    <div class="talent-schedule-toggle-row"><button id="btn-mark-avail" class="talent-schedule-toggle-btn ${!isPTO ? 'talent-schedule-toggle-avail' : ''}">Clear</button><button id="btn-mark-pto" class="talent-schedule-toggle-btn ${isPTO ? 'talent-schedule-toggle-pto' : ''}">Mark PTO</button></div>
                </div>
            </div>
        `, async () => {});

        setTimeout(() => {
            const assignBtn = document.getElementById('btn-save-assign');
            const ptoBtn = document.getElementById('btn-mark-pto');
            const availBtn = document.getElementById('btn-mark-avail');

            if(assignBtn) assignBtn.onclick = async () => {
                const taskId = document.getElementById('assign-task-select').value;
                const start = dayjs(document.getElementById('assign-start').value);
                const end = dayjs(document.getElementById('assign-end').value);
                const diff = end.diff(start, 'day');
                await supabase.from('task_assignments').delete().eq('talent_id', person.id).gte('assigned_date', start.format('YYYY-MM-DD')).lte('assigned_date', end.format('YYYY-MM-DD'));
                if (taskId) {
                    const inserts = [];
                    for(let i=0; i<=diff; i++) {
                        const day = start.add(i, 'day');
                        if(day.day() !== 0 && day.day() !== 6) inserts.push({ task_id: parseInt(taskId), talent_id: person.id, assigned_date: day.format('YYYY-MM-DD') });
                    }
                    if(inserts.length > 0) {
                        await supabase.from('task_assignments').insert(inserts);
                        await supabase.from('talent_availability').delete().eq('talent_id', person.id).gte('date', start.format('YYYY-MM-DD')).lte('date', end.format('YYYY-MM-DD'));
                    }
                }
                hideModal(); loadTalentData();
            };

            if(ptoBtn) ptoBtn.onclick = async () => {
                const start = dayjs(document.getElementById('pto-start-date').value);
                const end = dayjs(document.getElementById('pto-end-date').value);
                const diff = end.diff(start, 'day');
                const upsertData = [];
                for(let i=0; i<=diff; i++) upsertData.push({ talent_id: person.id, date: start.add(i, 'day').format('YYYY-MM-DD'), status: 'PTO' });
                await supabase.from('talent_availability').upsert(upsertData, { onConflict: 'talent_id, date' });
                await supabase.from('task_assignments').delete().eq('talent_id', person.id).gte('assigned_date', start.format('YYYY-MM-DD')).lte('assigned_date', end.format('YYYY-MM-DD'));
                hideModal(); loadTalentData();
            };

            if(availBtn) availBtn.onclick = async () => {
                await supabase.from('talent_availability').delete().eq('talent_id', person.id).gte('date', document.getElementById('pto-start-date').value).lte('date', document.getElementById('pto-end-date').value);
                hideModal(); loadTalentData();
            };
        }, 100);
    }

    function openAssignedChipDetailModal(person, dateStr, assignment, avail) {
        const task = assignment?.project_tasks || state.activeTasks.find(t => t.id === assignment?.task_id);
        if (!task) {
            handleCellClick(person, dateStr, avail, assignment);
            return;
        }
        const fullTask = state.activeTasks.find(t => String(t.id) === String(task.id)) || task;
        const resolvedProjectId = fullTask.project_id ?? task.project_id ?? null;
        const projectName = task.projects?.name || 'Project';
        const scheduleParams = new URLSearchParams();
        if (resolvedProjectId != null) scheduleParams.set('project_id', String(resolvedProjectId));
        if (task.id != null) scheduleParams.set('task_id', String(task.id));
        const scheduleUrl = scheduleParams.toString() ? `schedule.html?${scheduleParams.toString()}` : 'schedule.html';

        const projectsParams = new URLSearchParams();
        if (resolvedProjectId != null) projectsParams.set('project_id', String(resolvedProjectId));
        if (task.id != null) projectsParams.set('task_id', String(task.id));
        projectsParams.set('tab', 'timeline');
        const projectsUrl = projectsParams.toString() ? `projects.html?${projectsParams.toString()}` : 'projects.html';
        const startLabel = task.start_date ? dayjs(task.start_date).format('MMM D, YYYY') : '—';
        const endLabel = task.end_date ? dayjs(task.end_date).format('MMM D, YYYY') : '—';
        const assignedLabel = dayjs(dateStr).format('ddd, MMM D, YYYY');
        showModal(`Assignment: ${person.name}`, `
            <div class="talent-modal-intro talent-modal-intro-lg">Assigned task details</div>
            <div class="talent-schedule-panel" style="margin-bottom:12px;">
                <label class="talent-schedule-label">Project</label>
                <div>${projectName}</div>
                <label class="talent-schedule-label" style="margin-top:10px;">Task</label>
                <div>${task.name}</div>
                <label class="talent-schedule-label" style="margin-top:10px;">Assigned day</label>
                <div>${assignedLabel}</div>
                <label class="talent-schedule-label" style="margin-top:10px;">Task window</label>
                <div>${startLabel} to ${endLabel}</div>
                <label class="talent-schedule-label" style="margin-top:10px;">Estimated hours</label>
                <div>${formatHours(task.estimated_hours ?? 0)}h</div>
            </div>
            <div class="talent-schedule-toggle-row">
                <a href="${scheduleUrl}" class="btn-secondary talent-modal-flex-input" style="text-align:center; text-decoration:none;">Open in Schedule</a>
                <a href="${projectsUrl}" class="btn-secondary talent-modal-flex-input" style="text-align:center; text-decoration:none;">Open in Projects</a>
            </div>
            <div class="talent-schedule-toggle-row" style="margin-top:8px;">
                <button id="btn-edit-chip-assign" class="btn-primary talent-modal-flex-input">Edit Assignment</button>
                <button id="btn-remove-chip-assign" class="btn-secondary talent-modal-flex-input">Remove This Day</button>
            </div>
        `, async () => {});

        setTimeout(() => {
            document.getElementById('btn-edit-chip-assign')?.addEventListener('click', () => {
                hideModal();
                handleCellClick(person, dateStr, avail, assignment);
            });
            document.getElementById('btn-remove-chip-assign')?.addEventListener('click', async () => {
                await supabase.from('task_assignments').delete().match({
                    task_id: assignment.task_id,
                    talent_id: person.id,
                    assigned_date: dateStr
                });
                hideModal();
                loadTalentData();
            });
        }, 50);
    }

    function openSuggestCrewModal() {
        if (!state.isOps) return;
        const start = state.viewDate.format('YYYY-MM-DD');
        const end = state.viewDate.add(6, 'day').format('YYYY-MM-DD');
        showModal('Suggest crew', `
            <p class="talent-modal-intro">Suggestions only. Nothing is scheduled until you accept or swap.</p>
            <div class="talent-suggest-range">
                <label>From <input type="date" id="suggest-start" class="form-control" value="${start}"></label>
                <label>To <input type="date" id="suggest-end" class="form-control" value="${end}"></label>
                <button type="button" id="suggest-run" class="btn-primary">Suggest crew</button>
            </div>
            <div id="suggest-results" class="talent-suggest-results"></div>
        `, null, false, '<button id="modal-cancel-btn" class="btn-secondary">Close</button>');
        document.getElementById('suggest-run')?.addEventListener('click', runCrewSuggestions);
    }

    async function runCrewSuggestions() {
        const button = document.getElementById('suggest-run');
        const results = document.getElementById('suggest-results');
        const rangeStart = document.getElementById('suggest-start')?.value;
        const rangeEnd = document.getElementById('suggest-end')?.value;
        if (!results || !rangeStart || !rangeEnd || rangeStart > rangeEnd) {
            showToast('Choose a start and end date.', 'error');
            return;
        }
        if (button) button.disabled = true;
        const missing = [...new Set(state.unassignedTasks
            .map(task => task.dependency_task_id)
            .filter(id => id && !state.activeTasks.some(task => String(task.id) === String(id))))];
        let catalog = state.activeTasks.map(task => ({
            id: task.id,
            name: task.name,
            end_date: task.end_date,
            project_name: task.projects?.name || '',
        }));
        if (missing.length) {
            const { data } = await supabase.from('project_tasks').select('id, name, end_date, projects(name)').in('id', missing);
            catalog = catalog.concat((data || []).map(task => ({
                id: task.id,
                name: task.name,
                end_date: task.end_date,
                project_name: task.projects?.name || '',
            })));
        }
        const input = suggestionWorld(rangeStart, rangeEnd, catalog);
        const rows = suggestCrew(input);
        if (!rows.length) {
            results.innerHTML = '<div class="talent-modal-empty">No one fits those dates.</div>';
            if (button) button.disabled = false;
            return;
        }
        const batchId = crypto.randomUUID();
        const { data, error } = await supabase.from('schedule_suggestions').insert(rows.map(row => ({
            batch_id: batchId,
            task_id: row.task_id,
            talent_id: row.talent_id,
            suggested_date: row.suggested_date,
            hours: row.hours,
            rank: row.rank,
            score: row.score,
            reason: row.reason,
        }))).select('id, task_id, talent_id, suggested_date, hours, rank, reason');
        if (button) button.disabled = false;
        if (error || !data) {
            results.innerHTML = `<div class="talent-modal-empty">${escapeHtml(error?.message || 'Could not save suggestions.')}</div>`;
            return;
        }
        const savedRows = data.map(row => {
            const source = rows.find(item => String(item.task_id) === String(row.task_id) && item.rank === row.rank);
            return {
                ...row,
                kind: source?.kind || 'plan',
                slot_key: source?.slot_key || `${row.task_id}|${row.suggested_date}`,
            };
        });
        const planBySlot = new Map(savedRows.filter(row => row.kind === 'plan').map(row => [row.slot_key, row.id]));
        savedRows.forEach(row => {
            if (row.kind === 'alternative') row.plan_id = planBySlot.get(row.slot_key) || null;
        });
        const saved = new Map(savedRows.map(row => [String(row.id), row]));
        results._catalog = catalog;
        results._rangeStart = rangeStart;
        results._rangeEnd = rangeEnd;
        results._saved = saved;
        const ordered = [...savedRows].sort((a, b) => String(a.task_id).localeCompare(String(b.task_id)) || a.rank - b.rank);
        results.innerHTML = ordered.map(row => suggestionCard(row)).join('');
        results.querySelectorAll('[data-suggest-action]').forEach(control => {
            control.addEventListener('click', () => decideSuggestion(control));
        });
    }

    function suggestionCard(row) {
        const task = state.unassignedTasks.find(item => String(item.id) === String(row.task_id))
            || state.activeTasks.find(item => String(item.id) === String(row.task_id));
        const person = state.talent.find(item => String(item.id) === String(row.talent_id));
        const others = state.talent.filter(item => String(item.id) !== String(row.talent_id) && !isZzTestCrew(item));
        const options = others.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join('');
        const title = `${task?.projects?.name || task?.project_name || 'Task'} · ${task?.name || 'Task'}`;
        return renderSuggestionCard(row, {
            title,
            personName: person?.name || 'Person',
            dateLabel: dayjs(row.suggested_date).format('ddd MMM D'),
            hoursLabel: formatHours(row.hours),
            swapOptions: options,
        });
    }

    function slotCards(slot) {
        const results = document.getElementById('suggest-results');
        if (!results || !slot) return [];
        return [...results.querySelectorAll('[data-slot]')].filter(card => card.dataset.slot === slot);
    }

    function setSlotEnabled(slot, enabled) {
        slotCards(slot).forEach(card => {
            card.querySelectorAll('button, select').forEach(control => { control.disabled = !enabled; });
        });
    }

    async function decideSuggestion(control) {
        const results = document.getElementById('suggest-results');
        const card = control.closest('article[data-suggestion-id]');
        const id = card?.dataset.suggestionId;
        const action = control.dataset.suggestAction;
        const suggestion = results?._saved?.get(String(id));
        if (!suggestion || !action || control.disabled) return;
        if (suggestion.kind === 'alternative' && action === 'accepted') return;
        const outcomeId = suggestion.kind === 'alternative' && action === 'swapped'
            ? suggestion.plan_id
            : id;
        if (action === 'rejected') {
            const logged = await recordSuggestionOutcome(card, id, { outcome: 'rejected' });
            if (logged && suggestion.kind !== 'alternative') setSlotEnabled(suggestion.slot_key, false);
            return;
        }
        if (!outcomeId) {
            showToast('That suggestion is no longer on the list.', 'error');
            return;
        }
        setSlotEnabled(suggestion.slot_key, false);
        await loadTalentData();
        const input = suggestionWorld(results._rangeStart, results._rangeEnd, results._catalog);
        const swapId = suggestion.kind === 'alternative'
            ? suggestion.talent_id
            : (action === 'swapped' ? card.querySelector('.talent-suggest-swap')?.value : suggestion.talent_id);
        const person = state.talent.find(item => String(item.id) === String(swapId));
        const task = state.activeTasks.find(item => String(item.id) === String(suggestion.task_id));
        if (!person || !task) {
            setSlotEnabled(suggestion.slot_key, true);
            showToast('That person or task is no longer available.', 'error');
            return;
        }
        if (action === 'swapped' && String(person.id) === String(results._saved.get(String(outcomeId))?.talent_id)) {
            setSlotEnabled(suggestion.slot_key, true);
            showToast('Pick a different person to swap.', 'error');
            return;
        }
        const covered = coverageBlock(task, suggestion.hours);
        if (covered) {
            setSlotEnabled(suggestion.slot_key, true);
            showToast(covered, 'error');
            return;
        }
        const block = placementBlock(input, {
            task,
            talentId: person.id,
            date: suggestion.suggested_date,
            hours: Number(suggestion.hours),
        });
        if (block) {
            setSlotEnabled(suggestion.slot_key, true);
            showToast(block, 'error');
            return;
        }
        const writeError = await writeTaskAssignment({
            task,
            person,
            dateStr: suggestion.suggested_date,
            hours: Number(suggestion.hours),
        });
        if (writeError) {
            setSlotEnabled(suggestion.slot_key, true);
            showToast(writeError.message || 'Could not schedule that day.', 'error');
            return;
        }
        const outcome = action === 'swapped' ? {
            outcome: 'swapped',
            outcome_talent_id: person.id,
        } : { outcome: 'accepted' };
        const logged = await recordSuggestionOutcome(card, outcomeId, outcome);
        if (!logged) {
            setSlotEnabled(suggestion.slot_key, true);
            return;
        }
        setSlotEnabled(suggestion.slot_key, false);
        showToast(action === 'swapped' ? `Swapped to ${person.name}.` : `Assigned ${person.name}.`);
        await loadTalentData();
    }

    async function recordSuggestionOutcome(card, id, patch) {
        const { error } = await supabase.from('schedule_suggestions').update(patch).eq('id', id);
        if (error) {
            showToast(error.message || 'Could not save that decision.', 'error');
            return false;
        }
        card.querySelectorAll('button, select').forEach(control => { control.disabled = true; });
        return true;
    }

    function openTradeSeedsModal() {
        if (!state.isAdmin) return;
        const tradeOptions = state.trades.map(trade => `<option value="${trade.id}">${escapeHtml(trade.name)}</option>`).join('');
        const people = state.talent.filter(person => !isZzTestCrew(person));
        const personOptions = people.map(person => `<option value="${person.id}">${escapeHtml(person.name)}</option>`).join('');
        const rows = state.seeds.map(seed => {
            const trade = state.trades.find(item => String(item.id) === String(seed.trade_id));
            const person = state.talent.find(item => String(item.id) === String(seed.talent_id));
            return `<li data-seed-id="${escapeHtml(seed.id)}">${escapeHtml(trade?.name || 'Trade')} → ${escapeHtml(person?.name || 'Person')} <button type="button" class="btn-secondary" data-remove-seed="${escapeHtml(seed.id)}">Remove</button></li>`;
        }).join('');
        showModal('Trade seeds', `
            <p class="talent-modal-intro">Optional cold-start mapping. This list stays empty until you add one.</p>
            ${rows ? `<ul class="talent-seed-list">${rows}</ul>` : '<div class="talent-modal-empty">No trade seeds yet.</div>'}
            <div class="talent-suggest-range">
                <select id="seed-trade" class="form-control">${tradeOptions}</select>
                <select id="seed-person" class="form-control">${personOptions}</select>
                <button type="button" id="seed-add" class="btn-primary">Add</button>
            </div>
        `, null, false, '<button id="modal-cancel-btn" class="btn-secondary">Close</button>');
        document.getElementById('seed-add')?.addEventListener('click', async () => {
            const tradeId = document.getElementById('seed-trade')?.value;
            const talentId = document.getElementById('seed-person')?.value;
            if (!tradeId || !talentId) return;
            const { error } = await supabase.from('schedule_trade_seeds').insert({ trade_id: tradeId, talent_id: talentId });
            if (error) { showToast(error.message, 'error'); return; }
            showToast('Trade seed added.');
            await loadTalentData();
            openTradeSeedsModal();
        });
        document.querySelectorAll('[data-remove-seed]').forEach(button => {
            button.addEventListener('click', async () => {
                const { error } = await supabase.from('schedule_trade_seeds').delete().eq('id', button.dataset.removeSeed);
                if (error) { showToast(error.message, 'error'); return; }
                showToast('Trade seed removed.');
                await loadTalentData();
                openTradeSeedsModal();
            });
        });
    }

    function openCapacityReportModal() {
        const rangeStart = state.viewDate.startOf('day');
        const rangeEnd = rangeStart.add(state.daysToShow, 'day');
        const weeks = [];
        for (let cursor = rangeStart; cursor.isBefore(rangeEnd); cursor = cursor.add(7, 'day')) {
            const next = cursor.add(7, 'day');
            weeks.push({
                start: cursor.format('YYYY-MM-DD'),
                end: next.isAfter(rangeEnd) ? rangeEnd : next,
                label: 'Week of ' + cursor.format('MMM D'),
                order: weeks.length
            });
        }
        const reportTalent = state.talent.filter(p => !isZzTestCrew(p));
        const capacityByPerson = {};
        reportTalent.forEach(p => {
            capacityByPerson[p.id] = Number(p.hours_per_week) || DEFAULT_HOURS_PER_WEEK;
        });
        const loadByPersonWeek = {};
        state.assignments.forEach(a => {
            if (!reportTalent.some(p => String(p.id) === String(a.talent_id))) return;
            const d = dayjs(a.assigned_date).startOf('day');
            if (d.isBefore(rangeStart) || !d.isBefore(rangeEnd)) return;
            const week = weeks.find(w => !d.isBefore(dayjs(w.start)) && d.isBefore(w.end));
            if (!week) return;
            const key = `${a.talent_id}|${week.start}`;
            loadByPersonWeek[key] = (loadByPersonWeek[key] || 0) + getAssignmentBookedHours(a);
        });
        const rows = [];
        weeks.forEach(w => {
            reportTalent.forEach(p => {
                const cap = capacityByPerson[p.id] || DEFAULT_HOURS_PER_WEEK;
                const booked = loadByPersonWeek[`${p.id}|${w.start}`] || 0;
                const pct = cap > 0 ? Math.round((booked / cap) * 100) : 0;
                const over = booked > cap;
                rows.push({ weekOrder: w.order, weekLabel: w.label, name: p.name, booked, cap, pct, over });
            });
        });
        rows.sort((a, b) => {
            if (a.weekOrder !== b.weekOrder) return a.weekOrder - b.weekOrder;
            return a.name.localeCompare(b.name);
        });
        const overloadPeople = new Set(rows.filter(r => r.over).map(r => r.name)).size;
        const tableRows = rows.map(r =>
            `<tr class="${r.over ? 'talent-capacity-row-over' : ''}">
                <td>${r.name}</td><td>${r.weekLabel}</td><td>${formatHours(r.booked)}h</td><td>${formatHours(r.cap)}h</td>
                <td class="${r.over ? 'talent-capacity-pct-over' : ''}">${r.pct}%</td>
                <td>${r.over ? '<span class="talent-capacity-over-text">Over</span>' : '—'}</td>
            </tr>`
        ).join('');
        showModal('Capacity report (timeline window)', `
            <p class="talent-capacity-intro">Booked vs capacity by week, then person. Window starts ${rangeStart.format('MMM D')} for ${weeks.length} week(s), based on the current timeline horizon.</p>
            <p class="talent-capacity-intro">Capacity = ${DEFAULT_HOURS_PER_WEEK}h/week by default, or each person's weekly hours.</p>
            ${overloadPeople > 0 ? `<p class="talent-capacity-over-summary">${overloadPeople} person(s) over capacity in this range.</p>` : ''}
            <div class="talent-capacity-table-wrap">
                <table class="bom-table talent-capacity-table">
                    <thead><tr><th>Person</th><th>Week of</th><th>Booked</th><th>Capacity</th><th>%</th><th>Status</th></tr></thead>
                    <tbody>${tableRows}</tbody>
                </table>
            </div>
        `, null, false, '<button id="modal-ok-btn" class="btn-secondary">Close</button>');
    }

    await loadTalentData();

    const params = new URLSearchParams(window.location.search);
    const projectIdParam = params.get('project_id');
    if (projectIdParam) {
        const id = parseInt(projectIdParam, 10) || projectIdParam;
        state.filterProjectId = id;
        const first = state.activeTasks.find(t => t.project_id == id);
        state.filterProjectName = first?.projects?.name || 'Project';
        history.replaceState({}, '', 'talent.html');
        recalcStagingLane();
        renderMatrix();
    }
        } finally {
            hideGlobalLoader();
        }
    }); // runWhenNavReady
});
