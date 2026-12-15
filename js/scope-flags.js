const VERDICTS = new Set(['yes', 'no', 'unclear']);

function lines(value) {
    return String(value || '').replace(/\r\n/g, '\n').trim();
}

export function scopeTextsFromProposal(content) {
    const finishes = content?.scope_finishes || {};
    const materials = (Array.isArray(finishes.materials) ? finishes.materials : [])
        .map((row) => [row?.name, row?.finish].filter(Boolean).join(' — '))
        .filter(Boolean);
    const deliverables = (Array.isArray(content?.deliverables) ? content.deliverables : [])
        .map((row) => {
            if (typeof row === 'string') return row.trim();
            return [row?.item, row?.description, row?.qty ? `qty ${row.qty}` : ''].filter(Boolean).join(' — ');
        })
        .filter(Boolean);
    const exclusions = (Array.isArray(content?.exclusions) ? content.exclusions : [])
        .map((row) => String(row || '').trim())
        .filter(Boolean);
    return {
        scope_text: [lines(finishes.narrative), ...materials].filter(Boolean).join('\n'),
        exclusions_text: exclusions.join('\n'),
        deliverables_text: deliverables.join('\n'),
    };
}

export function buildScopeBaseline({ projectId, proposalContent, description, dealNotes, userId }) {
    const fromProposal = scopeTextsFromProposal(proposalContent);
    const hasProposal = [fromProposal.scope_text, fromProposal.exclusions_text, fromProposal.deliverables_text]
        .some((text) => text.trim());
    if (hasProposal) {
        return {
            project_id: projectId,
            source: 'proposal',
            ...fromProposal,
            captured_by: userId || null,
            locked: false,
        };
    }
    const dealText = lines(dealNotes);
    if (dealText) {
        return {
            project_id: projectId,
            source: 'deal_notes',
            scope_text: dealText,
            exclusions_text: '',
            deliverables_text: '',
            captured_by: userId || null,
            locked: false,
        };
    }
    const descriptionText = lines(description);
    if (!descriptionText) return null;
    return {
        project_id: projectId,
        source: 'description',
        scope_text: descriptionText,
        exclusions_text: '',
        deliverables_text: '',
        captured_by: userId || null,
        locked: false,
    };
}

export function baselineHasText(baseline) {
    if (!baseline) return false;
    return [baseline.scope_text, baseline.exclusions_text, baseline.deliverables_text].some((text) => lines(text));
}

export function validateScopeScan(input) {
    let data = input;
    if (typeof input === 'string') {
        try { data = JSON.parse(input); } catch { return { ok: false, error: 'invalid json' }; }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, error: 'invalid json' };
    if (typeof data.in_scope !== 'string' || !VERDICTS.has(data.in_scope)) return { ok: false, error: 'verdict' };
    if (typeof data.confidence !== 'number' || !Number.isFinite(data.confidence) || data.confidence < 0 || data.confidence > 1) {
        return { ok: false, error: 'confidence' };
    }
    if (typeof data.quoted_evidence !== 'string') return { ok: false, error: 'evidence' };
    if (typeof data.reason !== 'string' || !data.reason.trim()) return { ok: false, error: 'reason' };
    if (typeof data.suggested_action !== 'string') return { ok: false, error: 'action' };
    const verdict = data.in_scope;
    const confidence = data.confidence;
    return {
        ok: true,
        value: {
            verdict,
            confidence,
            evidence: data.quoted_evidence.trim(),
            reason: data.reason.trim(),
            suggested_action: data.suggested_action.trim(),
        },
    };
}

export function shouldStoreScopeFlag(value) {
    if (!value) return false;
    if (value.verdict !== 'no' && value.verdict !== 'unclear') return false;
    return Number(value.confidence) >= 0.5;
}

export function scopeFlagKey(sourceType, sourceId) {
    return `${sourceType}:${sourceId}`;
}

export function alreadyScanned(flags, sourceType, sourceId) {
    const key = scopeFlagKey(sourceType, sourceId);
    return (flags || []).some((row) => scopeFlagKey(row.source_type, row.source_id) === key);
}

export function notesNeedingScan(notes, scannedSourceIds, sinceIso) {
    const seen = new Set((scannedSourceIds || []).map((id) => String(id)));
    const since = sinceIso ? Date.parse(sinceIso) : null;
    return (notes || []).filter((note) => {
        if (seen.has(String(note.id))) return false;
        if (since != null && Number.isFinite(since) && Date.parse(note.created_at) <= since) return false;
        return true;
    });
}

export function rateLimitAllows(attemptCount, limit = 20) {
    return Number(attemptCount) < limit;
}

export function noteNeedsRescan(previous, contentHash, { hasBaseline = false } = {}) {
    if (!previous) return true;
    if (previous.content_hash !== contentHash) return true;
    return previous.outcome === 'skipped_no_baseline' && hasBaseline === true;
}

export function scopeScanPrompt(note, baseline) {
    return [
        'You compare one project note to the locked scope baseline for a TenWorks fabrication job.',
        'Decide whether the note asks for work inside that baseline.',
        'in_scope is yes, no, or unclear.',
        'quoted_evidence must be a short quote copied from the note. Do not invent a quote.',
        'confidence is a number from 0 to 1.',
        'Do not draft a change order. suggested_action is one sentence for a person to review.',
        '',
        `Scope:\n${baseline?.scope_text || '(none)'}`,
        `Exclusions:\n${baseline?.exclusions_text || '(none)'}`,
        `Deliverables:\n${baseline?.deliverables_text || '(none)'}`,
        '',
        `Note:\n${note || ''}`,
        '',
        'Return JSON only: {"in_scope":"yes|no|unclear","confidence":0,"quoted_evidence":"","reason":"","suggested_action":""}',
    ].join('\n');
}

export function scopeFlagFindings(flags) {
    return (flags || []).filter((flag) => flag.status === 'open').map((flag) => ({
        project_id: flag.project_id,
        kind: 'scope_flag',
        severity: flag.verdict === 'no' ? 'high' : 'med',
        title: 'Possible scope change',
        detail: flag.reason || 'A note may be outside the baseline.',
        evidence: {
            scope_flag_id: flag.id,
            source_type: flag.source_type,
            source_id: flag.source_id,
            verdict: flag.verdict,
        },
        change_order_id: flag.change_order_id || null,
        dedupe_key: `scope_flag:${flag.id}`,
    }));
}
