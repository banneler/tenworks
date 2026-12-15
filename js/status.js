/**
 * Client-facing project status page (punch #7).
 * Single project: ?token=<project.status_token>
 * Customer portal (multiple projects): ?portal=<contact.status_token>
 */
import { SUPABASE_URL, SUPABASE_ANON_KEY, hideGlobalLoader } from './shared_constants.js';

const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

/** Optional: TenWorks website URL for footer link (leave empty for plain text) */
const TENWORKS_URL = '';

function getStatusClass(status) {
    if (!status) return 'status-pre';
    const s = (status || '').toLowerCase();
    if (s.includes('progress')) return 'status-in-progress';
    if (s.includes('complete')) return 'status-completed';
    if (s.includes('hold')) return 'status-hold';
    return 'status-pre';
}

/** Date-only strings are calendar dates, not UTC instants. */
function parsePortalDate(value) {
    if (value == null || value === '') return null;
    if (typeof value === 'string') {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
        if (match) {
            const year = Number(match[1]);
            const month = Number(match[2]);
            const day = Number(match[3]);
            const date = new Date(year, month - 1, day);
            if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
            return date;
        }
    }
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

function formatDate(d) {
    const date = parsePortalDate(d);
    if (!date) return '—';
    return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function pmContact(row) {
    const name = String(row?.contact_name || '').trim();
    const email = String(row?.contact_email || '').trim();
    const phone = String(row?.contact_phone || '').trim();
    if (!name && !email && !phone) return null;
    return { name, email, phone };
}

function isCompletedStatus(status) {
    return String(status || '').toLowerCase().includes('complete');
}

/** Build the Questions card HTML. Empty when the project has no PM contact. */
function buildQuestionsCardHtml(rowOrNull) {
    const pm = pmContact(rowOrNull);
    if (!pm) return '';
    return `
      <div class="questions-card-content">
        <div class="contact">
          <div class="contact-heading">Questions?</div>
          <div class="contact-sub">Contact your TenWorks project manager</div>
          ${pm.name ? `<div class="contact-name">${escapeHtml(pm.name)}</div>` : ''}
          ${pm.email ? `<div class="contact-item"><a href="mailto:${escapeAttr(pm.email)}">${escapeHtml(pm.email)}</a></div>` : ''}
          ${pm.phone ? `<div class="contact-item">${escapeHtml(pm.phone)}</div>` : ''}
        </div>
      </div>
    `;
}

function setQuestionsCard(cardEl, row) {
    if (!cardEl) return;
    const html = buildQuestionsCardHtml(row);
    cardEl.innerHTML = html;
    cardEl.classList.toggle('is-empty', !html);
}

/** Build the full status card HTML for a single project row (shared by single + portal). opts.skipFooter = true for portal (no Questions in card). */
function buildCardHtml(row, opts = {}) {
    const { skipFooter = false } = opts;
    const statusClass = getStatusClass(row.project_status);

    const summaryText = row.client_summary && row.client_summary.trim();
    const summaryHtml = summaryText
        ? `<div class="summary-block"><div class="label">Project summary</div><div>${escapeHtml(summaryText)}</div></div>`
        : '';

    let milestoneHtml = '';
    if (!isCompletedStatus(row.project_status) && (row.next_milestone_name || row.next_milestone_date)) {
        const title = row.next_milestone_name ? `Next: ${escapeHtml(row.next_milestone_name)}` : 'Next milestone';
        const dateStr = formatDate(row.next_milestone_date);
        milestoneHtml = `<div class="milestone"><div class="label">${title}</div><div class="value">${dateStr}</div></div>`;
    }

    const paymentUrl = row.payment_url && String(row.payment_url).trim();
    const payHtml = paymentUrl
        ? `<div class="payment-section"><div class="label">Payment</div><a href="${escapeAttr(paymentUrl)}" target="_blank" rel="noopener noreferrer" class="btn-pay"><i class="fas fa-credit-card"></i> Pay outstanding balance</a></div>`
        : '';

    const leftColumn = `
        <div class="row">
            <div class="label">Status</div>
            <div class="value"><span class="status-pill ${statusClass}">${escapeHtml(row.project_status || 'Pre-Production')}</span></div>
        </div>
        <div class="row">
            <div class="label">Started</div>
            <div class="value">${formatDate(row.start_date)}</div>
        </div>
        <div class="row">
            <div class="label">Target completion</div>
            <div class="value">${formatDate(row.target_date)}</div>
        </div>
        ${milestoneHtml}
        ${payHtml}
        <div class="portal-change-orders" id="portal-change-orders"></div>
    `;

    const footerBlock = skipFooter ? '' : `
            <div class="card-footer">
                ${buildQuestionsCardHtml(row).trim()}
                <div class="status-footer-brand" aria-hidden="true">
                    <img src="assets/logo.svg" alt="" class="status-footer-brand-logo" />
                </div>
            </div>`;
    return `
        <div class="result-wrap">
            <div class="card-header">
                <h1>${escapeHtml(row.project_name)}</h1>
                <p class="subtitle">Project status</p>
            </div>
            <div class="card-grid${summaryHtml ? '' : ' no-summary'}">
                <div class="card-left">${leftColumn}</div>
                ${summaryHtml ? `<div class="card-right">${summaryHtml}</div>` : ''}
            </div>
            ${footerBlock}
        </div>
    `;
}

function renderPortalShell(contentEl, projects, selectedId, initialRow) {
    const sidebarHtml = `
        <div class="portal-sidebar">
            <div class="nav-label">Projects</div>
            ${projects.map(p => `
                <button type="button" class="nav-item ${Number(p.project_id) === Number(selectedId) ? 'active' : ''}" data-project-id="${p.project_id}">
                    ${escapeHtml(p.project_name || 'Unnamed')}
                </button>
            `).join('')}
        </div>
        <div class="portal-main" id="portal-main">
            <div class="portal-project-card" id="portal-project-card">
                ${initialRow ? buildCardHtml(initialRow, { skipFooter: true }) : '<div class="loading">Loading…</div>'}
            </div>
        </div>
    `;

    contentEl.innerHTML = '';
    const layout = document.createElement('div');
    layout.className = 'portal-layout';
    layout.innerHTML = sidebarHtml;
    contentEl.appendChild(layout);

    const footerWrap = document.createElement('div');
    footerWrap.className = 'portal-footer';

    const logoCardEl = document.createElement('div');
    logoCardEl.className = 'portal-logo-card';
    logoCardEl.innerHTML = '<img src="assets/logo.svg" alt="TenWorks" />';

    const questionsCardEl = document.createElement('div');
    questionsCardEl.id = 'portal-questions-card';
    questionsCardEl.className = 'portal-questions-card';
    setQuestionsCard(questionsCardEl, initialRow);

    footerWrap.appendChild(logoCardEl);
    footerWrap.appendChild(questionsCardEl);
    contentEl.appendChild(footerWrap);

    const asOfEl = document.createElement('p');
    asOfEl.className = 'portal-as-of';
    asOfEl.setAttribute('aria-hidden', 'true');
    if (initialRow) {
        const asOfDate = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
        asOfEl.textContent = `Information as of ${asOfDate}`;
    }
    contentEl.appendChild(asOfEl);

    const brandEl = document.createElement('p');
    brandEl.className = 'portal-brand';
    brandEl.innerHTML = '<a href="https://tenworksfab.com" target="_blank" rel="noopener noreferrer">TenWorks</a>';
    contentEl.appendChild(brandEl);

    return { layout, questionsCardEl, asOfEl };
}

async function initSingle(token) {
    const loadingEl = document.getElementById('loading');
    const contentEl = document.getElementById('content');
    const errorEl = document.getElementById('error');

    const { data, error } = await supabase.rpc('get_project_status', { p_token: token });
    loadingEl.style.display = 'none';

    if (error) {
        errorEl.style.display = 'block';
        errorEl.textContent = 'Unable to load project status. The link may be invalid or expired.';
        return;
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || !row.project_name) {
        errorEl.style.display = 'block';
        errorEl.textContent = 'Project not found. Please check the link or contact your project manager.';
        return;
    }

    document.body.classList.add('portal-mode');
    renderPortalShell(
        contentEl,
        [{ project_id: Number(row.project_id) || 0, project_name: row.project_name }],
        Number(row.project_id) || 0,
        row
    );
    await loadPortalChangeOrders(token, row.project_id || null);
}

async function initPortal(portalToken) {
    const loadingEl = document.getElementById('loading');
    const contentEl = document.getElementById('content');
    const errorEl = document.getElementById('error');

    const { data: projects, error: listError } = await supabase.rpc('get_portal_projects', { p_portal_token: portalToken });
    loadingEl.style.display = 'none';

    if (listError || !projects || projects.length === 0) {
        errorEl.style.display = 'block';
        errorEl.textContent = 'Unable to load projects. The link may be invalid or you have no projects assigned.';
        return;
    }

    document.body.classList.add('portal-mode');
    const projectIdParam = new URLSearchParams(window.location.search).get('project');
    const firstId = projects[0]?.project_id ?? null;
    const requestedId = projectIdParam ? parseInt(projectIdParam, 10) : firstId;
    const requestedAllowed = projects.some((project) => Number(project.project_id) === Number(requestedId));
    const selectedId = requestedAllowed ? requestedId : firstId;

    const { layout, questionsCardEl, asOfEl } = renderPortalShell(contentEl, projects, selectedId, null);

    const projectCardEl = document.getElementById('portal-project-card');
    const navItems = layout.querySelectorAll('.nav-item');

    async function loadProject(projectId) {
        const id = Number(projectId);
        projectCardEl.innerHTML = '<div class="loading">Loading…</div>';
        const { data, error } = await supabase.rpc('get_project_status_by_portal', {
            p_portal_token: portalToken,
            p_project_id: id
        });
        if (error || !data || !data[0]) {
            projectCardEl.innerHTML = '<p class="error">Unable to load this project.</p>';
            setQuestionsCard(questionsCardEl, null);
            return;
        }
        const row = data[0];
        projectCardEl.innerHTML = buildCardHtml(row, { skipFooter: true });
        setQuestionsCard(questionsCardEl, row);
        const asOfDate = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
        asOfEl.textContent = `Information as of ${asOfDate}`;
        const url = new URL(window.location.href);
        url.searchParams.set('project', String(id));
        history.replaceState({}, '', url);
        navItems.forEach(btn => {
            btn.classList.toggle('active', Number(btn.dataset.projectId) === id);
        });
        await loadPortalChangeOrders(portalToken, id);
    }

    navItems.forEach(btn => {
        btn.addEventListener('click', () => loadProject(parseInt(btn.dataset.projectId, 10)));
    });

    await loadProject(selectedId);
}

async function init() {
    try {
    const params = new URLSearchParams(window.location.search);
    const portal = params.get('portal');
    const token = params.get('token');
    const loadingEl = document.getElementById('loading');
    const errorEl = document.getElementById('error');

    if (portal) {
        await initPortal(portal);
        return;
    }
    if (token) {
        await initSingle(token);
        return;
    }

    loadingEl.style.display = 'none';
    errorEl.style.display = 'block';
    errorEl.textContent = 'Invalid or missing link. Please use the link shared by your project manager.';
    } finally {
        hideGlobalLoader();
    }
}

async function loadPortalChangeOrders(token, projectId) {
    const host = document.getElementById('portal-change-orders');
    if (!host || !token) return;
    const { data, error } = await supabase.rpc('portal_list_change_orders', {
        p_token: token,
        p_project_id: projectId == null ? null : Number(projectId),
    });
    if (error || !data || !data.length) {
        host.innerHTML = '';
        return;
    }
    host.innerHTML = data.map(order => `
        <div class="portal-co">
            <div class="label">${escapeHtml(order.co_number || 'Change order')}</div>
            <div class="value">${escapeHtml(order.description || '')}</div>
            ${order.reason ? `<div style="color:var(--dim); margin-top:4px;">${escapeHtml(order.reason)}</div>` : ''}
            <div style="color:var(--dim); margin-top:6px;">Cost ${escapeHtml(order.amount ?? 0)} · Schedule ${escapeHtml(order.schedule_impact_days ?? 0)} days</div>
            <input class="mobile-input portal-co-sign" data-sign-for="${escapeAttr(order.id)}" placeholder="Type your name to sign" autocomplete="name">
            <div class="portal-co-actions">
                <button type="button" class="btn-pay" data-sign-decision="approve" data-order-id="${escapeAttr(order.id)}">Approve</button>
                <button type="button" class="portal-co-decline" data-sign-decision="decline" data-order-id="${escapeAttr(order.id)}">Decline</button>
            </div>
        </div>
    `).join('');
    host.querySelectorAll('[data-sign-decision]').forEach(button => {
        button.addEventListener('click', async () => {
            const name = host.querySelector(`[data-sign-for="${button.dataset.orderId}"]`)?.value?.trim();
            if (!name || name.length < 2) return;
            const { error: signError } = await supabase.rpc('portal_sign_change_order', {
                p_token: token,
                p_project_id: projectId == null ? null : Number(projectId),
                p_change_order_id: button.dataset.orderId,
                p_decision: button.dataset.signDecision,
                p_signed_name: name,
            });
            if (signError) {
                button.insertAdjacentHTML('afterend', `<div class="error">${escapeHtml(signError.message)}</div>`);
                return;
            }
            await loadPortalChangeOrders(token, projectId);
        });
    });
}

function escapeHtml(s) {
    if (s == null) return '';
    const div = document.createElement('div');
    div.textContent = s;
    return div.innerHTML;
}
function escapeAttr(s) {
    if (s == null) return '';
    return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

init();
