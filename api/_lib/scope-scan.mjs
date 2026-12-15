import { env, geminiUrl } from './env.mjs';
import { readGeminiText } from './gemini-result.mjs';
import {
    baselineHasText,
    notesNeedingScan,
    scopeScanPrompt,
    shouldStoreScopeFlag,
    validateScopeScan,
} from '../../js/scope-flags.js';

const scanBuckets = new Map();

export function noteScanBuckets() {
    return scanBuckets;
}

export async function scanStoredNote(admin, { note, baseline, allowModel = true }) {
    if (!baselineHasText(baseline)) return { skipped: 'no_baseline' };
    const { data: existing } = await admin
        .from('scope_flags')
        .select('id, status, verdict')
        .eq('source_type', 'note')
        .eq('source_id', String(note.id))
        .maybeSingle();
    if (existing) return { skipped: 'already_scanned', flag: existing };
    if (!allowModel || !env('GEMINI_API_KEY')) return { skipped: 'no_model' };

    const response = await fetch(geminiUrl(env('GEMINI_API_KEY')), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            contents: [{ parts: [{ text: scopeScanPrompt(note.content, baseline) }] }],
            generationConfig: { responseMimeType: 'application/json' },
        }),
    });
    const read = await readGeminiText(response);
    if (!read.ok) return { skipped: 'unavailable' };
    const parsed = validateScopeScan(read.text);
    if (!parsed.ok) return { skipped: 'invalid_json', error: parsed.error };
    if (!shouldStoreScopeFlag(parsed.value)) return { skipped: 'in_scope', verdict: parsed.value.verdict };
    const { data, error } = await admin.from('scope_flags').insert({
        project_id: note.project_id,
        source_type: 'note',
        source_id: String(note.id),
        verdict: parsed.value.verdict,
        confidence: parsed.value.confidence,
        evidence: parsed.value.evidence,
        reason: parsed.value.reason,
        suggested_action: parsed.value.suggested_action,
        status: 'open',
    }).select('id, project_id, source_type, source_id, verdict, reason, status, change_order_id').single();
    if (error) {
        if (/duplicate|unique/i.test(error.message || '')) return { skipped: 'already_scanned' };
        throw error;
    }
    return { stored: true, flag: data };
}

export async function scanRecentUnseenNotes(admin) {
    const { data: lastRun } = await admin
        .from('shop_insights')
        .select('generated_at')
        .eq('kind', 'summary')
        .order('generated_at', { ascending: false })
        .limit(1)
        .maybeSingle();
    const since = lastRun?.generated_at || new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: notes, error } = await admin
        .from('project_notes')
        .select('id, project_id, content, created_at')
        .gt('created_at', since)
        .order('created_at', { ascending: true })
        .limit(20);
    if (error) throw error;
    const ids = (notes || []).map((note) => String(note.id));
    const { data: scanned } = ids.length
        ? await admin.from('scope_flags').select('source_id').eq('source_type', 'note').in('source_id', ids)
        : { data: [] };
    const pending = notesNeedingScan(notes || [], (scanned || []).map((row) => row.source_id), since);
    let stored = 0;
    for (const note of pending) {
        const { data: baseline } = await admin
            .from('project_scope_baselines')
            .select('scope_text, exclusions_text, deliverables_text')
            .eq('project_id', note.project_id)
            .maybeSingle();
        if (!baselineHasText(baseline)) continue;
        const result = await scanStoredNote(admin, { note, baseline, allowModel: true });
        if (result.stored) stored += 1;
    }
    return stored;
}
