import {
    SUPABASE_URL,
    SUPABASE_ANON_KEY,
    hideGlobalLoader,
    runWhenNavReady,
    setupGlobalSearch,
    setupModalListeners,
    setupUserMenuAndAuth,
    showToast,
} from './shared_constants.js';
import { getIntegrationState } from './integrations.js';
import { DEMO_CONNECTED_LABEL, DEMO_OFF_TOAST } from './demo-mode.js';
import { demoThreadById, demoThreads, formatDemoWhen } from './demo-data.js';

document.addEventListener('DOMContentLoaded', async () => {
    const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    const listEl = document.getElementById('inbox-list');
    const threadEl = document.getElementById('inbox-thread');
    const layout = document.getElementById('inbox-layout');
    const statusEl = document.getElementById('inbox-status');
    const connectEl = document.getElementById('inbox-connect');
    let threads = [];

    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }

    function renderList(activeId) {
        listEl.innerHTML = threads.map((thread) => `
            <button type="button" class="demo-thread ${thread.unread ? 'is-unread' : ''} ${thread.id === activeId ? 'is-active' : ''}" data-thread="${escapeHtml(thread.id)}">
                <span class="demo-thread-top">
                    <span class="demo-thread-from">${escapeHtml(thread.fromName)}</span>
                    <span class="demo-thread-time">${escapeHtml(formatDemoWhen(thread.when))}</span>
                </span>
                <span class="demo-thread-subject">${escapeHtml(thread.subject)}</span>
                <span class="demo-thread-preview">${escapeHtml(thread.preview)}</span>
            </button>
        `).join('');
    }

    function renderThread(id) {
        const thread = threads.find((item) => item.id === id) || demoThreadById(id);
        if (!thread) {
            threadEl.innerHTML = '<p class="placeholder-text">Select a thread.</p>';
            layout.classList.remove('is-reading');
            return;
        }
        thread.unread = false;
        layout.classList.add('is-reading');
        const params = new URLSearchParams(window.location.search);
        params.set('thread', thread.id);
        window.history.replaceState({}, '', `${window.location.pathname}?${params}`);
        threadEl.innerHTML = `
            <button type="button" class="btn-secondary demo-back" id="inbox-back">Back</button>
            <h2>${escapeHtml(thread.subject)}</h2>
            <div class="demo-thread-messages">
                ${thread.messages.map((msg) => `
                    <article class="demo-message">
                        <header>
                            <strong>${escapeHtml(msg.fromName)}</strong>
                            <span>${escapeHtml(msg.fromEmail)}</span>
                            <time>${escapeHtml(formatDemoWhen(msg.when))}</time>
                        </header>
                        <p>${escapeHtml(msg.body)}</p>
                    </article>
                `).join('')}
            </div>
            <div class="demo-page-actions">
                <button type="button" id="inbox-reply" class="btn-primary">Reply</button>
            </div>
        `;
        threadEl.querySelector('#inbox-back')?.addEventListener('click', () => {
            layout.classList.remove('is-reading');
            threadEl.innerHTML = '<p class="placeholder-text">Select a thread.</p>';
        });
        threadEl.querySelector('#inbox-reply')?.addEventListener('click', () => showToast(DEMO_OFF_TOAST, 'info'));
        renderList(thread.id);
    }

    try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) {
            window.location.href = 'index.html';
            return;
        }
        runWhenNavReady(() => {
            setupUserMenuAndAuth(supabase, { currentUser: session.user });
            setupGlobalSearch(supabase, session.user);
            setupModalListeners();
        });
        const state = await getIntegrationState(supabase);
        if (!state.demo) {
            document.querySelector('.demo-page-actions')?.classList.add('hidden');
            layout.classList.add('hidden');
            connectEl.classList.remove('hidden');
            connectEl.innerHTML = state.connected
                ? `<h3>Connected</h3><p>Live inbox sync stays on the connected account. This preview inbox is the demo view.</p>`
                : `<h3>Connect calendar &amp; email</h3><p>Google or Outlook shows up here once it’s connected.</p><a class="btn-primary" href="ai-admin.html">Connect calendar &amp; email</a>`;
            return;
        }
        statusEl.textContent = DEMO_CONNECTED_LABEL;
        statusEl.classList.remove('hidden');
        threads = demoThreads();
        const requested = new URLSearchParams(window.location.search).get('thread');
        renderList(requested);
        if (requested) renderThread(requested);
        listEl.addEventListener('click', (event) => {
            const button = event.target.closest('[data-thread]');
            if (!button) return;
            renderThread(button.dataset.thread);
        });
        document.getElementById('inbox-compose')?.addEventListener('click', () => showToast(DEMO_OFF_TOAST, 'info'));
        document.getElementById('inbox-sync')?.addEventListener('click', () => showToast(DEMO_OFF_TOAST, 'info'));
    } finally {
        hideGlobalLoader();
    }
});
