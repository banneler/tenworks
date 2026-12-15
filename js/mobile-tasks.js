/** Group today's assignments into one leader card per task. */

export function groupLeaderTaskCards(assignments, { tasks = [], team = [], projects = [] } = {}) {
    const groups = [];
    const index = new Map();
    for (const assignment of assignments || []) {
        const task = tasks.find((item) => String(item.id) === String(assignment?.task_id));
        if (!task) continue;
        const key = String(task.id);
        let group = index.get(key);
        if (!group) {
            group = {
                task,
                project: projects.find((item) => String(item.id) === String(task.project_id)) || null,
                people: [],
            };
            index.set(key, group);
            groups.push(group);
        }
        const person = team.find((item) => String(item.id) === String(assignment.talent_id));
        group.people.push({
            assignmentId: assignment.id,
            talentId: assignment.talent_id,
            name: person?.name || 'Unassigned',
            status: task.status || 'Pending',
        });
    }
    return groups;
}
