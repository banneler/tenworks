import {
    SUPABASE_URL,
    SUPABASE_ANON_KEY,
    formatDate,
    formatCurrencyK,
    getStageDisplayName, isWonStage,
    setupModalListeners,
    showModal,
    hideModal,
    showToast,
    showActionSuccess,
    loadSVGs,
    setupUserMenuAndAuth,
    hideGlobalLoader, invokeApi,
    getDealValue
} from './shared_constants.js';
import { analyticsBucket, asRows, visibleAdminContent } from './admin-metrics.js';

const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let state = {
    currentUser: null,
    allUsers: [],
    allTemplates: [],
    allSequences: [],
    activityLog: [],
    analyticsData: {},
    dealStages: [],
    activityTypes: [],
    orgSettings: { id: 1, email_calendar_enabled: true },
    charts: {},
    scriptLogs: [],
    currentView: 'user-management',
    contentView: 'templates',
    analyticsFilters: {
        userId: 'all',
        dateRange: 'this_month',
        chartView: 'combined'
    }
};

const loadAllDataForView = async () => {
    document.body.classList.add('loading');
    switch (state.currentView) {
        case 'user-management': await loadUserData(); break;
        case 'content-management': await loadContentData(); break;
        case 'analytics': await loadAnalyticsData(); break;
        case 'script-logs': await loadScriptLogs(); break;
        case 'settings': await loadSettingsData(); break;
    }
    document.body.classList.remove('loading');
};

async function loadSettingsData() {
    const [{ data: stages, error: stagesError }, { data: types, error: typesError }, orgResult] = await Promise.all([
        supabase.from('deal_stages').select('*').order('sort_order'),
        supabase.from('activity_types').select('*').order('type_name'),
        supabase.from('org_settings').select('id,email_calendar_enabled').eq('id', 1).maybeSingle()
    ]);

    if (stagesError || typesError) {
        showToast('Error loading settings: ' + (stagesError?.message || typesError?.message), 'error');
        return;
    }

    state.dealStages = stages || [];
    state.activityTypes = types || [];
    state.orgSettings = orgResult?.error
        ? { id: 1, email_calendar_enabled: false, unavailable: true }
        : (orgResult?.data || { id: 1, email_calendar_enabled: true });
    renderSettingsPage();
}

function integrationsHint(enabled, unavailable) {
    if (unavailable) return 'Calendar tables are not on this database yet.';
    return enabled
        ? 'On — people can connect Google or Outlook. Send and calendar use that account.'
        : 'Off — email opens the mail client, and the calendar card stays hidden.';
}

async function handleIntegrationsToggle(e) {
    const enabled = Boolean(e.target.checked);
    const previous = Boolean(state.orgSettings?.email_calendar_enabled);
    const hint = document.getElementById('email-calendar-enabled-hint');
    if (hint) hint.textContent = 'Saving…';
    const { data, error } = await supabase
        .from('org_settings')
        .upsert({
            id: 1,
            email_calendar_enabled: enabled,
            updated_by: state.currentUser?.id || null,
        }, { onConflict: 'id' })
        .select('id,email_calendar_enabled')
        .maybeSingle();
    if (error) {
        e.target.checked = previous;
        showToast('Could not update integrations setting: ' + error.message, 'error');
        if (hint) hint.textContent = integrationsHint(previous, false);
        return;
    }
    state.orgSettings = data || { id: 1, email_calendar_enabled: enabled };
    if (hint) hint.textContent = integrationsHint(enabled, false);
}

function renderSettingsPage() {
    const dealStagesList = document.getElementById('deal-stages-list');
    const activityTypesList = document.getElementById('activity-types-list');

    if (!dealStagesList || !activityTypesList) return;

    dealStagesList.innerHTML = state.dealStages.map(stage => `
        <li data-id="${stage.id}" class="settings-list-item">
            <span>${getStageDisplayName(stage.stage_name)}</span>
            <button class="btn-danger btn-sm delete-setting-btn" data-type="deal_stage">&times;</button>
        </li>
    `).join('');

    const toggle = document.getElementById('email-calendar-enabled-toggle');
    const hint = document.getElementById('email-calendar-enabled-hint');
    const unavailable = Boolean(state.orgSettings?.unavailable);
    const enabled = Boolean(state.orgSettings?.email_calendar_enabled);
    if (toggle) {
        toggle.checked = enabled && !unavailable;
        toggle.disabled = unavailable;
    }
    if (hint) hint.textContent = integrationsHint(enabled, unavailable);

    activityTypesList.innerHTML = state.activityTypes.map(type => `
        <li data-id="${type.id}" class="settings-list-item">
            <span>${type.type_name}</span>
            <button class="btn-danger btn-sm delete-setting-btn" data-type="activity_type">&times;</button>
        </li>
    `).join('');
}


async function handleAddSetting(type) {
    if (type === 'deal_stage') {
        const input = document.getElementById('new-deal-stage-name');
        const name = input.value.trim();
        if (!name) return;

        const maxOrder = Math.max(0, ...state.dealStages.map(s => s.sort_order));
        const { error } = await supabase.from('deal_stages').insert({
            stage_name: name,
            sort_order: maxOrder + 1,
            user_id: state.currentUser.id
        });

        if (error) {
            showToast('Error adding deal stage: ' + error.message, 'error');
        } else {
            input.value = '';
            showActionSuccess('Deal stage added');
            await loadSettingsData();
        }
    } else if (type === 'activity_type') {
        const input = document.getElementById('new-activity-type-name');
        const name = input.value.trim();
        if (!name) return;

        const { error } = await supabase.from('activity_types').insert({
            type_name: name,
            user_id: state.currentUser.id
        });

        if (error) {
            showToast('Error adding activity type: ' + error.message, 'error');
        } else {
            input.value = '';
            showActionSuccess('Activity type added');
            await loadSettingsData();
        }
    }
}

async function handleDeleteSetting(e) {
    const item = e.target.closest('.settings-list-item');
    const id = item.dataset.id;
    const type = e.target.dataset.type;
    const tableName = type === 'deal_stage' ? 'deal_stages' : 'activity_types';
    const itemName = item.querySelector('span').textContent;

    showModal('Confirm Deletion', `Are you sure you want to delete "${itemName}"? This cannot be undone.`, async () => {
        const { error } = await supabase.from(tableName).delete().eq('id', id);
        if (error) {
            showToast('Error deleting item: ' + error.message, 'error');
        } else {
            showActionSuccess('Item deleted');
            await loadSettingsData();
        }
        hideModal();
    });
}


async function loadUserData() {
    const { data, error } = await supabase.from('admin_users_view').select('*');
    if (error) { showToast(`Could not load user data: ${error.message}`, 'error'); return; }
    state.allUsers = data || [];
    renderUserTable();
    renderReassignmentTool();
}

function renderReassignmentTool() {
    const reassignmentSection = document.getElementById('reassignment-section');
    const fromUserSelect = document.getElementById('reassign-from-user');
    const toUserSelect = document.getElementById('reassign-to-user');

    if (!reassignmentSection || !fromUserSelect || !toUserSelect) return;

    const userOptions = state.allUsers
        .sort((a, b) => (a.full_name || 'Z').localeCompare(b.full_name || 'Z'))
        .map(user => `<option value="${user.user_id}">${user.full_name || user.email}</option>`)
        .join('');

    fromUserSelect.innerHTML = `<option value="">-- Select User --</option>${userOptions}`;
    toUserSelect.innerHTML = `<option value="">-- Select User --</option>${userOptions}`;

    reassignmentSection.classList.remove('hidden');
}

async function handleReassignment() {
    const fromUserId = document.getElementById('reassign-from-user').value;
    const toUserId = document.getElementById('reassign-to-user').value;

    if (!fromUserId || !toUserId) {
        showToast('Please select both a "from" and a "to" user.', 'error');
        return;
    }

    if (fromUserId === toUserId) {
        showToast('Cannot reassign records to the same user.', 'error');
        return;
    }

    const fromUser = state.allUsers.find(u => u.user_id === fromUserId);
    const toUser = state.allUsers.find(u => u.user_id === toUserId);

    showModal(
        'Confirm Reassignment',
        `Are you sure you want to reassign all open deals, contacts, and accounts from <strong>${fromUser.full_name}</strong> to <strong>${toUser.full_name}</strong>? This action cannot be undone.`,
        async () => {
            try {
                const { error } = await supabase.rpc('reassign_user_records', {
                    from_user_id: fromUserId,
                    to_user_id: toUserId
                });
                if (error) throw error;
                showActionSuccess('Records reassigned successfully');
            } catch (error) {
                showToast('Error during reassignment: ' + error.message, 'error');
            }
            hideModal();
        }
    );
}


async function loadContentData() {
    const [ { data: t, error: tE }, { data: s, error: sE } ] = await Promise.all([
        supabase.from('email_templates').select('*, user_quotas(full_name)'),
        supabase.from('marketing_sequences').select('*, user_quotas(full_name)')
    ]);
    if (tE || sE) { showToast('Error loading content.', 'error'); console.error(tE || sE); }
    state.allTemplates = t || [];
    state.allSequences = s || [];
    state.hiddenTemplateCount = state.allTemplates.length - visibleAdminContent(state.allTemplates).length;
    state.hiddenSequenceCount = state.allSequences.length - visibleAdminContent(state.allSequences).length;
    renderContentTable();
}

async function loadAnalyticsData() {
    const tablesToFetch = ['activities', 'contact_sequences', 'tasks', 'deals_tw'];
    
    const { data: users, error: userError } = await supabase.from('admin_users_view').select('*');
    if(userError) {
        showToast('Could not load user data for analytics.', 'error');
        return;
    }
    state.allUsers = users || [];

    const { data: log, error: logError } = await supabase.from('admin_activity_log_view').select('*').order('activity_date', { ascending: false }).limit(200);
    if(logError) {
         showToast('Could not load system activity log: ' + logError.message, 'error');
         state.activityLog = [];
    } else {
        state.activityLog = log || [];
    }

    const promises = tablesToFetch.map(table => supabase.from(table).select('*'));
    const results = await Promise.all(promises);

    results.forEach((result, index) => {
        const tableName = tablesToFetch[index];
        if (result.error) {
            console.error(`Error fetching analytics data for ${tableName}:`, result.error);
            state.analyticsData[tableName] = [];
        } else {
            state.analyticsData[tableName] = result.data || [];
        }
    });
    
    populateAnalyticsFilters();
    renderAnalyticsDashboard();
    renderActivityLogTable();
}

async function loadScriptLogs() {
    // Fetch script logs from our new, simplified view.
    const { data, error } = await supabase
        .from('admin_script_logs_view')
        .select('*')
        .order('last_completed_at', { ascending: false });

    if (error) {
        showToast(`Could not load script logs: ${error.message}`, 'error');
        return;
    }
    state.scriptLogs = data || [];
    renderScriptLogsTable();
}

function renderScriptLogsTable() {
    const tableBody = document.querySelector("#script-logs-table tbody");
    if (!tableBody) return;
    tableBody.innerHTML = state.scriptLogs.map(log => {
        // The user's name is now a top-level property.
        const userName = log.full_name || 'Team Script';
        return `
            <tr>
                <td>${log.script_name}</td>
                <td>${formatDate(log.last_completed_at)}</td>
                <td>${log.outcome}</td>
                <td>${userName}</td>
            </tr>`;
    }).join('');
}

function renderUserTable() {
    const tableBody = document.querySelector("#user-management-table tbody");
    if (!tableBody) return;
    tableBody.innerHTML = state.allUsers
        .sort((a, b) => (a.full_name || "z").localeCompare(b.full_name || "z"))
        .map(user => {
            const isSelf = user.user_id === state.currentUser.id;
            const deactivateBtn = isSelf ? '' : `<button class="btn-danger btn-sm deactivate-user-btn" data-user-id="${user.user_id}" data-user-name="${user.full_name}">Deactivate</button>`;
            return `
            <tr data-user-id="${user.user_id}">
                <td><input type="text" class="form-control user-name-input" value="${user.full_name || ''}"></td>
                <td>${user.email || 'N/A'}</td>
                <td>${user.last_login ? formatDate(user.last_login) : 'Never'}</td>
                <td><select class="form-control user-role-select">${['admin', 'ops', 'crew'].map(role => `<option value="${role}" ${(user.role || 'crew') === role ? 'selected' : ''}>${role}</option>`).join('')}</select></td>
                <td><input type="checkbox" class="exclude-reporting-checkbox" ${user.exclude_from_reporting ? 'checked' : ''}></td>
                <td class="action-buttons">${deactivateBtn}<button class="btn-primary btn-sm save-user-btn">Save</button></td>
            </tr>`;
        }).join('');
}

function renderContentTable() {
    const table = document.getElementById('content-management-table');
    const thead = table.querySelector('thead');
    const tbody = table.querySelector('tbody');

    if (state.contentView === 'templates') {
        thead.innerHTML = `<tr><th>Template Name</th><th>Creator</th><th>Shared</th><th>Actions</th></tr>`;
        tbody.innerHTML = contentRowsHtml(visibleAdminContent(state.allTemplates), 'template', state.hiddenTemplateCount, 'email templates');
    } else if (state.contentView === 'sequences') {
        thead.innerHTML = `<tr><th>Sequence Name</th><th>Creator</th><th>Shared</th><th>Actions</th></tr>`;
        tbody.innerHTML = contentRowsHtml(visibleAdminContent(state.allSequences), 'sequence', state.hiddenSequenceCount, 'marketing sequences');
    }
}

function contentRowsHtml(rows, type, hiddenCount, label) {
    const body = rows.map(row => `
            <tr data-id="${row.id}" data-type="${type}">
                <td>${row.name}</td>
                <td>${row.user_quotas?.full_name || 'N/A'}</td>
                <td><input type="checkbox" class="share-toggle" ${row.is_shared ? 'checked' : ''}></td>
                <td><button class="btn-danger btn-sm delete-content-btn">Delete</button></td>
            </tr>`).join('');
    if (body) {
        return hiddenCount
            ? body + `<tr><td colspan="4"><p class="empty-state" style="margin:0;">${hiddenCount} campaign ${label === 'email templates' ? 'template' : 'sequence'}${hiddenCount === 1 ? '' : 's'} hidden. They stay in the database.</p></td></tr>`
            : body;
    }
    const hiddenNote = hiddenCount
        ? `Campaign ${label} stay in the database and are hidden here.`
        : `Nothing to share yet.`;
    return `<tr><td colspan="4"><div class="empty-state"><strong>No ${label}</strong><p>${hiddenNote}</p></div></td></tr>`;
}

function renderActivityLogTable() {
    const tableBody = document.querySelector("#activity-log-table tbody");
    if (!tableBody) return;
    tableBody.innerHTML = state.activityLog.map(log => `
        <tr>
            <td>${formatDate(log.activity_date)}</td>
            <td>${log.user_name}</td>
            <td>${log.activity_type}</td>
            <td>${log.description}</td>
            <td>${log.contact_name || 'N/A'}</td>
            <td>${log.account_name || 'N/A'}</td>
        </tr>`).join('');
}

function populateAnalyticsFilters() {
    const repFilter = document.getElementById('analytics-rep-filter');
    if (!repFilter) return;
    repFilter.innerHTML = '<option value="all">All Reps</option>';
    asRows(state.allUsers).filter(u => !u.exclude_from_reporting).forEach(user => {
        repFilter.innerHTML += `<option value="${user.user_id}">${user.full_name}</option>`;
    });
}

function renderAnalyticsDashboard() {
    const { userId, dateRange, chartView } = state.analyticsFilters;
    const { startDate, endDate } = getDateRange(dateRange);
    const usersForAnalytics = asRows(state.allUsers).filter(u => !u.exclude_from_reporting);
    
    const filterDataByCreationDate = (data, dateField) => asRows(data).filter(item => {
        const raw = item?.[dateField] || item?.created_at;
        if (!raw) return false;
        const itemDate = new Date(raw);
        if (Number.isNaN(itemDate.getTime())) return false;
        const userMatch = (userId === 'all' || item.user_id === userId);
        const userIncluded = usersForAnalytics.some(u => u.user_id === item.user_id);
        return userIncluded && userMatch && itemDate >= startDate && itemDate <= endDate;
    });

    const filterTasks = (data) => asRows(data).filter(t => {
        if (!t?.due_date) return false;
        const userMatch = (userId === 'all' || t.user_id === userId);
        const userIncluded = usersForAnalytics.some(u => u.user_id === t.user_id);
        const isPastDue = new Date(t.due_date) < new Date();
        return userIncluded && userMatch && isPastDue && t.status === 'Pending';
    });

    const groupByUser = (data, valueField = null) => {
        return usersForAnalytics.map(user => {
            const userItems = asRows(data).filter(item => item.user_id === user.user_id);
            const value = valueField ? userItems.reduce((sum, item) => sum + (item[valueField] || 0), 0) : userItems.length;
            return { label: user.full_name, value };
        }).sort((a,b) => b.value - a.value);
    };
    
    const deals = analyticsBucket(state.analyticsData, 'deals');
    const activities = filterDataByCreationDate(analyticsBucket(state.analyticsData, 'activities'), 'date');
    const sequences = filterDataByCreationDate(analyticsBucket(state.analyticsData, 'contact_sequences'), 'last_completed_date');
    const tasks = filterTasks(analyticsBucket(state.analyticsData, 'tasks'));
    const newDeals = filterDataByCreationDate(deals, 'created_at');
    const dealDollars = (deal) => Number(getDealValue(deal)) || 0;
    const closedWonDeals = deals.filter(d => {
        const userMatch = (userId === 'all' || d.user_id === userId);
        const userIncluded = usersForAnalytics.some(u => u.user_id === d.user_id);
        if (!d.close_month) return false;
        const closedDate = new Date(d.close_month + '-02');
        return userIncluded && userMatch && isWonStage(d.stage) && closedDate >= startDate && closedDate <= endDate;
    });

    const isIndividualView = (userId === 'all' && chartView === 'individual');
    
    document.querySelectorAll('.chart-container').forEach(container => {
        const metricCard = container.querySelector('.analytics-metric-card');
        const chartWrapper = container.querySelector('.chart-wrapper');
        const toggleBtn = container.querySelector('.chart-toggle-btn');
        
        if (!metricCard || !chartWrapper || !toggleBtn) return;
        if (isIndividualView) {
            metricCard.classList.add('hidden');
            chartWrapper.classList.remove('hidden');
            toggleBtn.classList.remove('hidden');
        } else {
            metricCard.classList.remove('hidden');
            chartWrapper.classList.add('hidden');
            toggleBtn.classList.add('hidden');
        }
    });

    document.getElementById('activities-metric').textContent = activities.length;
    document.getElementById('sequences-metric').textContent = sequences.length;
    document.getElementById('tasks-metric').textContent = tasks.length;
    document.getElementById('new-deals-metric').textContent = newDeals.length;
    document.getElementById('new-deals-value-metric').textContent = formatCurrencyK(newDeals.reduce((s, d) => s + dealDollars(d), 0));
    document.getElementById('closed-won-metric').textContent = formatCurrencyK(closedWonDeals.reduce((s, d) => s + dealDollars(d), 0));

    renderChart('activities-chart', groupByUser(activities), false);
    renderChart('sequences-chart', groupByUser(sequences), false);
    renderChart('tasks-chart', groupByUser(tasks), false);
    renderChart('new-deals-chart', groupByUser(newDeals), false);
    renderChart('new-deals-value-chart', groupByUser(newDeals.map(d => ({ ...d, value: dealDollars(d) })), 'value'), true);
    renderChart('closed-won-chart', groupByUser(closedWonDeals.map(d => ({ ...d, value: dealDollars(d) })), 'value'), true);
}

function renderChart(canvasId, data, isCurrency = false) {
    const ctx = document.getElementById(canvasId);
    if (!ctx) return;
    if (state.charts[canvasId]) state.charts[canvasId].destroy();
    
    const chartData = Array.isArray(data) ? data : [data];
    const chartLabels = chartData.map(d => d.label);
    const chartValues = chartData.map(d => d.value);

    state.charts[canvasId] = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: chartLabels,
            datasets: [{
                label: 'Total',
                data: chartValues,
                backgroundColor: 'rgba(74, 144, 226, 0.6)',
                borderColor: 'rgba(74, 144, 226, 1)',
                borderWidth: 1,
                borderRadius: 4
            }]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: {
                    callbacks: {
                        label: function(context) {
                            let label = context.label || '';
                            if (label) { label += ': '; }
                            let value = context.parsed.x;
                            label += isCurrency ? formatCurrencyK(value) : value;
                            return label;
                        }
                    }
                }
            },
            scales: {
                y: {
                    beginAtZero: true,
                    grid: { display: false },
                    ticks: { color: 'var(--text-medium)' }
                },
                x: {
                    grid: { display: false },
                    ticks: {
                        color: 'var(--text-medium)',
                        callback: function(value) {
                            return isCurrency ? formatCurrencyK(value) : value;
                        }
                    }
                }
            }
        }
    });
}

function renderTableForChart(containerId, data, isCurrency = false) {
    const container = document.getElementById(containerId);
    const tableView = container.querySelector('.chart-table-view');
    if (!tableView) return;

    let tableHtml = '<table><thead><tr><th>User</th><th>Value</th></tr></thead><tbody>';
    data.forEach(item => {
        tableHtml += `<tr><td>${item.label}</td><td>${isCurrency ? formatCurrencyK(item.value) : item.value}</td></tr>`;
    });
    tableHtml += '</tbody></table>';
    tableView.innerHTML = tableHtml;
}


// admin.js

// admin.js

async function handleSaveUser(e) {
    // This is the key: 'row' now refers to the specific table row being edited.
    const row = e.target.closest('tr');
    const userId = row.dataset.userId;
    
    // --- FIX IS HERE ---
    // We now use row.querySelector to find the checkboxes *inside this specific row*.
    const excludeReportingStatus = row.querySelector('.exclude-reporting-checkbox').checked;
    // --- END FIX ---

    const fullName = row.querySelector('.user-name-input').value.trim();

    e.target.disabled = true;
    e.target.textContent = 'Saving...';

    try {
        const { data, error } = await invokeApi(supabase, 'update-user-admin', {
            body: {
                target_user_id: userId,
                full_name: fullName,
                exclude_from_reporting: excludeReportingStatus,
                role: row.querySelector('.user-role-select')?.value || 'crew'
            }
        });

        if (error) throw error;

        console.log('Function response:', data);
        showActionSuccess('User updated successfully');

    } catch (error) {
        showToast(`Failed to save user: ${error.message}`, 'error');
    } finally {
        e.target.disabled = false;
        e.target.textContent = 'Save';
        loadUserData(); // Refresh the user list
    }
}
function handleDeactivateUser(e) { showModal('Deactivate User', 'Feature coming soon!', null, false, '<button id="modal-ok-btn" class="btn-primary">OK</button>');}

async function handleContentToggle(e) {
    const row = e.target.closest('tr');
    const id = row.dataset.id;
    const type = row.dataset.type;
    const isShared = e.target.checked;
    const tableName = type === 'template' ? 'email_templates' : 'marketing_sequences';

    const { error } = await supabase.from(tableName).update({ is_shared: isShared }).eq('id', id);
    if (error) {
        showToast(`Error updating status: ${error.message}`, 'error');
        e.target.checked = !isShared;
    } else {
        console.log(`${type} ${id} shared status set to ${isShared}`);
    }
}

async function handleDeleteContent(e) {
    const row = e.target.closest('tr');
    const id = row.dataset.id;
    const type = row.dataset.type;
    const tableName = type === 'template' ? 'email_templates' : 'marketing_sequences';
    const itemName = row.querySelector('td:first-child').textContent;
    
    showModal(`Confirm Deletion`, `Are you sure you want to delete "${itemName}"? This cannot be undone.`, async () => {
        const { error } = await supabase.from(tableName).delete().eq('id', id);
        if (error) {
            showToast(`Error deleting ${type}: ${error.message}`, 'error');
        } else {
            showActionSuccess(`${type} deleted successfully`);
            loadContentData();
        }
        hideModal();
    });
}

function handleNavigation() {
    const hash = window.location.hash || '#user-management';
    state.currentView = hash.substring(1);
    document.querySelectorAll('.admin-nav').forEach(link => link.classList.remove('active'));
    document.querySelector(`.admin-nav[href="${hash}"]`)?.classList.add('active');
    document.querySelectorAll('.content-view').forEach(view => view.classList.add('hidden'));
    document.getElementById(`${state.currentView}-view`)?.classList.remove('hidden');
    loadAllDataForView();
}

function getDateRange(rangeKey) {
    const now = new Date();
    let startDate = new Date();
    const endDate = new Date(now);
    switch (rangeKey) {
        case 'this_month': startDate = new Date(now.getFullYear(), now.getMonth(), 1); break;
        case 'last_month': startDate = new Date(now.getFullYear(), now.getMonth() - 1, 1); endDate.setDate(0); break;
        case 'last_2_months': startDate = new Date(now.getFullYear(), now.getMonth() - 2, 1); break;
        case 'this_fiscal_year': startDate = new Date(now.getFullYear(), 0, 1); break;
        case 'last_365_days': startDate.setDate(now.getDate() - 365); break;
    }
    return { startDate, endDate };
}

function setupPageEventListeners() {
    window.addEventListener('hashchange', handleNavigation);
    
    document.getElementById('user-management-table')?.addEventListener('click', e => {
        e.preventDefault();
        if (e.target.matches('.save-user-btn')) handleSaveUser(e);
        if (e.target.matches('.deactivate-user-btn')) handleDeactivateUser(e);
    });

    document.getElementById('reassign-btn')?.addEventListener('click', handleReassignment);

    document.getElementById('content-management-table')?.addEventListener('change', e => {
        e.preventDefault();
        if (e.target.matches('.share-toggle')) handleContentToggle(e);
    });
    document.getElementById('content-management-table')?.addEventListener('click', e => {
        e.preventDefault();
        if (e.target.matches('.delete-content-btn')) handleDeleteContent(e);
    });
    document.querySelectorAll('.content-view-btn').forEach(btn => btn.addEventListener('click', e => { e.preventDefault();
        document.querySelectorAll('.content-view-btn').forEach(b => b.classList.remove('active'));
        e.target.classList.add('active');
        state.contentView = e.target.id === 'view-templates-btn' ? 'templates' : 'sequences';
        renderContentTable();
    }));

    document.getElementById('analytics-rep-filter')?.addEventListener('change', e => {
        e.preventDefault();
        state.analyticsFilters.userId = e.target.value;
        document.getElementById('analytics-chart-view-toggle').style.display = e.target.value === 'all' ? 'flex' : 'none';
        renderAnalyticsDashboard();
    });
    document.getElementById('analytics-date-filter')?.addEventListener('change', e => { e.preventDefault();
        state.analyticsFilters.dateRange = e.target.value;
        renderAnalyticsDashboard();
    });
    document.getElementById('analytics-chart-view-toggle')?.addEventListener('click', e => {
        if (e.target.matches('button')) {
            document.querySelectorAll('#analytics-chart-view-toggle button').forEach(b => b.classList.remove('active'));
            e.target.classList.add('active');
            state.analyticsFilters.chartView = e.target.id === 'view-individual-btn' ? 'individual' : 'combined';
            renderAnalyticsDashboard();
        }
    });

    
    document.getElementById('analytics-charts-container').addEventListener('click', e => {
        const toggleBtn = e.target.closest('.chart-toggle-btn');
        if (toggleBtn) {
            const chartHeader = toggleBtn.closest('.chart-header');
            const container = chartHeader.closest('.chart-container');
            const canvas = container.querySelector('canvas');
            const tableView = container.querySelector('.chart-table-view');
            
            if (toggleBtn.dataset.view === 'chart') {
                const chartInstance = state.charts[canvas.id];
                if (chartInstance) {
                    const chartData = chartInstance.data.labels.map((label, index) => ({
                        label: label,
                        value: chartInstance.data.datasets[0].data[index]
                    }));
                    const isCurrency = canvas.id.includes('value') || canvas.id.includes('won');
                    renderTableForChart(container.id, chartData, isCurrency);
                }
                canvas.classList.add('hidden');
                tableView.classList.remove('hidden');
                toggleBtn.dataset.view = 'table';
                toggleBtn.innerHTML = '<i class="fas fa-chart-bar"></i>';
            } else {
                canvas.classList.remove('hidden');
                tableView.classList.add('hidden');
                toggleBtn.dataset.view = 'chart';
                toggleBtn.innerHTML = '<i class="fas fa-table"></i>';
            }
        }
    });
    
    document.getElementById('add-deal-stage-btn')?.addEventListener('click', (e) => { e.preventDefault(); handleAddSetting('deal_stage'); });
    document.getElementById('add-activity-type-btn')?.addEventListener('click', (e) => { e.preventDefault(); handleAddSetting('activity_type'); });
    document.getElementById('email-calendar-enabled-toggle')?.addEventListener('change', handleIntegrationsToggle);
    document.getElementById('settings-view')?.addEventListener('click', e => {
        if (e.target.matches('.delete-setting-btn')) {
            handleDeleteSetting(e); 
        }
    });
}

async function initializePage() {
    try {
    setupModalListeners();
    await loadSVGs();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { hideGlobalLoader(); window.location.href = "index.html"; return; }
    state.currentUser = user;
    if (state.currentUser.app_metadata?.is_admin !== true) {
        hideGlobalLoader();
        showModal(
            "Access Denied",
            "You must be an admin to view this page.",
            () => { window.location.href = "command-center.html"; },
            false,
            `<button id="modal-confirm-btn" class="btn-primary">Return to Command Center</button>`
        );
        return;
    }
    await setupUserMenuAndAuth(supabase, state);
    setupPageEventListeners();
    handleNavigation();
    } finally {
        hideGlobalLoader();
    }
}

initializePage();
