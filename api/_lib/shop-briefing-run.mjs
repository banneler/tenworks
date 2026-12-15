import { env, geminiUrl } from './env.mjs';
import { readGeminiText } from './gemini-result.mjs';
import {
    fallbackSummary,
    findShopIssues,
    planInsightWrites,
    shopBriefingPrompt,
    shopRunDate,
    summaryFromModel,
} from '../../js/shop-insights.js';
import { scopeFlagFindings } from '../../js/scope-flags.js';
import { scanRecentUnseenNotes } from './scope-scan.mjs';

const PAGE = 1000;

async function loadAll(admin, table, columns) {
    const rows = [];
    for (let from = 0; from < 5000; from += PAGE) {
        const { data, error } = await admin.from(table).select(columns).range(from, from + PAGE - 1);
        if (error) throw error;
        rows.push(...(data || []));
        if (!data || data.length < PAGE) break;
    }
    return rows;
}

export async function collectShopFacts(admin) {
    const [projects, tasks, assignments, talent, availability, bom, dateChanges, changeOrders, timeRequests] = await Promise.all([
        loadAll(admin, 'projects', 'id, name, status, end_date, material_budget, actual_material_spend'),
        loadAll(admin, 'project_tasks', 'id, project_id, name, start_date, end_date, status, trade_id, estimated_hours, actual_hours, dependency_task_id'),
        loadAll(admin, 'task_assignments', 'id, task_id, talent_id, assigned_date, hours'),
        loadAll(admin, 'shop_talent', 'id, name, hours_per_week, active'),
        loadAll(admin, 'talent_availability', 'talent_id, date, status'),
        loadAll(admin, 'project_bom', 'id, project_id, qty_required, qty_allocated, status'),
        loadAll(admin, 'project_date_changes', 'id, project_id, cause, change_order_id, field_changed, created_at'),
        loadAll(admin, 'project_change_orders', 'id, project_id, status, created_at'),
        loadAll(admin, 'time_extension_requests', 'id, project_id, status, created_at'),
    ]);
    return {
        projects,
        tasks,
        assignments,
        talent: talent.filter((person) => person.active !== false),
        availability,
        bom,
        dateChanges,
        changeOrders,
        timeRequests,
    };
}

async function summarize(admin, findings) {
    const key = env('GEMINI_API_KEY');
    if (!key) return { summary: fallbackSummary(findings), source: 'rules' };
    const { data: config } = await admin
        .from('ai_configs')
        .select('persona, voice, custom_instructions')
        .eq('function_id', 'shop-briefing')
        .is('user_id', null)
        .limit(1)
        .maybeSingle();
    const prompt = shopBriefingPrompt({
        persona: config?.persona,
        voice: config?.voice,
        instructions: config?.custom_instructions,
        findings,
    });
    try {
        const response = await fetch(geminiUrl(key), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: { responseMimeType: 'application/json' },
            }),
        });
        const read = await readGeminiText(response);
        const summary = read.ok ? summaryFromModel(read.text) : '';
        if (!summary) return { summary: fallbackSummary(findings), source: 'rules' };
        return { summary, source: 'gemini' };
    } catch {
        return { summary: fallbackSummary(findings), source: 'rules' };
    }
}

export async function runShopBriefing(admin, { today = shopRunDate() } = {}) {
    const facts = await collectShopFacts(admin);
    const findings = findShopIssues({ ...facts, today });
    try {
        await scanRecentUnseenNotes(admin);
        const { data: flags } = await admin
            .from('scope_flags')
            .select('id, project_id, source_type, source_id, verdict, reason, status, change_order_id')
            .eq('status', 'open');
        findings.push(...scopeFlagFindings(flags || []));
    } catch {
        // Scope tables may not be applied yet. The rest of the briefing still runs.
    }
    const { summary, source } = await summarize(admin, findings);
    findings.push({
        project_id: null,
        kind: 'summary',
        severity: 'low',
        title: 'Shop briefing',
        detail: summary,
        evidence: { source },
        change_order_id: null,
        dedupe_key: `summary:${today}`,
    });

    const { data: existing, error: existingError } = await admin
        .from('shop_insights')
        .select('id, dedupe_key, title, detail, severity, evidence, status, kind');
    if (existingError) throw existingError;
    const plan = planInsightWrites(existing || [], findings, today);

    if (plan.inserts.length) {
        const { error } = await admin.from('shop_insights').insert(plan.inserts.map((row) => ({
            run_date: row.run_date,
            project_id: row.project_id,
            kind: row.kind,
            severity: row.severity,
            title: row.title,
            detail: row.detail,
            evidence: row.evidence,
            status: 'open',
            change_order_id: row.change_order_id,
            dedupe_key: row.dedupe_key,
        })));
        if (error) throw error;
    }
    for (const row of plan.updates) {
        const { error } = await admin.from('shop_insights').update({
            title: row.title,
            detail: row.detail,
            severity: row.severity,
            evidence: row.evidence,
            status: row.status,
            generated_at: row.generated_at,
            run_date: row.run_date,
        }).eq('id', row.id);
        if (error) throw error;
    }

    return {
        summary,
        source,
        run_date: today,
        open_count: findings.filter((row) => row.kind !== 'summary').length,
        inserted: plan.inserts.length,
        updated: plan.updates.length,
    };
}
