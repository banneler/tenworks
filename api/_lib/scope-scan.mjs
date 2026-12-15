import { env, geminiUrl } from './env.mjs';
import { noteContentHash } from './note-hash.mjs';
import { readGeminiText } from './gemini-result.mjs';
import {
    baselineHasText,
    noteNeedsRescan,
    rateLimitAllows,
    scopeScanPrompt,
    shouldStoreScopeFlag,
    validateScopeScan,
} from '../../js/scope-flags.js';

const HOUR_MS = 60 * 60 * 1000;

async function recordScan(admin, row) {
    const { error } = await admin.from('scope_note_scans').upsert(row, { onConflict: 'note_id' });
    if (error) throw error;
}

export async function scanStoredNote(admin, { note, baseline, allowModel = true, userId = null, enforceRateLimit = false }) {
    const contentHash = noteContentHash(note.content);
    const noteId = String(note.id);
    const { data: previous } = await admin
        .from('scope_note_scans')
        .select('note_id, content_hash, outcome, verdict')
        .eq('note_id', noteId)
        .maybeSingle();
    if (!noteNeedsRescan(previous, contentHash)) return { skipped: 'unchanged' };
    if (!baselineHasText(baseline)) {
        await recordScan(admin, {
            note_id: noteId,
            project_id: note.project_id,
            content_hash: contentHash,
            scanned_at: new Date().toISOString(),
            verdict: null,
            confidence: null,
            outcome: 'skipped_no_baseline',
        });
        return { skipped: 'no_baseline' };
    }
    if (!allowModel || !env('GEMINI_API_KEY')) return { skipped: 'no_model' };
    if (enforceRateLimit) {
        if (!userId) return { limited: true };
        const since = new Date(Date.now() - HOUR_MS).toISOString();
        const { count, error: countError } = await admin
            .from('scope_scan_attempts')
            .select('id', { count: 'exact', head: true })
            .eq('user_id', userId)
            .gte('attempted_at', since);
        if (countError) throw countError;
        if (!rateLimitAllows(count || 0)) return { limited: true };
        const { error: attemptError } = await admin.from('scope_scan_attempts').insert({ user_id: userId });
        if (attemptError) throw attemptError;
    }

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
    if (!parsed.ok) {
        await recordScan(admin, {
            note_id: noteId,
            project_id: note.project_id,
            content_hash: contentHash,
            scanned_at: new Date().toISOString(),
            verdict: null,
            confidence: null,
            outcome: 'invalid_json',
        });
        return { skipped: 'invalid_json', error: parsed.error };
    }
    await recordScan(admin, {
        note_id: noteId,
        project_id: note.project_id,
        content_hash: contentHash,
        scanned_at: new Date().toISOString(),
        verdict: parsed.value.verdict,
        confidence: parsed.value.confidence,
        outcome: 'ok',
    });
    if (!shouldStoreScopeFlag(parsed.value)) return { stored: false, verdict: parsed.value.verdict };
    const { data, error } = await admin.from('scope_flags').insert({
        project_id: note.project_id,
        source_type: 'note',
        source_id: noteId,
        verdict: parsed.value.verdict,
        confidence: parsed.value.confidence,
        evidence: parsed.value.evidence,
        reason: parsed.value.reason,
        suggested_action: parsed.value.suggested_action,
        status: 'open',
    }).select('id, project_id, source_type, source_id, verdict, reason, status, change_order_id').single();
    if (error) {
        if (/duplicate|unique/i.test(error.message || '')) return { stored: false, skipped: 'already_flagged', verdict: parsed.value.verdict };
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
    let stored = 0;
    for (const note of notes || []) {
        const { data: baseline } = await admin
            .from('project_scope_baselines')
            .select('scope_text, exclusions_text, deliverables_text')
            .eq('project_id', note.project_id)
            .maybeSingle();
        const result = await scanStoredNote(admin, { note, baseline, allowModel: true });
        if (result.stored) stored += 1;
    }
    return stored;
}
