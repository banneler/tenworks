/**
 * A project needs a client summary only when the summary text itself is blank.
 * client_summary_updated_at is not the signal: that column was backfilled with
 * the date the field was added, so a timestamp check flags every project.
 */
export function clientSummaryText(project) {
    const value = project?.client_summary;
    if (value == null) return '';
    return String(value).trim();
}

export function projectNeedsClientSummary(project) {
    if (!project || project.status === 'Completed') return false;
    return clientSummaryText(project).length === 0;
}
