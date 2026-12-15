import { 
    SUPABASE_URL, SUPABASE_ANON_KEY, setupUserMenuAndAuth, 
    loadSVGs, updateActiveNavLink, initializeAppState, 
    setupModalListeners, setupGlobalSearch, checkAndSetNotifications,
    runWhenNavReady,
    hideGlobalLoader
} from './shared_constants.js';
import {
    clearIntegrationStateCache,
    disconnectIntegration,
    getIntegrationState,
    startConnect,
} from './integrations.js';
import { DEMO_CONNECTED_LABEL, DEMO_OFF_TOAST } from './demo-mode.js';

const SETTINGS_RETURN_TO = '/ai-admin.html?tab=integrations';

document.addEventListener("DOMContentLoaded", async () => {
    const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

    const ENGINES = [
        { 
            id: 'get-daily-briefing', 
            name: 'Command Center', 
            demoPersona: "A shop lead focused on jobs in the building, bids due, and the crew's week.", 
            demoVoice: "Direct, upbeat, and specific to the work on the floor.", 
            demoInstructions: "Open with the jobs that need a decision today. Use short bullets.", 
            technicalPrompt: "This engine filters the shop's day: open tasks, active deals, Cognito signals, and recent contact notes." 
        },
        { 
            id: 'get-account-briefing', 
            name: 'Account Recon', 
            demoPersona: "An estimator who knows which architects and builders in Wichita are drawing metal.", 
            demoVoice: "Consultative and concrete.", 
            demoInstructions: "Look for new buildings, renovations, and stair, screen, or canopy packages.", 
            technicalPrompt: "This engine reads the account and can search for public project news outside the CRM."
        },
        { 
            id: 'get-gemini-suggestion', 
            name: 'Cognito Suggestion', 
            demoPersona: "A Ten Works project developer in Wichita who values the architect's time.", 
            demoVoice: "Professional, concise, and specific about the metal.", 
            demoInstructions: "Reference the news naturally. Offer help on a stair, screen, railing, or other architectural metal scope.", 
            technicalPrompt: "This engine drafts Cognito outreach for Ten Works. It turns a news signal into a note about custom fabrication and architectural metal." 
        },
        { 
            id: 'generate-custom-suggestion', 
            name: 'Cognito Refiner', 
            demoPersona: "An expert communications and copywriting coach.", 
            demoVoice: "Direct and instruction-led.", 
            demoInstructions: "Strictly follow user feedback to adjust the tone or focus of the previous draft.", 
            technicalPrompt: "This engine acts as a 'Professional Editor' and Revisionist. It processes the current state of an outreach draft alongside a user's feedback."
        },
           { 
            id: 'custom-user-social-post', 
            name: 'Product Post', 
            demoPersona: "A Ten Works fabricator writing about a finished stair, screen, or canopy.", 
            demoVoice: "Plain-spoken and specific. Talk about the built work, not a catalog.", 
            demoInstructions: "Name the project type and the metal. Keep it about custom fabrication in Wichita.", 
            technicalPrompt: "This tool drafts a social post about Ten Works fabrication — stairs, screens, canopies, and other architectural metal — from the topic you give it."
        },
        { 
            id: 'refine-social-post', 
            name: 'Post Refiner', 
            demoPersona: "A professional business journal editor.", 
            demoVoice: "Polished, sophisticated, and concise.", 
            demoInstructions: "Clean up wordiness. Optimize for mobile readability on LinkedIn.", 
            technicalPrompt: "This engine acts as a 'Professional Content Editor.' It applies iterative user feedback to an existing draft."
        },
        { 
            id: 'generate-prospect-email', 
            name: 'Contact Email', 
            demoPersona: "A Ten Works project developer writing to an architect or general contractor.", 
            demoVoice: "Peer to peer, short, and about the built work.", 
            demoInstructions: "Keep it under 150 words. Anchor on a stair, screen, canopy, or other architectural metal scope.", 
            technicalPrompt: "This engine joins the sender, the account, and the fabrication scope into a short email." 
        },
        { 
            id: 'get-activity-insight', 
            name: 'Activity Insights', 
            demoPersona: "A sharp Strategic Sales Analyst.", 
            demoVoice: "Insightful, analytical, and action-oriented.", 
            demoInstructions: "Flag accounts with zero activity in 30 days.", 
            technicalPrompt: "This engine parses chronologically ordered activity logs to identify relationship sentiment and velocity." 
        }
    ];

    let state = { 
        selectedEngineId: null, 
        configs: [], 
        currentUser: null 
    };

    const tabContainer = document.getElementById("ai-engine-tabs");
    const editorForm = document.getElementById("ai-editor-form");
    const placeholder = document.getElementById("no-selection-msg");
    const saveBtn = document.getElementById("save-config-btn");

    function showToast(message, type = 'success') {
        const existingToast = document.querySelector('.constellation-toast');
        if (existingToast) existingToast.remove();

        const toast = document.createElement('div');
        toast.className = `constellation-toast toast-${type}`;
        toast.innerHTML = `
            <i class="fas ${type === 'success' ? 'fa-check-circle' : 'fa-exclamation-circle'}"></i>
            <span>${message}</span>
        `;
        document.body.appendChild(toast);
        setTimeout(() => toast.classList.add('show'), 100);
        setTimeout(() => {
            toast.classList.remove('show');
            setTimeout(() => toast.remove(), 500);
        }, 3000);
    }

    // LOAD CONFIGS: Adjusted for the User-Fallback Hierarchy
    async function loadConfigs() {
        if (!state.currentUser) return;
        
        // Fetch User Overrides OR Global Defaults (where user_id is null)
        const { data, error } = await supabase
            .from('ai_configs')
            .select('*')
            .or(`user_id.eq.${state.currentUser.id},user_id.is.null`)
            .order('user_id', { ascending: false, nullsFirst: false });

        if (error) return console.error("Error loading configs:", error);
        
        // Ensure we only keep the best match for each function (User > Global)
        const uniqueConfigs = [];
        const seenFunctions = new Set();
        
        data.forEach(config => {
            if (!seenFunctions.has(config.function_id)) {
                uniqueConfigs.push(config);
                seenFunctions.add(config.function_id);
            }
        });

        state.configs = uniqueConfigs;
        renderTabs();
        
        // If an engine was already selected, refresh its view
        if (state.selectedEngineId) selectEngine(state.selectedEngineId);
    }

    function renderTabs() {
        tabContainer.innerHTML = ENGINES.map(e => `
            <button class="irr-tab ${state.selectedEngineId === e.id ? 'active' : ''}" data-id="${e.id}">
                ${e.name}
            </button>
        `).join('');
    }

    function selectEngine(id) {
        state.selectedEngineId = id;
        const engine = ENGINES.find(e => e.id === id);
        
        // Find the active config for this engine in state
        const config = state.configs.find(c => c.function_id === id) || {};
        const isUserOverride = config.user_id === state.currentUser.id;

        renderTabs();
        placeholder.classList.add('hidden');
        editorForm.classList.remove('hidden');
        saveBtn.classList.remove('hidden');

        document.getElementById('selected-engine-name').textContent = engine.name;
        document.getElementById('ai-technical-foundation').value = engine.technicalPrompt;

        // Visual Indicator of Config State
        const badge = document.getElementById('config-status-badge');
        if (badge) {
            badge.textContent = isUserOverride ? "✨ PERSONAL VOICE ACTIVE" : "🏛️ SYSTEM DEFAULT ACTIVE";
            badge.className = isUserOverride ? "status-badge personal" : "status-badge system";
        }

        const pField = document.getElementById('ai-persona');
        const vField = document.getElementById('ai-voice');
        const iField = document.getElementById('ai-custom-instructions');

        pField.value = config.persona || '';
        vField.value = config.voice || '';
        iField.value = config.custom_instructions || '';

        pField.placeholder = `Demo: ${engine.demoPersona}`;
        vField.placeholder = `Demo: ${engine.demoVoice}`;
        iField.placeholder = `Demo: ${engine.demoInstructions}`;
    }

    function setActiveSettingsTab(tabId) {
        const next = tabId === 'ai-voice' ? 'ai-voice' : 'integrations';
        document.querySelectorAll('#user-settings-tabs [data-settings-tab]').forEach((btn) => {
            const active = btn.dataset.settingsTab === next;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        document.getElementById('settings-tab-integrations')?.toggleAttribute('hidden', next !== 'integrations');
        document.getElementById('settings-tab-ai-voice')?.toggleAttribute('hidden', next !== 'ai-voice');
        if (next !== 'ai-voice') saveBtn?.classList.add('hidden');
        else if (state.selectedEngineId) saveBtn?.classList.remove('hidden');
        const url = new URL(window.location.href);
        if (next === 'integrations') url.searchParams.delete('tab');
        else url.searchParams.set('tab', 'ai-voice');
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }

    async function renderIntegrationsPanel() {
        const statusEl = document.getElementById('integrations-status-text');
        const actionsEl = document.getElementById('integrations-actions');
        if (!statusEl || !actionsEl) return;
        let integrationState;
        try {
            integrationState = await getIntegrationState(supabase, { force: true });
        } catch (error) {
            statusEl.textContent = 'Unable to load integration status.';
            actionsEl.innerHTML = '';
            return;
        }
        if (integrationState.schemaReady === false) {
            statusEl.textContent = 'Calendar and email tables are not on this database yet. The connect screen is here; linking an account waits on that migration.';
            actionsEl.innerHTML = '';
            return;
        }
        if (!integrationState.orgEnabled) {
            statusEl.textContent = 'Email and calendar are turned off for the shop. An admin can turn them on under Admin → System Settings.';
            actionsEl.innerHTML = '';
            return;
        }
        if (integrationState.demo) {
            statusEl.textContent = DEMO_CONNECTED_LABEL;
            actionsEl.innerHTML = `
                <a class="btn-primary" href="inbox.html"><i class="fa-solid fa-inbox" aria-hidden="true"></i> Open inbox</a>
                <a class="btn-secondary" href="calendar.html"><i class="fa-solid fa-calendar-week" aria-hidden="true"></i> Open calendar</a>
                <button type="button" class="btn-secondary" id="settings-integrations-sync-btn"><i class="fas fa-rotate" aria-hidden="true"></i> Sync</button>
                <button type="button" class="btn-danger" id="settings-integrations-disconnect-btn"><i class="fas fa-link-slash" aria-hidden="true"></i> Disconnect</button>
            `;
            const toastOff = () => showToast(DEMO_OFF_TOAST, 'info');
            actionsEl.querySelector('#settings-integrations-sync-btn')?.addEventListener('click', toastOff);
            actionsEl.querySelector('#settings-integrations-disconnect-btn')?.addEventListener('click', toastOff);
            return;
        }
        const providerLabel = integrationState.provider === 'microsoft' ? 'Outlook' : integrationState.provider === 'google' ? 'Google' : '';
        if (integrationState.connected) {
            statusEl.textContent = `Connected${providerLabel ? ` via ${providerLabel}` : ''}${integrationState.email ? ` · ${integrationState.email}` : ''}`;
            actionsEl.innerHTML = `<button type="button" class="btn-danger" id="settings-integrations-disconnect-btn"><i class="fas fa-link-slash" aria-hidden="true"></i> Disconnect</button>`;
            actionsEl.querySelector('#settings-integrations-disconnect-btn')?.addEventListener('click', async () => {
                if (!confirm('Disconnect your email and calendar account?')) return;
                try {
                    await disconnectIntegration(supabase);
                    clearIntegrationStateCache();
                    showToast('Disconnected email and calendar.', 'success');
                    await renderIntegrationsPanel();
                } catch (error) {
                    showToast(error.message || 'Could not disconnect.', 'error');
                }
            });
            return;
        }
        const keysNote = integrationState.nylasConfigured === false
            ? ' Nylas keys are not on this deployment yet, so Connect will explain that instead of opening Google or Outlook.'
            : '';
        statusEl.textContent = `Not connected. Choose Google or Outlook when you are ready to link an account.${keysNote}`;
        actionsEl.innerHTML = `
            <button type="button" class="btn-primary" id="settings-connect-google-btn"><i class="fa-brands fa-google" aria-hidden="true"></i> Connect Google</button>
            <button type="button" class="btn-secondary" id="settings-connect-outlook-btn"><i class="fa-brands fa-microsoft" aria-hidden="true"></i> Connect Outlook</button>
        `;
        const begin = async (provider) => {
            try {
                await startConnect(supabase, provider, SETTINGS_RETURN_TO);
            } catch (error) {
                showToast(error.message || 'Could not start the connection.', 'error');
            }
        };
        actionsEl.querySelector('#settings-connect-google-btn')?.addEventListener('click', () => begin('google'));
        actionsEl.querySelector('#settings-connect-outlook-btn')?.addEventListener('click', () => begin('microsoft'));
    }

    async function loadEmailSignature() {
        const input = document.getElementById('email-signature-input');
        if (!state.currentUser || !input) return;
        const { data, error } = await supabase
            .from('user_settings')
            .select('email_signature')
            .eq('user_id', state.currentUser.id)
            .maybeSingle();
        if (error) {
            if (!/does not exist|schema cache|PGRST205/i.test(error.message || '')) {
                showToast('Unable to load email signature.', 'error');
            }
            return;
        }
        input.value = data?.email_signature || '';
    }

    async function saveEmailSignature() {
        const input = document.getElementById('email-signature-input');
        const button = document.getElementById('save-signature-btn');
        if (!state.currentUser || !input) return;
        if (button) button.disabled = true;
        try {
            const { error } = await supabase.from('user_settings').upsert({
                user_id: state.currentUser.id,
                email_signature: input.value ?? '',
            }, { onConflict: 'user_id' });
            if (error) throw error;
            showToast('Email signature saved.', 'success');
        } catch (error) {
            showToast(error.message || 'Could not save signature.', 'error');
        } finally {
            if (button) button.disabled = false;
        }
    }

    async function initializePage() {
        try {
        await loadSVGs();
        const globalState = await initializeAppState(supabase);

        if (globalState.currentUser) {
            state.currentUser = globalState.currentUser;
            await setupUserMenuAndAuth(supabase, globalState); 
            await setupGlobalSearch(supabase);
            await checkAndSetNotifications(supabase);
            updateActiveNavLink();
            setupModalListeners();
            await loadConfigs();
            const requestedTab = new URLSearchParams(window.location.search).get('tab');
            setActiveSettingsTab(requestedTab === 'ai-voice' ? 'ai-voice' : 'integrations');
            document.getElementById('user-settings-tabs')?.addEventListener('click', (event) => {
                const btn = event.target.closest('[data-settings-tab]');
                if (!btn) return;
                setActiveSettingsTab(btn.dataset.settingsTab);
            });
            await renderIntegrationsPanel();
            await loadEmailSignature();
            document.getElementById('save-signature-btn')?.addEventListener('click', saveEmailSignature);

            tabContainer.addEventListener('click', (e) => {
                const tab = e.target.closest('.irr-tab');
                if (tab) selectEngine(tab.dataset.id);
            });

            // SAVE CONFIG: Updated to target the User UUID Override
            saveBtn.addEventListener('click', async () => {
                if (!state.selectedEngineId) return;

                const data = {
                    function_id: state.selectedEngineId,
                    user_id: state.currentUser.id, // Save as personal override
                    persona: document.getElementById('ai-persona').value,
                    voice: document.getElementById('ai-voice').value,
                    custom_instructions: document.getElementById('ai-custom-instructions').value,
                    updated_at: new Date().toISOString()
                };

                // Upsert on (function_id, user_id)
                const { error } = await supabase
                    .from('ai_configs')
                    .upsert(data, { onConflict: 'function_id, user_id' });
                
                if (error) {
                    showToast(`Save Error: ${error.message}`, 'error');
                } else {
                    showToast("Your Personal AI Voice Updated!");
                    await loadConfigs(); // Refresh to show override status
                }
            });

            // OPTIONAL: Add a "Reset to Default" logic
            const resetBtn = document.getElementById("reset-config-btn");
            if (resetBtn) {
                resetBtn.addEventListener('click', async () => {
                    const { error } = await supabase
                        .from('ai_configs')
                        .delete()
                        .match({ function_id: state.selectedEngineId, user_id: state.currentUser.id });
                    
                    if (!error) {
                        showToast("Reset to System Standard.");
                        await loadConfigs();
                    }
                });
            }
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
