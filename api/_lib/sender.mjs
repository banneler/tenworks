// Who the logged-in user is, for AI email sign-offs. No logging.

let requestUserRecord = null;

/** Set by /api/ai from the verified session. Handlers read it; nothing here is logged. */
export function setRequestUser(user) {
  requestUserRecord = user || null;
}

export function requestUser() {
  return requestUserRecord;
}

function clean(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim();
}

export function emailLocalPart(email) {
  const value = clean(email);
  const at = value.indexOf('@');
  if (at <= 0) return '';
  return value.slice(0, at).trim();
}

/**
 * Display name: profile (user_quotas) or user_metadata full name, then the
 * email local part. Title only when one of those records actually has it.
 */
export function senderFromSources({ user, quota } = {}) {
  const meta = user?.user_metadata || {};
  const name = clean(quota?.full_name)
    || clean(meta.full_name)
    || clean(meta.fullName)
    || clean(meta.name)
    || emailLocalPart(user?.email);
  const title = clean(quota?.title) || clean(meta.title) || clean(meta.job_title);
  return { name, title };
}

/** Explicit sign-off rule. The model must not invent a person. */
export function signoffInstruction(sender) {
  const name = clean(sender?.name);
  const title = clean(sender?.title);
  if (!name) {
    return 'Sign off as "The Ten Works team". Never invent a sender name.';
  }
  const person = title ? `${name}, ${title},` : name;
  return `Sign off as ${person} with Ten Works. Never invent a sender name. If no name is known, sign off as "The Ten Works team".`;
}

export function senderLines(sender) {
  const name = clean(sender?.name);
  const title = clean(sender?.title);
  const lines = [`Sender name: ${name || 'unknown'}`];
  if (title) lines.push(`Sender title: ${title}`);
  lines.push(signoffInstruction({ name, title }));
  return lines.join('\n');
}

export async function quotaForUser(supabaseUser, userId) {
  if (!supabaseUser || !userId) return null;
  try {
    const { data, error } = await supabaseUser
      .from('user_quotas')
      .select('full_name, title')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) return null;
    return data || null;
  } catch {
    return null;
  }
}
