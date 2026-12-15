import { 
    SUPABASE_URL, 
    SUPABASE_ANON_KEY, 
    loadSVGs,
    hideGlobalLoader
} from './shared_constants.js';

const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const dayjs = window.dayjs;

const TRADE_COLORS = {
    1: '#546E7A', // Kickoff
    2: '#1E88E5', // Design
    3: '#D4AF37', // Fabrication
    4: '#8D6E63', // Wood
    5: '#66BB6A', // Install
    6: '#7E57C2'  // Finish
};

let state = {
    projects: [],
    tasks: [],
    assignments: [],
    talent: [],
    trades: []
};

function isFinishedStatus(status) {
    const value = String(status || '').trim().toLowerCase();
    return value === 'complete' || value === 'completed';
}

function isZzCrew(name) {
    return String(name || '').startsWith('ZZ ');
}

function isZzProject(name) {
    return String(name || '').startsWith('ZZ');
}

function assignmentHours(assignment) {
    const explicit = Number(assignment?.hours);
    if (Number.isFinite(explicit) && explicit > 0) return explicit;
    const est = Number(assignment?.project_tasks?.estimated_hours);
    return Math.min(Number.isFinite(est) && est > 0 ? est : 8, 8);
}

document.addEventListener("DOMContentLoaded", async () => {
    try {
    await loadSVGs();
    updateClock();
    setInterval(updateClock, 1000);

    await fetchData();
    } finally {
        hideGlobalLoader();
    }
    // Auto-Refresh
    setInterval(async () => {
        const icon = document.getElementById('refresh-icon');
        if(icon) icon.style.opacity = '1';
        await fetchData();
        if(icon) setTimeout(() => icon.style.opacity = '0.3', 2000);
    }, 300000);

    startAutoScroll();
});

function updateClock() {
    const now = dayjs();
    document.getElementById('clock-time').textContent = now.format('HH:mm');
    document.getElementById('clock-date').textContent = now.format('ddd, MMM D');
}

async function fetchData() {
    console.log("Refreshing Shop Data...");
    const today = dayjs().format('YYYY-MM-DD');

    const [projRes, taskRes, assignRes, talentRes, tradeRes] = await Promise.all([
        supabase.from('projects').select('*').neq('status', 'Completed').order('end_date'),
        supabase.from('project_tasks').select('*, projects(name)').neq('status', 'Completed'),
        supabase.from('task_assignments').select('*, project_tasks(name, estimated_hours, projects(name), trade_id)').eq('assigned_date', today),
        supabase.from('shop_talent').select('*').eq('active', true).order('name'),
        supabase.from('shop_trades').select('*')
    ]);

    state.projects = (projRes.data || []).filter(project => !isFinishedStatus(project.status) && !isZzProject(project.name));
    state.tasks = (taskRes.data || []).filter(task => !isFinishedStatus(task.status) && !isZzProject(task.projects?.name));
    state.assignments = assignRes.data || [];
    state.talent = (talentRes.data || []).filter(person => !isZzCrew(person.name));
    state.trades = tradeRes.data || [];

    renderMetrics();
    renderGantt();
    renderMatrix();
    renderHotList();
}

function renderMetrics() {
    document.getElementById('metric-active-projects').textContent = state.projects.length;
    
    const todayStr = dayjs().format('YYYY-MM-DD');
    const tasksDue = state.tasks.filter(t => t.end_date === todayStr).length;
    document.getElementById('metric-tasks-today').textContent = tasksDue;

    // Today's load. Before this fix, each daily assignment counted the task's *entire*
    // estimated_hours (e.g. 80h for one person-day) and ignored assignment.hours, so the % was
    // wildly inflated. Now it matches shop.html / mobile: explicit hours, else the task estimate
    // capped at one 8h day, against each person's daily capacity (hours_per_week / 5).
    const crewIds = new Set(state.talent.map(person => String(person.id)));
    const totalCapacity = state.talent.reduce((sum, t) => sum + ((Number(t.hours_per_week) || 40) / 5), 0);
    let assignedHours = 0;
    state.assignments.forEach(a => {
        if (!crewIds.has(String(a.talent_id))) return;
        if (isZzProject(a.project_tasks?.projects?.name)) return;
        assignedHours += assignmentHours(a);
    });
    const loadPct = totalCapacity > 0 ? Math.round((assignedHours / totalCapacity) * 100) : 0;
    document.getElementById('metric-shop-load').textContent = `${loadPct}%`;
}

// --- GANTT RENDERER ---
function renderGantt() {
    const sidebar = document.getElementById('gantt-sidebar-content');
    const header = document.getElementById('gantt-header');
    const body = document.getElementById('gantt-body');
    
    if(!sidebar || !header || !body) return;

    sidebar.innerHTML = '';
    header.innerHTML = '';
    body.innerHTML = '';

    const daysToShow = 21; 
    const containerWidth = body.parentElement.clientWidth;
    const dayWidth = containerWidth / daysToShow;
    const start = dayjs().subtract(2, 'day'); 

    // Header Grid
    for(let i=0; i<daysToShow; i++) {
        const d = start.add(i, 'day');
        const col = document.createElement('div');
        col.style.width = `${dayWidth}px`;
        col.style.borderRight = '1px solid rgba(255,255,255,0.05)';
        col.style.display = 'flex'; col.style.flexDirection = 'column'; col.style.alignItems = 'center'; col.style.justifyContent = 'center';
        col.innerHTML = `<span style="color:#666; font-size:0.7rem;">${d.format('dd')}</span><span style="color:#aaa; font-weight:bold; font-size:0.9rem;">${d.format('D')}</span>`;
        if(d.day() === 0 || d.day() === 6) col.style.background = 'rgba(255,255,255,0.02)';
        if(d.isSame(dayjs(), 'day')) col.style.background = 'rgba(179, 140, 98, 0.15)'; 
        header.appendChild(col);
    }

    const windowEnd = start.add(daysToShow, 'day');
    const ranked = [...state.projects].sort((a, b) => {
        if (!a.end_date && !b.end_date) return String(a.name).localeCompare(String(b.name));
        if (!a.end_date) return 1;
        if (!b.end_date) return -1;
        return dayjs(a.end_date).diff(dayjs(b.end_date));
    }).map(proj => {
        const pTasks = state.tasks.filter(task => String(task.project_id) === String(proj.id) &&
            dayjs(task.end_date).isAfter(start) &&
            dayjs(task.start_date).isBefore(windowEnd)
        );
        const lanes = packTasks(pTasks);
        return { proj, pTasks, laneCount: Math.max(1, lanes.length) };
    });

    const available = ganttAvailableHeight(body);
    if (available < 80) {
        if (!renderGantt.waiting) {
            renderGantt.waiting = true;
            requestAnimationFrame(() => { renderGantt.waiting = false; renderGantt(); });
        }
        return;
    }

    const naturalBar = 22;
    const naturalGap = 4;
    const naturalPad = 6;
    const naturalRow = (lanes) => naturalPad * 2 + lanes * naturalBar + Math.max(0, lanes - 1) * naturalGap;
    const minRow = 26;
    let visibleProjects = ranked.slice();
    const minTotal = (list) => list.reduce((sum, item) => sum + Math.max(minRow, item.laneCount * 14), 0);
    while (visibleProjects.length > 1 && minTotal(visibleProjects) > available) {
        const last = visibleProjects[visibleProjects.length - 1];
        const huttonAtEnd = String(last.proj.name) === 'Hutton Headquarters' && visibleProjects.length > 1;
        if (huttonAtEnd) visibleProjects.splice(visibleProjects.length - 2, 1);
        else visibleProjects.pop();
    }
    const naturalTotal = visibleProjects.reduce((sum, item) => sum + naturalRow(item.laneCount), 0);
    const scale = naturalTotal > available ? available / naturalTotal : 1;

    const rowHeights = visibleProjects.map(item => Math.max(minRow, Math.floor(naturalRow(item.laneCount) * scale)));
    let slack = available - rowHeights.reduce((sum, height) => sum + height, 0);
    for (let i = rowHeights.length - 1; i >= 0 && slack < 0; i--) {
        const cut = Math.min(rowHeights[i] - minRow, -slack);
        rowHeights[i] -= cut;
        slack += cut;
    }

    let currentY = 0;
    visibleProjects.forEach((item, index) => {
        const { proj, pTasks, laneCount } = item;
        const rowHeight = rowHeights[index];
        const pad = Math.max(3, Math.round(naturalPad * scale));
        const gap = Math.max(2, Math.round(naturalGap * scale));
        const barHeight = Math.max(10, Math.floor((rowHeight - pad * 2 - gap * (laneCount - 1)) / laneCount));

        const sbRow = document.createElement('div');
        sbRow.className = 'tv-row';
        sbRow.style.height = `${rowHeight}px`;
        const statusColor = proj.status === 'In Progress' ? 'var(--primary-blue)' : '#888';
        const nameSize = rowHeight < 40 ? '0.85rem' : '1.1rem';
        sbRow.innerHTML = `<div class="tv-row-header" style="font-size:${nameSize}">${proj.name}</div><div class="tv-row-sub" style="color:${statusColor}">${proj.status}</div>`;
        sidebar.appendChild(sbRow);

        // Timeline Row
        const tlRow = document.createElement('div');
        tlRow.style.position = 'absolute';
        tlRow.style.top = `${currentY}px`; 
        tlRow.style.left = 0; tlRow.style.width = '100%'; tlRow.style.height = `${rowHeight}px`;
        tlRow.style.borderBottom = '1px solid rgba(255,255,255,0.05)';
        
        // Grid BG
        const gridBg = document.createElement('div');
        gridBg.style.display = 'flex'; gridBg.style.height = '100%';
        for(let i=0; i<daysToShow; i++) {
            const d = start.add(i, 'day');
            const cell = document.createElement('div');
            cell.style.flex = 1; cell.style.borderRight = '1px solid rgba(255,255,255,0.05)';
            if(d.day() === 0 || d.day() === 6) cell.style.background = 'rgba(255,255,255,0.02)';
            if(d.isSame(dayjs(), 'day')) cell.style.background = 'rgba(179, 140, 98, 0.1)'; 
            gridBg.appendChild(cell);
        }
        tlRow.appendChild(gridBg);

        // Bars
        pTasks.forEach(task => {
            const tStart = dayjs(task.start_date);
            const tEnd = dayjs(task.end_date);
            const diff = tStart.diff(start, 'day');
            const dur = tEnd.diff(tStart, 'day') + 1;
            
            const bar = document.createElement('div');
            bar.className = 'gantt-task-bar'; 
            bar.style.position = 'absolute';
            
            const topOffset = pad + (task.laneIndex * (barHeight + gap));
            bar.style.top = `${topOffset}px`;
            bar.style.left = `${Math.max(0, diff * dayWidth)}px`;
            bar.style.width = `${Math.max(10, (dur * dayWidth) - 10)}px`;
            bar.style.height = `${barHeight}px`;
            bar.style.backgroundColor = TRADE_COLORS[task.trade_id] || '#555';
            bar.style.zIndex = 5;
            bar.style.fontSize = barHeight < 16 ? '0.62rem' : '0.75rem';
            bar.style.padding = '0 4px';

            const percent = task.estimated_hours ? (task.actual_hours / task.estimated_hours) : 0;
            const burnColor = percent > 1 ? '#ff4444' : 'rgba(255,255,255,0.8)';
            const burnWidth = Math.min(percent * 100, 100);

            bar.innerHTML = `
                <div class="burn-line" style="width:${burnWidth}%; background:${burnColor}; box-shadow:0 0 5px ${burnColor};"></div>
                <span class="gantt-task-info" style="padding-left:8px;">${task.name}</span>
            `;
            tlRow.appendChild(bar);
        });

        // Finish Line
        if(proj.end_date) {
            const finishDate = dayjs(proj.end_date);
            const diff = finishDate.diff(start, 'day');
            if(diff >= 0 && diff < daysToShow) {
                const line = document.createElement('div');
                line.className = 'gantt-finish-line'; 
                line.style.left = `${diff * dayWidth}px`;
                line.innerHTML = '<div class="gantt-finish-flag"><i class="fas fa-flag-checkered"></i></div>';
                tlRow.appendChild(line);
            }
        }

        body.appendChild(tlRow);
        currentY += rowHeight; 
    });
}

function packTasks(tasks) {
    const sorted = [...tasks].sort((a,b) => dayjs(a.start_date).diff(dayjs(b.start_date)));
    const lanes = []; 
    sorted.forEach(task => {
        let placed = false;
        for(let i=0; i<lanes.length; i++) {
            if (!dayjs(lanes[i]).isAfter(dayjs(task.start_date), 'day')) {
                task.laneIndex = i;
                lanes[i] = task.end_date;
                placed = true;
                break;
            }
        }
        if(!placed) {
            task.laneIndex = lanes.length;
            lanes.push(task.end_date);
        }
    });
    return lanes; 
}

// --- RENDER MATRIX (12 HOUR SHIFT) ---
function renderMatrix() {
    const list = document.getElementById('tv-matrix-list');
    const headerRow = document.getElementById('matrix-time-header');
    
    if(!list || !headerRow) return;
    
    // 1. Render Header (6am - 6pm)
    const hours = [6,7,8,9,10,11,12,1,2,3,4,5];
    headerRow.innerHTML = hours.map(h => 
        `<div class="matrix-header-cell">${h}${h>=6 && h!=12 ? 'am':'pm'}</div>`
    ).join('');

    // 2. Render Rows
    list.innerHTML = '';
    state.talent.forEach(person => {
        const assignments = state.assignments.filter(a => String(a.talent_id) === String(person.id));
        const row = document.createElement('div');
        row.className = 'matrix-row';
        
        let timelineHtml = `
            <div class="matrix-timeline-container">
                <div class="timeline-grid">
                    ${[...Array(12)].map(() => `<div class="time-col"></div>`).join('')}
                </div>
        `;

        const todaysWork = assignments.filter(a => !isZzProject(a.project_tasks?.projects?.name));
        if (todaysWork.length > 0) {
            const shiftStart = 6;
            const shiftHours = 12;
            const shiftEnd = shiftStart + shiftHours;
            let currentHour = 7;

            todaysWork.forEach(a => {
                if (currentHour >= shiftEnd) return;
                const t = a.project_tasks;
                let taskHours = Math.min(assignmentHours(a), 12, shiftEnd - currentHour);
                if (taskHours <= 0) return;
                const tradeColor = TRADE_COLORS[t.trade_id] || '#555';

                const widthPct = (taskHours / shiftHours) * 100;
                const leftPct = ((currentHour - shiftStart) / shiftHours) * 100;
                
                // DYNAMIC TEXT & FONT
                let displayText = `${t.projects?.name} - ${t.name}`;
                let fontSize = '0.75rem';
                
                if (taskHours <= 1.5) {
                    displayText = t.name; // Short name for 1hr block
                    fontSize = '0.6rem';
                } else if (taskHours <= 3) {
                    displayText = t.name;
                    fontSize = '0.65rem';
                } else if (taskHours < 5) {
                    fontSize = '0.7rem';
                }

                timelineHtml += `
                    <div class="shift-block" style="left:${leftPct}%; width:${widthPct}%; background:${tradeColor}; font-size:${fontSize};" title="${t.projects?.name} - ${t.name}">
                        ${displayText}
                    </div>
                `;
                
                currentHour += taskHours;
            });
        } else {
            timelineHtml += `<div style="padding-left:10px; color:#555; z-index:2; font-style:italic; font-size:0.8rem; display:flex; align-items:center; height:100%;">Available</div>`;
        }

        timelineHtml += `</div>`; // Close container

        row.innerHTML = `
            <div class="matrix-user-col">
                <div class="matrix-avatar">${person.name.substring(0,2).toUpperCase()}</div>
                <div class="matrix-name">${person.name}</div>
            </div>
            ${timelineHtml}
        `;
        list.appendChild(row);
    });
}

function renderHotList() {
    const container = document.getElementById('hot-list-content');
    if(!container) return;
    const today = dayjs().startOf('day');
    const oldest = today.subtract(30, 'day');
    const hotTasks = state.tasks.filter(t => {
        if (isFinishedStatus(t.status) || isZzProject(t.projects?.name)) return false;
        const end = dayjs(t.end_date);
        if (!end.isValid()) return false;
        return !end.isBefore(oldest, 'day') && !end.isAfter(today, 'day');
    }).sort((a,b) => dayjs(a.end_date).diff(dayjs(b.end_date)));

    if(hotTasks.length === 0) {
        container.innerHTML = '<span style="color:#4CAF50;"><i class="fas fa-check-circle"></i> ALL SYSTEMS GO. NO OVERDUE ITEMS.</span>';
    } else {
        const items = hotTasks.map(t => {
            const isOverdue = dayjs(t.end_date).isBefore(today, 'day');
            const color = isOverdue ? '#ff5252' : '#ffb74d';
            return `<span style="margin-right:40px;"><i class="fas fa-exclamation-triangle" style="color:${color}"></i> ${t.projects?.name}: ${t.name} (${t.end_date})</span>`;
        }).join('');
        container.innerHTML = `<marquee scrollamount="5">${items}</marquee>`;
    }
}

function ganttAvailableHeight(body) {
    if (body.clientHeight > 80) return body.clientHeight;
    const wrapper = body.closest('.tv-gantt-wrapper');
    const title = wrapper?.querySelector('.section-title');
    const header = document.getElementById('gantt-header');
    return Math.max(0, (wrapper?.clientHeight || 0) - (title?.offsetHeight || 0) - (header?.offsetHeight || 40));
}

window.addEventListener('resize', () => {
    clearTimeout(window.__shopTvResize);
    window.__shopTvResize = setTimeout(() => renderGantt(), 150);
});

function startAutoScroll() {
    const scroller = document.getElementById('tv-matrix-scroller');
    const list = document.getElementById('tv-matrix-list');
    if(!scroller || !list) return;

    let scrollPos = 0;
    let direction = 1; 
    let pause = 0;

    setInterval(() => {
        if(list.clientHeight <= scroller.clientHeight) return; 
        if(pause > 0) { pause--; return; }

        scrollPos += (0.5 * direction);
        scroller.scrollTop = scrollPos;

        if (scrollPos >= (list.clientHeight - scroller.clientHeight)) {
            direction = -1;
            pause = 200; 
        }
        if (scrollPos <= 0) {
            direction = 1;
            pause = 200; 
        }
    }, 16); 
}
