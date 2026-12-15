import { createClient } from '@supabase/supabase-js';
import { env } from '../env.mjs';
import { json } from '../http.mjs';
import { noteScanBuckets, scanStoredNote } from '../scope-scan.mjs';
import { takeRateSlot } from '../../js/scope-flags.js';

export default async function handler(req) {
    const header = req.headers.get('Authorization') || '';
    const userClient = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
        global: { headers: { Authorization: header } },
        auth: { persistSession: false },
    });
    const { data: authData } = await userClient.auth.getUser();
    const userId = authData?.user?.id;
    if (!userId) return json({ error: 'Unauthorized' }, 401);
    if (!takeRateSlot(noteScanBuckets(), userId, Date.now())) {
        return json({ error: 'Too many note scans. Try again later.' }, 429);
    }

    let body;
    try { body = await req.json(); } catch { return json({ error: 'Invalid JSON body' }, 400); }
    const projectId = body.project_id;
    const noteId = body.note_id;
    if (projectId == null || noteId == null) return json({ error: 'project_id and note_id are required' }, 400);

    const { data: note, error: noteError } = await userClient
        .from('project_notes')
        .select('id, project_id, content')
        .eq('id', noteId)
        .maybeSingle();
    if (noteError) return json({ error: noteError.message }, 500);
    if (!note || String(note.project_id) !== String(projectId)) return json({ error: 'Note was not found on that project' }, 404);

    const { data: baseline } = await userClient
        .from('project_scope_baselines')
        .select('scope_text, exclusions_text, deliverables_text')
        .eq('project_id', projectId)
        .maybeSingle();

    const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
        auth: { persistSession: false },
    });
    try {
        const result = await scanStoredNote(admin, { note, baseline, allowModel: true });
        return json(result);
    } catch (error) {
        return json({ error: error?.message || 'Note scan failed' }, 500);
    }
}
