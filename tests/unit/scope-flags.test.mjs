import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { noteContentHash } from '../../api/_lib/note-hash.mjs';
import {
    alreadyScanned,
    buildScopeBaseline,
    noteNeedsRescan,
    notesNeedingScan,
    rateLimitAllows,
    scopeFlagFindings,
    shouldStoreScopeFlag,
    validateScopeScan,
} from '../../js/scope-flags.js';

const migration = readFileSync(new URL('../../supabase/migrations/20261216020000_scope_baselines_and_flags.sql', import.meta.url), 'utf8');
const launch = readFileSync(new URL('../../js/project_launch_shared.js', import.meta.url), 'utf8');

describe('scope scan json', () => {
    it('accepts a strict scan and rejects a bad verdict or confidence', () => {
        const good = validateScopeScan({
            in_scope: 'no',
            confidence: 0.8,
            quoted_evidence: 'add a glass rail',
            reason: 'Glass is not in the baseline.',
            suggested_action: 'Review with the client.',
        });
        assert.equal(good.ok, true);
        assert.equal(good.value.verdict, 'no');
        assert.equal(validateScopeScan('{"in_scope":"maybe"}').ok, false);
        assert.equal(validateScopeScan({
            in_scope: 'unclear',
            confidence: 1.2,
            quoted_evidence: 'x',
            reason: 'why',
            suggested_action: 'look',
        }).error, 'confidence');
        assert.equal(validateScopeScan('not json').error, 'invalid json');
        assert.equal(validateScopeScan({
            in_scope: 'no',
            confidence: '0.8',
            quoted_evidence: 'add a glass rail',
            reason: 'Glass is not in the baseline.',
            suggested_action: 'Review with the client.',
        }).error, 'confidence');
        assert.equal(validateScopeScan({
            in_scope: 'NO',
            confidence: 0.8,
            quoted_evidence: 'add a glass rail',
            reason: 'Glass is not in the baseline.',
            suggested_action: 'Review with the client.',
        }).error, 'verdict');
        assert.equal(validateScopeScan({
            in_scope: 'no',
            confidence: 0.8,
            quoted_evidence: 12,
            reason: 'Glass is not in the baseline.',
            suggested_action: 'Review with the client.',
        }).error, 'evidence');
    });

    it('stores no and unclear only at confidence 0.5 or higher', () => {
        assert.equal(shouldStoreScopeFlag({ verdict: 'no', confidence: 0.5 }), true);
        assert.equal(shouldStoreScopeFlag({ verdict: 'unclear', confidence: 0.49 }), false);
        assert.equal(shouldStoreScopeFlag({ verdict: 'yes', confidence: 0.99 }), false);
        assert.equal(shouldStoreScopeFlag({ verdict: 'no', confidence: 0.49 }), false);
    });
});

describe('scope flag dedupe', () => {
    it('skips a note that already has a flag and notes from before the last run', () => {
        const flags = [{ source_type: 'note', source_id: '9' }];
        assert.equal(alreadyScanned(flags, 'note', 9), true);
        assert.equal(alreadyScanned(flags, 'email', 9), false);
        const notes = [
            { id: 9, created_at: '2026-12-15T18:00:00Z' },
            { id: 10, created_at: '2026-12-15T12:00:00Z' },
            { id: 11, created_at: '2026-12-15T18:30:00Z' },
        ];
        const pending = notesNeedingScan(notes, ['9'], '2026-12-15T15:00:00Z');
        assert.deepEqual(pending.map((note) => note.id), [11]);
    });

    it('turns an open flag into one shop insight', () => {
        const rows = scopeFlagFindings([
            { id: 'f1', project_id: 4, source_type: 'note', source_id: '3', verdict: 'no', reason: 'New metal', status: 'open' },
            { id: 'f2', project_id: 4, verdict: 'unclear', status: 'dismissed' },
        ]);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].kind, 'scope_flag');
        assert.equal(rows[0].dedupe_key, 'scope_flag:f1');
        assert.equal(rows[0].severity, 'high');
    });
});

describe('note scan memory', () => {
    it('rescans only when the note text changes', () => {
        const first = noteContentHash('add a glass rail');
        const same = noteContentHash('add a glass rail');
        const changed = noteContentHash('add a glass rail and a canopy');
        assert.equal(first, same);
        assert.notEqual(first, changed);
        assert.equal(noteNeedsRescan(null, first), true);
        assert.equal(noteNeedsRescan({ content_hash: first, outcome: 'ok' }, same), false);
        assert.equal(noteNeedsRescan({ content_hash: first, outcome: 'ok' }, same, { hasBaseline: true }), false);
        assert.equal(noteNeedsRescan({ content_hash: first, outcome: 'invalid_json' }, same), false);
        assert.equal(noteNeedsRescan({ content_hash: first, outcome: 'skipped_no_baseline' }, same), false);
        assert.equal(noteNeedsRescan({ content_hash: first, outcome: 'skipped_no_baseline' }, same, { hasBaseline: true }), true);
        assert.equal(noteNeedsRescan({ content_hash: first, outcome: 'skipped_no_baseline' }, changed), true);
    });

    it('allows fewer than 20 scans in the rolling hour', () => {
        assert.equal(rateLimitAllows(0), true);
        assert.equal(rateLimitAllows(19), true);
        assert.equal(rateLimitAllows(20), false);
    });
});

describe('scope baseline capture', () => {
    it('prefers the proposal and falls back to the description', () => {
        const fromProposal = buildScopeBaseline({
            projectId: 3,
            proposalContent: {
                scope_finishes: { narrative: 'Steel stair', materials: [{ name: 'Rail', finish: 'powder' }] },
                exclusions: ['Permits'],
                deliverables: [{ item: 'Shop drawings', qty: 1 }],
            },
            description: 'Ignore me',
            userId: 'abc',
        });
        assert.equal(fromProposal.source, 'proposal');
        assert.match(fromProposal.scope_text, /Steel stair/);
        assert.match(fromProposal.scope_text, /Rail — powder/);
        assert.equal(fromProposal.exclusions_text, 'Permits');
        assert.match(fromProposal.deliverables_text, /Shop drawings/);
        const fromDescription = buildScopeBaseline({ projectId: 3, description: '  Canopy only  ' });
        assert.equal(fromDescription.source, 'description');
        assert.equal(fromDescription.scope_text, 'Canopy only');
        const fromDeal = buildScopeBaseline({ projectId: 3, dealNotes: 'Job notes from the deal' });
        assert.equal(fromDeal.source, 'deal_notes');
        assert.equal(fromDeal.scope_text, 'Job notes from the deal');
        assert.equal(buildScopeBaseline({ projectId: 3, proposalContent: { scope_finishes: { narrative: 'Stair' } }, dealNotes: 'Job notes' }).source, 'proposal');
        assert.equal(buildScopeBaseline({ projectId: 3 }), null);
        assert.doesNotMatch(launch, /deal\?\.description/);
        assert.doesNotMatch(launch, /description:\s*description/);
        assert.match(launch, /dealNotes/);
    });
});

describe('scope migration', () => {
    it('keeps both tables off anonymous access and guards review fields', () => {
        assert.match(migration, /EXCEPTION: project_scope_baselines and scope_flags have no grant to anon/);
        assert.match(migration, /revoke all on table public\.project_scope_baselines from public, anon/);
        assert.match(migration, /revoke all on table public\.scope_flags from public, anon/);
        assert.doesNotMatch(migration, /grant .+ to anon/i);
        assert.match(migration, /grant select, insert, update, delete on table public\.scope_flags to authenticated/);
        assert.match(migration, /grant all on table public\.scope_flags to service_role/);
        assert.match(migration, /unique \(source_type, source_id\)/);
        assert.match(migration, /Scope flags are written by the server/);
        assert.match(migration, /Only the review fields can change/);
        assert.match(migration, /Unlock the baseline before editing it/);
        assert.match(migration, /backfill_project_scope_baselines/);
        assert.match(migration, /Only admin or ops can backfill scope baselines/);
        assert.match(migration, /create table if not exists public\.scope_note_scans/);
        assert.match(migration, /content_hash text not null/);
        assert.match(migration, /outcome in \('ok', 'invalid_json', 'skipped_no_baseline'\)/);
        assert.match(migration, /create table if not exists public\.scope_scan_attempts/);
        assert.doesNotMatch(migration, /on public\.scope_note_scans for/);
        assert.doesNotMatch(migration, /on public\.scope_scan_attempts for/);
        assert.match(migration, /grant select, insert, update, delete on table public\.scope_note_scans to authenticated/);
        assert.match(migration, /grant all on table public\.scope_note_scans to service_role/);
        assert.match(migration, /create or replace function public\.draft_scope_change_order/);
        assert.match(migration, /security definer/);
        assert.match(migration, /set search_path = public/);
        assert.match(migration, /if flag\.change_order_id is not null then/);
        assert.match(migration, /'draft'/);
        assert.match(migration, /source in \('proposal', 'description', 'deal_notes', 'manual'\)/);
        assert.match(migration, /Every signed-in user is a team member/);
        assert.match(migration, /grant execute on function public\.draft_scope_change_order\(uuid\) to authenticated/);
        assert.match(migration, /create or replace function public\.claim_scope_scan_attempt/);
        assert.match(migration, /pg_advisory_xact_lock/);
        assert.match(migration, /revoke all on function public\.claim_scope_scan_attempt\(uuid\) from public, anon/);
        assert.match(migration, /grant execute on function public\.claim_scope_scan_attempt\(uuid\) to service_role/);
        assert.doesNotMatch(migration, /grant execute on function public\.claim_scope_scan_attempt\(uuid\) to anon/);
        assert.doesNotMatch(migration, /pg_cron|pg_net/);
    });
});
