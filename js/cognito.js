// js/cognito.js
import {
    SUPABASE_URL,
    SUPABASE_ANON_KEY,
    formatDate,
    setupModalListeners,
    showModal,
    hideModal,
    updateActiveNavLink,
    setupUserMenuAndAuth,
    loadSVGs,
    setupGlobalSearch,
    runWhenNavReady,
    updateLastVisited,
    checkAndSetNotifications,
    hideGlobalLoader,
    showToast, invokeApi
} from './shared_constants.js';
import { emailActionLabel, getIntegrationState, sendEmail } from './integrations.js';
import { cognitoScoreOnFive, formatCognitoScore } from './score-scale.js';

document.addEventListener("DOMContentLoaded", async () => {
    const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

    let cognitoSendLabel = 'Send with Email Client';
    let state = {
        currentUser: null,
        
        // --- DATA ---
        alerts: [],      // Original "Farmer" Data
        leads: [],       // New "Hunter" Data
        accounts: [],
        contacts: [],
        
        // --- UI STATE ---
        currentSection: 'intelligence', // 'intelligence' OR 'discovery'
        viewMode: 'dashboard',          // 'dashboard' OR 'archive'
        
        // --- SELECTED ITEM ---
        selectedAlert: null, // For Action Center logic
        
        // --- FILTERS (INTELLIGENCE) ---
       
        filterRelevance: '',
        filterAccountId: '',
        
        // --- FILTERS (DISCOVERY) ---
        filterStage: '',
        searchTerm: '',

        // --- AI STATE ---
        initialSuggestionSubject: null,
        initialSuggestionBody: null
    };

    const ORIGINAL_PROMPT_BASE_TEXT = `
        You write for Ten Works, a metal fabrication shop in Wichita, Kansas.
        The work is custom fabrication and architectural metal: stairs, railings, screens, canopies, and other project-based jobs.
        Write a concise, professional outreach email based on this intelligence.
        Leave out bracketed sections that require user input, except [FirstName], which the app replaces with the contact's name.
        Do not include anything past the valediction. The email client adds the signature.
        Sound like a person in the shop, not a product pitch.
    `.trim();

    // --- DOM SELECTORS ---
    const sectionIntBtn = document.getElementById('section-intelligence-btn');
    const sectionDiscBtn = document.getElementById('section-discovery-btn');
    const dashboardViewBtn = document.getElementById('view-dashboard-btn');
    const archiveViewBtn = document.getElementById('view-archive-btn');
    const alertsContainer = document.getElementById('alerts-container');
    const pageTitle = document.querySelector('#cognito-view h2');
    
    // Filter Containers
    const intFilters = document.getElementById('intelligence-filters');
    const discFilters = document.getElementById('discovery-filters');

    // Intelligence Controls
    const filterTriggerTypeSelect = document.getElementById('filter-trigger-type');
    const filterRelevanceSelect = document.getElementById('filter-relevance');
    const filterAccountSelect = document.getElementById('filter-account');
    const clearIntFiltersBtn = document.getElementById('clear-int-filters-btn');

    // Discovery Controls
    const filterStageSelect = document.getElementById('filter-project-stage');
    const filterSearchInput = document.getElementById('filter-search');
    const clearDiscFiltersBtn = document.getElementById('clear-disc-filters-btn');

    function initTomSelect(el, opts = {}) {
        if (!el || typeof window.TomSelect === "undefined") return null;
        try {
            return new window.TomSelect(el, { create: false, ...opts });
        } catch (e) {
            return null;
        }
    }
    const tomSelectNoSearch = () => ({ render: { dropdown: () => { const d = document.createElement("div"); d.className = "ts-dropdown tom-select-no-search"; return d; } } });

    // --- MODAL ELEMENTS (Dynamic) ---
    // These are re-assigned every time the modal opens
    let initialAiSuggestionSection, refineSuggestionBtn, outreachSubjectInput, outreachBodyTextarea;
    let customPromptSection, customPromptInput, generateCustomBtn, cancelCustomBtn;
    let customSuggestionOutput, customOutreachSubjectInput, customOutreachBodyTextarea;
    let copyCustomBtn, sendEmailCustomBtn;
    let contactSelector, logInteractionNotes, logInteractionBtn, createTaskDesc, createTaskDueDate, createTaskBtn, noContactMessage;
    let alertRelevanceDisplay, alertRelevanceEmoji;

    // --- DATA FETCHING ---
    async function loadAllData() {
        if (!state.currentUser) {
            hideGlobalLoader();
            return;
        }
        try {
        // Parallel Fetch: Get Alerts (Farmer) AND Leads (Hunter)
        const [
            { data: alerts, error: alertsError },
            { data: leads, error: leadsError },
            { data: accounts, error: accountsError },
            { data: contacts, error: contactsError }
        ] = await Promise.all([
            supabase.from("cognito_alerts").select("*"),
            supabase.from("cognito_discovery_tw").select("*").order('created_at', { ascending: false }),
            supabase.from("accounts").select("*"),
            supabase.from("contacts").select("*")
        ]);
        
        if (alertsError) console.error("Error fetching alerts:", alertsError);
        if (leadsError) console.error("Error fetching leads:", leadsError);

        state.alerts = alerts || [];
        state.leads = leads || [];
        state.accounts = accounts || [];
        state.contacts = contacts || [];

        populateAccountFilter();
        renderContent();
        } finally {
            hideGlobalLoader();
        }
    }

    function populateAccountFilter() {
        if (filterAccountSelect.tomselect) {
            filterAccountSelect.tomselect.destroy();
            filterAccountSelect.tomselect = null;
        }
        filterAccountSelect.innerHTML = '<option value="">All Accounts</option>';
        state.accounts.forEach(account => {
            const option = document.createElement('option');
            option.value = account.id;
            option.textContent = account.name;
            filterAccountSelect.appendChild(option);
        });
        if (state.filterAccountId) {
            filterAccountSelect.value = state.filterAccountId;
        }
        if (typeof window.TomSelect !== "undefined") {
            try {
                const ts = initTomSelect(filterAccountSelect, tomSelectNoSearch());
                if (ts) ts.on("change", (val) => { state.filterAccountId = val || ""; renderContent(); });
            } catch (e) {}
        } else {
            filterAccountSelect.addEventListener("change", (e) => { state.filterAccountId = e.target.value; renderContent(); });
        }
    }

    // --- MAIN RENDER CONTROLLER ---
    function renderContent() {
        alertsContainer.innerHTML = '';
        
        if (state.currentSection === 'intelligence') {
            renderIntelligence();
        } else {
            renderDiscovery();
        }
    }

    // --- RENDER 1: INTELLIGENCE (Existing Accounts) ---
    function renderIntelligence() {
        let alertsToRender = state.viewMode === 'dashboard'
            ? state.alerts.filter(a => a.status === 'New')
            : state.alerts.filter(a => a.status !== 'New');

      
        if (state.filterRelevance) alertsToRender = alertsToRender.filter(alert => cognitoScoreOnFive(alert.relevance_score) === parseInt(state.filterRelevance, 10));
        if (state.filterAccountId) alertsToRender = alertsToRender.filter(alert => alert.account_id === parseInt(state.filterAccountId));

        alertsToRender.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

        if (alertsToRender.length === 0) {
            const filtered = state.filterRelevance || state.filterAccountId;
            alertsContainer.innerHTML = filtered
                ? `<div class="empty-state"><strong>Nothing matches these filters</strong><p>Clear them to see every account signal.</p></div>`
                : `<div class="empty-state"><strong>No account signals yet</strong><p>When Cognito finds news about an account, it lands here with a score out of 5.</p></div>`;
            return;
        }

        alertsToRender.forEach(alert => {
            const account = state.accounts.find(acc => acc.id === alert.account_id);
            const card = document.createElement('div');
            card.className = 'alert-card';
            card.dataset.id = alert.id;
            card.dataset.type = 'intelligence'; // Tagging it

            const actionButtonsHTML = alert.status === 'New' ? `
                <div class="alert-actions">
                    <button class="btn-primary action-btn" data-action="action">Action</button>
                    <button class="btn-secondary action-btn" data-action="dismiss">Dismiss</button>
                </div>` : '';
            
            const relevance = formatCognitoScore(alert.relevance_score);
            const relevanceEmoji = relevance.hot ? ' 🔥' : '';
            const relevanceDisplay = `<span class="alert-relevance-pill">Score: ${relevance.label}${relevanceEmoji}</span>`;

            card.innerHTML = `
                <div class="alert-header">
                    <span class="alert-trigger-type" data-type="${alert.trigger_type}">${alert.trigger_type}</span>
                    <span class="alert-status" data-status="${alert.status}">${alert.status}</span>
                </div>
                <h4 class="alert-account-name">${account ? account.name : `Account ID #${alert.account_id}`}</h4>
                <h5 class="alert-headline">${alert.headline}</h5>
                <p class="alert-summary">${alert.summary}</p>
                <div class="alert-footer">
                    <span class="alert-source"><a href="${alert.source_url}" target="_blank">${alert.source_name || 'Source'}</a></span>
                    <span class="alert-date">${formatDate(alert.created_at)}</span>
                    ${relevanceDisplay}
                </div>
                ${actionButtonsHTML}
            `;
            alertsContainer.appendChild(card);
        });
    }

    // --- RENDER 2: DISCOVERY (New Projects) ---
    function renderDiscovery() {
        let leadsToRender = state.viewMode === 'dashboard'
            ? state.leads.filter(l => l.status === 'new')
            : state.leads.filter(l => l.status !== 'new');

        // Apply Discovery Filters
        if (state.filterStage) leadsToRender = leadsToRender.filter(l => l.project_stage && l.project_stage.includes(state.filterStage));
        if (state.searchTerm) {
            const term = state.searchTerm.toLowerCase();
            leadsToRender = leadsToRender.filter(l => 
                (l.prospect_name && l.prospect_name.toLowerCase().includes(term)) ||
                (l.project_name && l.project_name.toLowerCase().includes(term)) ||
                (l.project_location && l.project_location.toLowerCase().includes(term))
            );
        }

        if (leadsToRender.length === 0) {
            const filtered = state.filterStage || state.searchTerm;
            alertsContainer.innerHTML = filtered
                ? `<div class="empty-state"><strong>No leads match</strong><p>Try another stage or clear the search.</p></div>`
                : `<div class="empty-state"><strong>No project leads yet</strong><p>Fabrication opportunities Hunter finds will show up here.</p></div>`;
            return;
        }

        leadsToRender.forEach(lead => {
            const card = document.createElement('div');
            card.className = 'alert-card';
            card.dataset.id = lead.id;
            card.dataset.type = 'discovery'; // Tagging it

            const actionButtonsHTML = lead.status === 'new' ? `
                <div class="alert-actions">
                    <a href="${lead.source_url}" target="_blank" class="btn-primary action-btn" style="text-decoration:none; text-align:center;">View Source</a>
                    <button class="btn-secondary action-btn" data-action="dismiss-lead">Dismiss</button>
                </div>` : `
                <div class="alert-actions">
                     <a href="${lead.source_url}" target="_blank" class="btn-secondary action-btn" style="text-decoration:none;">Source</a>
                     <button class="btn-tertiary action-btn" data-action="reactivate-lead">Reactivate</button>
                </div>`;

            card.innerHTML = `
                <div class="alert-header">
                    <span class="alert-trigger-type" style="background:#2c5282;">${lead.project_stage || 'Unknown Stage'}</span>
                    <span class="alert-status">${lead.project_location || 'N/A'}</span>
                </div>
                <h4 class="alert-account-name" style="color: var(--primary-accent);">${lead.prospect_name || 'Unknown Prospect'}</h4>
                <h5 class="alert-headline">${lead.project_name || 'Unnamed Project'}</h5>
                <p class="alert-summary">${lead.summary || 'No summary available.'}</p>
                <div class="alert-footer">
                    <span class="alert-date">${formatDate(lead.created_at)}</span>
                </div>
                ${actionButtonsHTML}
            `;
            alertsContainer.appendChild(card);
        });
    }

    function setCardLoadingState(card, isLoading) {
        if (!card) return;
        if (isLoading) {
            card.dataset.originalHtml = card.innerHTML;
            const accountName = card.querySelector('.alert-account-name')?.textContent?.trim() || 'this account';
            card.classList.add('cognito-card-loading');
            card.innerHTML = `
                <div class="cognito-card-loading-state">
                    <div class="cognito-card-loading-spinner" aria-hidden="true"></div>
                    <p class="cognito-card-loading-title">Preparing Action Center</p>
                    <p class="cognito-card-loading-subtitle">Generating AI suggestion for ${accountName}...</p>
                </div>
            `;
            return;
        }
        if (card.dataset.originalHtml) {
            card.innerHTML = card.dataset.originalHtml;
            delete card.dataset.originalHtml;
        }
        card.classList.remove('cognito-card-loading');
    }

    // --- FULL ACTION CENTER LOGIC (Intelligence Only) ---
    // On-card loading: card shows spinner, then reimagined modal opens with content (no loader in modal).
    async function showActionCenter(alertId, sourceCard = null) {
        state.selectedAlert = state.alerts.find(a => a.id === alertId);
        if (!state.selectedAlert) return;

        const account = state.accounts.find(acc => acc.id === state.selectedAlert.account_id);
        if (!account) {
            showToast(`Could not find account ID ${state.selectedAlert.account_id}.`, 'error');
            return;
        }

        setCardLoadingState(sourceCard, true);
        let initialOutreachCopy;
        try {
            initialOutreachCopy = await generateOutreachCopy(state.selectedAlert, account);
        } finally {
            setCardLoadingState(sourceCard, false);
        }

        state.initialSuggestionSubject = initialOutreachCopy.subject;
        state.initialSuggestionBody = initialOutreachCopy.body;
    
        const relevantContacts = state.contacts.filter(c => c.account_id === state.selectedAlert.account_id && c.email);
        const contactOptions = relevantContacts.map(c => `<option value="${c.id}">${c.first_name} ${c.last_name} (${c.title || 'No Title'})</option>`).join('');
    
        let suggestedContactId = null;
        if(relevantContacts.length > 0) {
            if(state.selectedAlert.trigger_type === 'C-Suite Change') {
                const cLevelContact = relevantContacts.find(c => c.title && (c.title.includes('CIO') || c.title.includes('CTO') || c.title.includes('Chief')));
                suggestedContactId = cLevelContact ? cLevelContact.id : relevantContacts[0].id;
            } else {
                suggestedContactId = relevantContacts[0].id;
            }
        }
        
        const currentRelevance = formatCognitoScore(state.selectedAlert.relevance_score);
        const modalRelevanceEmoji = currentRelevance.hot ? ' 🔥' : '';
        const relevanceSectionHTML = `<p class="alert-relevance">Relevance: <span id="relevance-score-display">${currentRelevance.label}</span><span id="relevance-fire-emoji">${modalRelevanceEmoji}</span></p>`;
    
        const modalBodyContent = `
            <div class="action-center-content">
                <div class="action-center-section">
                    <h5>Suggested Outreach</h5>
                    ${relevanceSectionHTML}
                    <label for="contact-selector">Suggested Contact:</label>
                    <select id="contact-selector" ${relevantContacts.length === 0 ? 'disabled' : ''}>
                        <option value="">-- Select a Contact --</option>
                        ${contactOptions}
                    </select>
                    <div id="initial-ai-suggestion-section">
                        <label for="outreach-subject">Suggested Subject:</label>
                        <input type="text" id="outreach-subject" value="${initialOutreachCopy.subject}" readonly>
                        <label for="outreach-body">Suggested Body:</label>
                        <textarea id="outreach-body" rows="8" readonly>${initialOutreachCopy.body}</textarea>
                        <div class="action-buttons">
                            <button class="btn-secondary" id="copy-btn">Copy</button>
                            <button class="btn-primary" id="send-email-btn">${cognitoSendLabel}</button>
                        </div>
                        <button class="btn-tertiary" id="refine-suggestion-btn" style="margin-top: 15px;">Refine with Custom Prompt</button>
                    </div>
                    <div id="custom-prompt-section" style="display: none; margin-top: 20px; padding-top: 20px; border-top: 1px solid var(--border-color);">
                        <h5>Custom Suggestion Generator</h5>
                        <p class="placeholder-text">Enter your specific instructions to refine or get a new email suggestion.</p>
                        <label for="custom-prompt-input">Your Custom Prompt:</label>
                        <textarea id="custom-prompt-input" rows="4" placeholder="e.g., 'Make it more urgent...'"></textarea>
                        <button class="btn-primary" id="generate-custom-btn" style="width: 100%; margin-top: 10px;">Generate Custom Suggestion</button>
                        <button class="btn-secondary" id="cancel-custom-btn" style="width: 100%; margin-top: 10px;">Back to Initial</button>
                        <div id="custom-suggestion-output" style="display: none; margin-top: 20px; padding-top: 15px; border-top: 1px dashed var(--border-color);">
                            <h6>Custom AI Suggestion:</h6>
                            <label for="custom-outreach-subject">Subject:</label>
                            <input type="text" id="custom-outreach-subject" value="" readonly>
                            <label for="custom-outreach-body">Body:</label>
                            <textarea id="custom-outreach-body" rows="8" readonly></textarea>
                            <div class="action-buttons">
                                <button class="btn-secondary" id="copy-custom-btn">Copy Custom</button>
                                <button class="btn-primary" id="send-email-custom-btn">${cognitoSendLabel === 'Send Email' ? 'Send Email (Custom)' : 'Open Email Client (Custom)'}</button>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="action-center-section">
                    <h5>Log Activity</h5>
                    <label for="log-interaction-notes">Log an Interaction:</label>
                    <textarea id="log-interaction-notes" rows="4" placeholder="e.g., Emailed the new CIO..." ${relevantContacts.length === 0 ? 'disabled' : ''}></textarea>
                    <button class="btn-secondary" id="log-interaction-btn" style="width: 100%; margin-bottom: 15px;" ${relevantContacts.length === 0 ? 'disabled' : ''}>Log Activity</button>
                    <label for="create-task-desc">Create a Task:</label>
                    <input type="text" id="create-task-desc" placeholder="e.g., Follow up..." ${relevantContacts.length === 0 ? 'disabled' : ''}>
                    <label for="create-task-due-date">Due Date:</label>
                    <input type="date" id="create-task-due-date" ${relevantContacts.length === 0 ? 'disabled' : ''}>
                    <button class="btn-primary" id="create-task-btn" style="width: 100%;" ${relevantContacts.length === 0 ? 'disabled' : ''}>Create Task</button>
                    <p class="placeholder-text" style="color: var(--warning-yellow); margin-top: 10px; ${relevantContacts.length === 0 ? '' : 'display: none;'}" id="no-contact-message">
                        Add a contact to this account in TenWorks to enable logging.
                    </p>
                </div>
            </div>`;

        showModal('Action Center', modalBodyContent, null, false, `
            <button id="modal-mark-completed-btn" class="btn-primary">Mark Completed</button>
            <button id="modal-close-btn" class="btn-secondary">Close</button>
        `);

        document.getElementById('modal-close-btn').addEventListener('click', hideModal);
        document.getElementById('modal-mark-completed-btn').addEventListener('click', handleMarkCompleted);

        contactSelector = document.getElementById('contact-selector');
        if (contactSelector && typeof window.TomSelect !== "undefined" && !contactSelector.tomselect) {
            try { initTomSelect(contactSelector, tomSelectNoSearch()); } catch (e) {}
        }
        initialAiSuggestionSection = document.getElementById('initial-ai-suggestion-section');
        refineSuggestionBtn = document.getElementById('refine-suggestion-btn');
        outreachSubjectInput = document.getElementById('outreach-subject');
        outreachBodyTextarea = document.getElementById('outreach-body');
        customPromptSection = document.getElementById('custom-prompt-section');
        customPromptInput = document.getElementById('custom-prompt-input');
        generateCustomBtn = document.getElementById('generate-custom-btn');
        cancelCustomBtn = document.getElementById('cancel-custom-btn');
        customSuggestionOutput = document.getElementById('custom-suggestion-output');
        customOutreachSubjectInput = document.getElementById('custom-outreach-subject');
        customOutreachBodyTextarea = document.getElementById('custom-outreach-body');
        copyCustomBtn = document.getElementById('copy-custom-btn');
        sendEmailCustomBtn = document.getElementById('send-email-custom-btn');
        logInteractionNotes = document.getElementById('log-interaction-notes');
        logInteractionBtn = document.getElementById('log-interaction-btn');
        createTaskDesc = document.getElementById('create-task-desc');
        createTaskDueDate = document.getElementById('create-task-due-date');
        createTaskBtn = document.getElementById('create-task-btn');
        noContactMessage = document.getElementById('no-contact-message');
        alertRelevanceDisplay = document.getElementById('relevance-score-display');
        alertRelevanceEmoji = document.getElementById('relevance-fire-emoji');
    
        initialAiSuggestionSection.style.display = 'block';
        customPromptSection.style.display = 'none';
    
        if (contactSelector) {
            if (contactSelector.tomselect) contactSelector.tomselect.on('change', (val) => handleContactChange({ target: { value: val } }));
            else contactSelector.addEventListener('change', handleContactChange);
        }
        document.getElementById('send-email-btn').addEventListener('click', () => handleEmailAction(false));
        document.getElementById('copy-btn').addEventListener('click', () => handleCopyAction(false));
        document.getElementById('log-interaction-btn').addEventListener('click', handleLogInteraction);
        document.getElementById('create-task-btn').addEventListener('click', handleCreateTask);
    
        refineSuggestionBtn.addEventListener('click', () => {
            initialAiSuggestionSection.style.display = 'none';
            customPromptSection.style.display = 'block';
            customSuggestionOutput.style.display = 'none';
        });
    
        cancelCustomBtn.addEventListener('click', () => {
            customPromptSection.style.display = 'none';
            initialAiSuggestionSection.style.display = 'block';
        });
    
        generateCustomBtn.addEventListener('click', async () => {
            const customPrompt = customPromptInput.value.trim();
            if (!customPrompt) {
                showToast("Please enter a prompt.", 'error');
                return;
            }
    
            generateCustomBtn.disabled = true;
            generateCustomBtn.textContent = 'Generating...';
            customOutreachSubjectInput.value = 'Generating...';
            customOutreachBodyTextarea.value = 'Generating...';
    
            const customOutreachCopy = await generateCustomOutreachCopy(
                state.selectedAlert, account, customPrompt,
                state.initialSuggestionSubject, state.initialSuggestionBody,
                ORIGINAL_PROMPT_BASE_TEXT
            );
    
            generateCustomBtn.disabled = false;
            generateCustomBtn.textContent = 'Generate Custom Suggestion';
    
            if (customOutreachCopy) {
                customOutreachSubjectInput.value = customOutreachCopy.subject;
                customOutreachBodyTextarea.value = customOutreachCopy.body;
                customSuggestionOutput.style.display = 'block';
                handlePersonalizeOutreach({ subject: customOutreachCopy.subject, body: customOutreachCopy.body }, (contactSelector?.tomselect ? contactSelector.tomselect.getValue() : contactSelector?.value), true);
            }
        });
    
        copyCustomBtn.addEventListener('click', () => handleCopyAction(true));
        sendEmailCustomBtn.addEventListener('click', () => handleEmailAction(true));
    
        if (suggestedContactId) {
            if (contactSelector.tomselect) { contactSelector.tomselect.setValue(suggestedContactId); contactSelector.tomselect.trigger('change'); }
            else { contactSelector.value = suggestedContactId; contactSelector.dispatchEvent(new Event('change')); }
        }
    
        if (relevantContacts.length === 0) {
            logInteractionNotes.disabled = true; logInteractionBtn.disabled = true;
            createTaskDesc.disabled = true; createTaskDueDate.disabled = true; createTaskBtn.disabled = true;
            noContactMessage.style.display = 'block';
        }
    }

    // --- HELPER FUNCTIONS (Restored Logic) ---
    function handlePersonalizeOutreach(outreachCopy, selectedContactId, isCustomTarget = false) {
        const targetBodyTextarea = isCustomTarget ? customOutreachBodyTextarea : outreachBodyTextarea;
        if (!targetBodyTextarea) return;

        if (selectedContactId) {
            const contact = state.contacts.find(c => c.id === Number(selectedContactId));
            if (contact) {
                targetBodyTextarea.value = outreachCopy.body.replace(/\[FirstName\]/g, `${contact.first_name}`);
            } else {
                targetBodyTextarea.value = outreachCopy.body;
            }
        } else {
            targetBodyTextarea.value = outreachCopy.body;
        }
    }

    async function generateOutreachCopy(alert, account) {
        try {
            const { data, error } = await invokeApi(supabase, 'get-gemini-suggestion', {
                body: { alertData: alert, accountData: account }
            });
            if (error) throw error;
            return data; 
        } catch (error) {
            console.error("Error invoking get-gemini-suggestion Edge Function:", error);
            return { 
                subject: `Following up on ${account.name}'s latest news`, 
                body: `Hi [FirstName],\n\nI saw the recent news about "${alert.headline}" and wanted to reach out.\n\n[Best regards,\n[Your Name]`
            };
        }
    }

    async function generateCustomOutreachCopy(alert, account, customPrompt, previousSubject, previousBody, originalBasePrompt) {
        try {
            const { data, error } = await invokeApi(supabase, 'generate-custom-suggestion', {
                body: {
                    alertData: alert, accountData: account, customPrompt: customPrompt,
                    previousSubject: previousSubject, previousBody: previousBody,
                    originalBasePrompt: originalBasePrompt
                }
            });
            if (error) throw error;
            return data;
        } catch (error) {
            return {
                subject: `Error generating`,
                body: `[Failed to generate custom AI suggestion]`
            };
        }
    }

    async function handleContactChange(e) {
        const selectedContactId = e && e.target ? e.target.value : (contactSelector?.tomselect ? contactSelector.tomselect.getValue() : contactSelector?.value);
        const initialAiCopyForPersonalization = {
            subject: state.initialSuggestionSubject,
            body: state.initialSuggestionBody
        };
        outreachSubjectInput.value = initialAiCopyForPersonalization.subject;
        handlePersonalizeOutreach(initialAiCopyForPersonalization, selectedContactId, false);

        if (customSuggestionOutput && customSuggestionOutput.style.display === 'block') {
            const currentCustomSubject = customOutreachSubjectInput.value;
            const currentCustomBody = customOutreachBodyTextarea.value;
            if (currentCustomSubject && currentCustomBody) {
                handlePersonalizeOutreach({subject: currentCustomSubject, body: currentCustomBody}, selectedContactId, true);
            }
        }
    }

    async function handleEmailAction(isCustom = false) { 
        const contactId = contactSelector?.tomselect ? contactSelector.tomselect.getValue() : contactSelector?.value;
        if (!contactId) { showToast('Please select a contact.', 'error'); return; }
        const contact = state.contacts.find(c => c.id === Number(contactId));
        if (!contact || !contact.email) { showToast('Selected contact does not have an email address.', 'error'); return; }

        const subject = isCustom ? customOutreachSubjectInput.value : outreachSubjectInput.value;
        const body = isCustom ? customOutreachBodyTextarea.value : outreachBodyTextarea.value;
        try {
            await sendEmail(
                supabase,
                { to: contact.email, subject, body },
                { onNotice: (msg, type) => showToast(msg, type) }
            );
        } catch (error) {
            showToast(error.message || 'Could not send email.', 'error');
        }
    }

    function handleCopyAction(isCustom = false) { 
        const body = isCustom ? customOutreachBodyTextarea.value : outreachBodyTextarea.value;
        navigator.clipboard.writeText(body)
            .then(() => showToast('Email body copied!', 'success'))
            .catch(() => showToast('Could not copy email body.', 'error'));
    }
    
    async function handleMarkCompleted() {
        if (!state.selectedAlert) return;
        await updateAlertStatus(state.selectedAlert.id, 'Actioned', 'cognito_alerts');
        hideModal();
    }

    async function handleLogInteraction() {
        const selectedContactId = contactSelector?.tomselect ? contactSelector.tomselect.getValue() : contactSelector?.value;
        if (!selectedContactId) { showToast('Please select a contact.', 'error'); return; }
        const notes = logInteractionNotes.value.trim();
        if (!notes) { showToast('Please enter notes.', 'error'); return; }

        const { error } = await supabase.from('activities').insert({
            account_id: state.selectedAlert.account_id,
            contact_id: Number(selectedContactId),
            type: 'Cognito Intelligence',
            description: `[${state.selectedAlert.trigger_type}] ${state.selectedAlert.headline} - Notes: ${notes}`,
            user_id: state.currentUser.id,
            date: new Date().toISOString()
        });

        if (error) showToast('Error: ' + error.message, 'error');
        else { showToast('Logged!', 'success'); logInteractionNotes.value = ''; }
    }

    async function handleCreateTask() {
        const selectedContactId = contactSelector?.tomselect ? contactSelector.tomselect.getValue() : contactSelector?.value;
        if (!selectedContactId) { showToast('Please select a contact.', 'error'); return; }
        const description = createTaskDesc.value.trim();
        const dueDate = createTaskDueDate.value;
        if (!description) { showToast('Please enter a description.', 'error'); return; }

        const { error } = await supabase.from('tasks').insert({
            account_id: state.selectedAlert.account_id,
            contact_id: Number(selectedContactId),
            description: `Cognito: ${description}`,
            due_date: dueDate || null,
            status: 'Pending',
            user_id: state.currentUser.id
        });

        if (error) showToast('Error: ' + error.message, 'error');
        else { showToast('Task created!', 'success'); createTaskDesc.value = ''; createTaskDueDate.value = ''; }
    }

    async function updateAlertStatus(id, newStatus, table) {
        const { error } = await supabase.from(table).update({ status: newStatus }).eq('id', id);
        if (error) showToast('Error: ' + error.message, 'error');
        await loadAllData();
    }

    // --- EVENT LISTENER SETUP ---
    function setupPageEventListeners() {
        setupModalListeners();
        
        // 1. Master Toggles (The "Double Barrel" logic)
        sectionIntBtn.addEventListener('click', () => {
            state.currentSection = 'intelligence';
            sectionIntBtn.classList.add('active', 'btn-primary'); sectionIntBtn.classList.remove('btn-secondary');
            sectionDiscBtn.classList.remove('active', 'btn-primary'); sectionDiscBtn.classList.add('btn-secondary');
            intFilters.classList.remove('hidden'); discFilters.classList.add('hidden');
            renderContent();
        });

        sectionDiscBtn.addEventListener('click', () => {
            state.currentSection = 'discovery';
            sectionDiscBtn.classList.add('active', 'btn-primary'); sectionDiscBtn.classList.remove('btn-secondary');
            sectionIntBtn.classList.remove('active', 'btn-primary'); sectionIntBtn.classList.add('btn-secondary');
            discFilters.classList.remove('hidden'); intFilters.classList.add('hidden');
            renderContent();
        });

        // 2. Dashboard/Archive Toggles
        dashboardViewBtn.addEventListener('click', () => {
            state.viewMode = 'dashboard';
            dashboardViewBtn.classList.add('active'); archiveViewBtn.classList.remove('active');
            renderContent();
        });

        archiveViewBtn.addEventListener('click', () => {
            state.viewMode = 'archive';
            archiveViewBtn.classList.add('active'); dashboardViewBtn.classList.remove('active');
            renderContent();
        });

        // 3. Card Actions (Unified Listener)
        alertsContainer.addEventListener('click', (e) => {
            const button = e.target.closest('.action-btn');
            if (!button) return;
            const card = e.target.closest('.alert-card');
            const id = parseInt(card.dataset.id);
            const action = button.dataset.action;

            if (action === 'action') showActionCenter(id, card);
            if (action === 'dismiss') {
                showModal(
                    "Dismiss Alert",
                    "Dismiss this alert?",
                    async () => await updateAlertStatus(id, 'Dismissed', 'cognito_alerts'),
                    true,
                    `<button id="modal-confirm-btn" class="btn-primary">Dismiss</button><button id="modal-cancel-btn" class="btn-secondary">Cancel</button>`
                );
            }
            if (action === 'dismiss-lead') updateAlertStatus(id, 'dismissed', 'cognito_discovery_tw');
            if (action === 'reactivate-lead') updateAlertStatus(id, 'new', 'cognito_discovery_tw');
        });

        // 4. Filters (TomSelect for dropdowns)
        if (filterRelevanceSelect && typeof window.TomSelect !== "undefined") {
            try {
                const ts = initTomSelect(filterRelevanceSelect, tomSelectNoSearch());
                if (ts) ts.on("change", (val) => { state.filterRelevance = val || ""; renderContent(); });
            } catch (e) {}
        } else if (filterRelevanceSelect) {
            filterRelevanceSelect.addEventListener('change', (e) => { state.filterRelevance = e.target.value; renderContent(); });
        }
        if (filterStageSelect && typeof window.TomSelect !== "undefined") {
            try {
                const ts = initTomSelect(filterStageSelect, tomSelectNoSearch());
                if (ts) ts.on("change", (val) => { state.filterStage = val || ""; renderContent(); });
            } catch (e) {}
        } else if (filterStageSelect) {
            filterStageSelect.addEventListener('change', (e) => { state.filterStage = e.target.value; renderContent(); });
        }
        filterSearchInput.addEventListener('input', (e) => { state.searchTerm = e.target.value; renderContent(); });

        clearIntFiltersBtn.addEventListener('click', () => {
            state.filterTriggerType = ''; state.filterRelevance = ''; state.filterAccountId = '';
            if (filterTriggerTypeSelect) { if (filterTriggerTypeSelect.tomselect) filterTriggerTypeSelect.tomselect.setValue(''); else filterTriggerTypeSelect.value = ''; }
            if (filterRelevanceSelect) { if (filterRelevanceSelect.tomselect) filterRelevanceSelect.tomselect.setValue(''); else filterRelevanceSelect.value = ''; }
            if (filterAccountSelect) { if (filterAccountSelect.tomselect) filterAccountSelect.tomselect.setValue(''); else filterAccountSelect.value = ''; }
            renderContent();
        });

        clearDiscFiltersBtn.addEventListener('click', () => {
            state.filterStage = ''; state.searchTerm = '';
            if (filterStageSelect) { if (filterStageSelect.tomselect) filterStageSelect.tomselect.setValue(''); else filterStageSelect.value = ''; }
            filterSearchInput.value = '';
            renderContent();
        });
    }

    // --- INITIALIZATION ---
    async function initializePage() {
        try {
        await loadSVGs();
        const { data: { session } } = await supabase.auth.getSession();
        if (session) {
            state.currentUser = session.user;
            await setupUserMenuAndAuth(supabase, state);
            updateActiveNavLink();
            setupPageEventListeners();
            await setupGlobalSearch(supabase, state.currentUser);
            await loadAllData();
            cognitoSendLabel = emailActionLabel(await getIntegrationState(supabase));
            await checkAndSetNotifications(supabase);
            updateLastVisited(supabase, 'cognito');
        } else {
            hideGlobalLoader();
            window.location.href = "index.html";
        }
        } finally {
            hideGlobalLoader();
        }
    }
    runWhenNavReady(function () { initializePage(); });
});
