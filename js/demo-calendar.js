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
import { getIntegrationState, listCalendarEvents } from './integrations.js';
import { DEMO_CONNECTED_LABEL, DEMO_OFF_TOAST } from './demo-mode.js';

document.addEventListener('DOMContentLoaded', async () => {
    const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    const weekEl = document.getElementById('calendar-week');
    const rangeEl = document.getElementById('calendar-range');
    const detailEl = document.getElementById('calendar-detail');
    const statusEl = document.getElementById('calendar-status');
    const connectEl = document.getElementById('calendar-connect');
    function startOfDay(date) {
        const d = new Date(date);
        d.setHours(0, 0, 0, 0);
        return d;
    }
    let week = startOfDay(new Date());
    let events = [];
    let demo = false;

    function dayKey(date) {
        return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    }

    function render() {
        const days = [];
        for (let i = 0; i < 7; i++) {
            const day = new Date(week);
            day.setDate(week.getDate() + i);
            days.push(day);
        }
        const end = new Date(days[6]);
        end.setHours(23, 59, 59, 999);
        rangeEl.textContent = `${days[0].toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${days[6].toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
        weekEl.innerHTML = days.map((day) => {
            const key = dayKey(day);
            const items = events.filter((ev) => dayKey(new Date(ev.startTime * 1000)) === key);
            const label = day.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
            const body = items.length
                ? items.map((ev) => {
                    const start = new Date(ev.startTime * 1000);
                    const time = start.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
                    return `<button type="button" class="demo-event" data-event="${ev.id}">
                        <span class="demo-event-time">${time}</span>
                        <span class="demo-event-title">${ev.title}</span>
                    </button>`;
                }).join('')
                : '<p class="demo-day-empty">Nothing scheduled.</p>';
            return `<section class="demo-day"><h2>${label}</h2>${body}</section>`;
        }).join('');
    }

    function showDetail(id) {
        const ev = events.find((item) => item.id === id);
        if (!ev) return;
        const start = new Date(ev.startTime * 1000);
        const end = new Date(ev.endTime * 1000);
        detailEl.classList.remove('hidden');
        detailEl.innerHTML = `
            <h2>${ev.title}</h2>
            <p class="demo-detail-when">${start.toLocaleString(undefined, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })} – ${end.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</p>
            <p class="demo-detail-where">${ev.location || ''}</p>
            <p class="demo-detail-body">${ev.description || ''}</p>
            <button type="button" class="btn-secondary" id="calendar-detail-close">Close</button>
        `;
        detailEl.querySelector('#calendar-detail-close')?.addEventListener('click', () => detailEl.classList.add('hidden'));
    }

    async function load() {
        const end = new Date(week);
        end.setDate(week.getDate() + 7);
        const data = await listCalendarEvents(supabase, {
            start: Math.floor(week.getTime() / 1000),
            end: Math.floor(end.getTime() / 1000),
            limit: 50,
        });
        events = Array.isArray(data?.events) ? data.events : [];
        render();
    }

    function toastOff() {
        showToast(DEMO_OFF_TOAST, 'info');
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
        demo = Boolean(state.demo);
        if (!state.demo) {
            document.getElementById('calendar-sync')?.classList.add('hidden');
            document.getElementById('calendar-create')?.classList.add('hidden');
        }
        if (!state.connected) {
            weekEl.classList.add('hidden');
            connectEl.classList.remove('hidden');
            connectEl.innerHTML = `<h3>Connect calendar &amp; email</h3><p>Google or Outlook shows up here once it’s connected.</p><a class="btn-primary" href="ai-admin.html">Connect calendar &amp; email</a>`;
            return;
        }
        statusEl.textContent = state.demo ? DEMO_CONNECTED_LABEL : `Connected${state.email ? `: ${state.provider === 'google' ? 'Google' : state.provider || 'calendar'} (${state.email})` : ''}`;
        statusEl.classList.remove('hidden');
        await load();
        document.getElementById('calendar-prev')?.addEventListener('click', async () => {
            week.setDate(week.getDate() - 7);
            await load();
        });
        document.getElementById('calendar-next')?.addEventListener('click', async () => {
            week.setDate(week.getDate() + 7);
            await load();
        });
        document.getElementById('calendar-this')?.addEventListener('click', async () => {
            week = startOfDay(new Date());
            await load();
        });
        document.getElementById('calendar-sync')?.addEventListener('click', () => { if (demo) toastOff(); else load(); });
        document.getElementById('calendar-create')?.addEventListener('click', () => { if (demo) toastOff(); });
        weekEl.addEventListener('click', (event) => {
            const button = event.target.closest('[data-event]');
            if (!button) return;
            showDetail(button.dataset.event);
        });
    } finally {
        hideGlobalLoader();
    }
});
