import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { coverageBlock, placementBlock, renderSuggestionCard, suggestCrew } from '../../js/schedule-suggestions.js';

const welding = { id: 2, name: 'welding' };
const ada = { id: 1, name: 'Ada', active: true, hours_per_week: 40 };
const ben = { id: 2, name: 'Ben', active: true, hours_per_week: 40 };
const day = '2026-12-15';

function world(overrides = {}) {
    return {
        tasks: [{
            id: 10,
            name: 'Frame',
            project_id: 4,
            project_name: 'Lobby',
            account_id: 8,
            trade_id: 2,
            estimated_hours: 8,
            ...overrides.task,
        }],
        people: overrides.people || [ada, ben],
        skills: overrides.skills || [
            { talent_id: 1, trade_id: 2, proficiency: 4, is_primary: true },
            { talent_id: 2, trade_id: 2, proficiency: 2, is_primary: false },
        ],
        availability: overrides.availability || [],
        assignments: overrides.assignments || [],
        seeds: overrides.seeds || [],
        trades: [welding],
        catalog: overrides.catalog || [],
        rangeStart: overrides.rangeStart || day,
        rangeEnd: overrides.rangeEnd || day,
        today: overrides.today || day,
    };
}

test('hard rules', async (t) => {
    await t.test('skips PTO and Unavailable', () => {
        const ptoInput = world({
            people: [ada],
            skills: [{ talent_id: 1, trade_id: 2, proficiency: 4, is_primary: true }],
            availability: [{ talent_id: 1, date: day, status: 'PTO' }],
        });
        assert.equal(suggestCrew(ptoInput).length, 0);
        assert.equal(placementBlock(ptoInput, {
            task: ptoInput.tasks[0],
            talentId: 1,
            date: day,
            hours: 8,
        }), 'Out on PTO');
        const off = suggestCrew(world({
            people: [ada],
            skills: [{ talent_id: 1, trade_id: 2, proficiency: 4, is_primary: true }],
            availability: [{ talent_id: 1, date: day, status: 'Unavailable' }],
        }));
        assert.equal(off.length, 0);
    });

    await t.test('keeps the suggestion inside the hours still open that day', () => {
        const rows = suggestCrew(world({
            people: [ada],
            skills: [{ talent_id: 1, trade_id: 2, proficiency: 4, is_primary: true }],
            assignments: [{ talent_id: 1, task_id: 3, assigned_date: day, hours: 6, trade_id: 1, task_name: 'Other', project_name: 'Other' }],
        }));
        assert.equal(rows.length, 1);
        assert.equal(rows[0].hours, 2);
        assert.match(rows[0].reason, /2h open Tue/);
        const full = suggestCrew(world({
            people: [ada],
            skills: [{ talent_id: 1, trade_id: 2, proficiency: 4, is_primary: true }],
            assignments: [{ talent_id: 1, task_id: 3, assigned_date: day, hours: 8, trade_id: 1, task_name: 'Other', project_name: 'Other' }],
        }));
        assert.equal(full.length, 0);
    });

    await t.test('does not start before the predecessor ends', () => {
        const rows = suggestCrew(world({
            people: [ada],
            skills: [{ talent_id: 1, trade_id: 2, proficiency: 4, is_primary: true }],
            task: { dependency_task_id: 9 },
            catalog: [{ id: 9, name: 'Layout', end_date: '2026-12-16' }],
            rangeStart: '2026-12-15',
            rangeEnd: '2026-12-17',
        }));
        assert.equal(rows[0].suggested_date, '2026-12-16');
        assert.ok(rows.every((row) => row.suggested_date >= '2026-12-16'));
        const blocked = suggestCrew(world({
            people: [ada],
            skills: [{ talent_id: 1, trade_id: 2, proficiency: 4, is_primary: true }],
            task: { dependency_task_id: 9 },
            catalog: [{ id: 9, name: 'Layout', end_date: null }],
        }));
        assert.equal(blocked.length, 0);
    });

    await t.test('requires the trade skill when any skill exists for it', () => {
        const input = world({
            skills: [
                { talent_id: 1, trade_id: 2, proficiency: 3, is_primary: true },
                { talent_id: 2, trade_id: 5, proficiency: 4, is_primary: true },
            ],
        });
        const rows = suggestCrew(input);
        assert.ok(rows.every((row) => row.talent_id === 1));
        assert.equal(placementBlock(input, {
            task: input.tasks[0],
            talentId: 2,
            date: day,
            hours: 8,
        }), 'Skill does not match');
    });

    await t.test('skips inactive people and weekends', () => {
        const rows = suggestCrew(world({
            people: [{ ...ada, active: false }],
            skills: [],
            rangeStart: '2026-12-12',
            rangeEnd: '2026-12-13',
        }));
        assert.equal(rows.length, 0);
    });
});

test('scoring', async (t) => {
    await t.test('cold start lets the primary skill win when history is empty', () => {
        const rows = suggestCrew(world());
        assert.equal(rows[0].talent_id, 1);
        assert.match(rows[0].reason, /primary welding/);
        assert.match(rows[0].reason, /free Tue/);
    });

    await t.test('uses a trade seed when nobody has the skill yet', () => {
        const rows = suggestCrew(world({
            skills: [],
            seeds: [{ trade_id: 2, talent_id: 2 }],
        }));
        assert.equal(rows[0].talent_id, 2);
        assert.match(rows[0].reason, /seeded for welding/);
        const pto = suggestCrew(world({
            skills: [],
            seeds: [{ trade_id: 2, talent_id: 2 }],
            availability: [{ talent_id: 2, date: day, status: 'PTO' }],
        }));
        assert.equal(pto[0].talent_id, 1);
    });

    await t.test('gives history more weight once real assignments add up', () => {
        const assignments = [];
        for (let i = 0; i < 14; i += 1) {
            const date = `2026-10-${String(i + 1).padStart(2, '0')}`;
            assignments.push({
                talent_id: 1, task_id: 100 + i, assigned_date: date, hours: 8,
                trade_id: 2, task_name: `Weld ${i}`, project_name: 'Past', project_id: 1, account_id: 1,
            });
        }
        for (let i = 0; i < 6; i += 1) {
            assignments.push({
                talent_id: 1, task_id: 200 + i, assigned_date: '2026-10-01', hours: 1,
                trade_id: 2, task_name: `Extra ${i}`, project_name: 'Past', project_id: 1, account_id: 1,
            });
        }
        const rows = suggestCrew(world({
            skills: [
                { talent_id: 1, trade_id: 2, proficiency: 2, is_primary: false },
                { talent_id: 2, trade_id: 2, proficiency: 4, is_primary: true },
            ],
            assignments,
        }));
        assert.equal(rows[0].talent_id, 1);
        assert.match(rows[0].reason, /worked welding 14 days this quarter, free Tue/);
    });

    await t.test('ignores ZZ test rows in the ranking and in the history count', () => {
        const zz = { id: 9, name: 'ZZ Fixture', active: true, hours_per_week: 40 };
        const noise = [];
        for (let i = 0; i < 20; i += 1) {
            noise.push({
                talent_id: 9, task_id: 300 + i, assigned_date: `2026-11-${String((i % 14) + 1).padStart(2, '0')}`,
                hours: 8, trade_id: 2, task_name: 'ZZ sample', project_name: 'ZZ Lab', talent_name: 'ZZ Fixture',
            });
        }
        const rows = suggestCrew(world({
            people: [ada, ben, zz],
            assignments: noise,
        }));
        assert.ok(rows.every((row) => row.talent_id !== 9));
        assert.equal(rows[0].talent_id, 1);
        assert.doesNotMatch(rows[0].reason, /worked welding/);
    });

    await t.test('prefers the person already on a multi-day task', () => {
        const rows = suggestCrew(world({
            skills: [
                { talent_id: 1, trade_id: 2, proficiency: 3, is_primary: false },
                { talent_id: 2, trade_id: 2, proficiency: 3, is_primary: false },
            ],
            assignments: [{
                talent_id: 2, task_id: 10, assigned_date: '2026-12-14', hours: 8,
                trade_id: 2, task_name: 'Frame', project_name: 'Lobby', project_id: 4,
            }],
            task: { estimated_hours: 16 },
        }));
        assert.equal(rows[0].talent_id, 2);
        assert.equal(rows[0].suggested_date, day);
        assert.match(rows[0].reason, /already on this task Mon/);
    });

    await t.test('balances load when skill and history match', () => {
        const rows = suggestCrew(world({
            skills: [
                { talent_id: 1, trade_id: 2, proficiency: 3, is_primary: false },
                { talent_id: 2, trade_id: 2, proficiency: 3, is_primary: false },
            ],
            assignments: [{
                talent_id: 1, task_id: 3, assigned_date: day, hours: 6,
                trade_id: 1, task_name: 'Other', project_name: 'Other',
            }],
        }));
        assert.equal(rows[0].talent_id, 2);
    });
});

test('one run shares the day across tasks', () => {
    const ann = { id: 1, name: 'Ann', active: true, hours_per_week: 40 };
    const bob = { id: 2, name: 'Bob', active: true, hours_per_week: 40 };
    const rows = suggestCrew({
        tasks: [
            { id: 1, name: 'Cut', trade_id: 2, estimated_hours: 8 },
            { id: 2, name: 'Weld', trade_id: 2, estimated_hours: 8 },
        ],
        people: [ann, bob],
        skills: [
            { talent_id: 1, trade_id: 2, proficiency: 4, is_primary: true },
            { talent_id: 2, trade_id: 2, proficiency: 3, is_primary: false },
        ],
        trades: [welding],
        rangeStart: '2026-12-16',
        rangeEnd: '2026-12-16',
        today: '2026-12-16',
    });
    const plans = rows.filter((row) => row.kind === 'plan' && row.suggested_date === '2026-12-16');
    const annHours = plans.filter((row) => row.talent_id === 1).reduce((sum, row) => sum + row.hours, 0);
    const bobPlan = plans.find((row) => row.task_id === 2);
    assert.equal(annHours, 8);
    assert.equal(plans.filter((row) => row.talent_id === 1).length, 1);
    assert.equal(bobPlan.talent_id, 2);
    assert.equal(bobPlan.hours, 8);
    assert.equal(rows.find((row) => row.task_id === 1 && row.talent_id === 2).kind, 'alternative');
});

test('alternatives are a swap, and a covered task is refused', () => {
    const plan = renderSuggestionCard({
        id: 'p1', kind: 'plan', rank: 1, slot_key: '10|2026-12-16', reason: 'free Wed', hours: 8,
    }, { title: 'Lobby · Cut', personName: 'Ann', dateLabel: 'Wed Dec 16', hoursLabel: '8', swapOptions: '<option value="2">Bob</option>' });
    const alternative = renderSuggestionCard({
        id: 'a1', kind: 'alternative', rank: 2, slot_key: '10|2026-12-16', reason: 'welding skill, free Wed', hours: 8,
    }, { title: 'Lobby · Cut', personName: 'Bob', dateLabel: 'Wed Dec 16', hoursLabel: '8' });
    assert.match(plan, /talent-suggest-plan/);
    assert.match(plan, />Suggestion</);
    assert.match(plan, /data-suggest-action="accepted"/);
    assert.match(alternative, /talent-suggest-alt/);
    assert.match(alternative, />Alternative</);
    assert.match(alternative, /data-suggest-action="swapped"/);
    assert.doesNotMatch(alternative, /data-suggest-action="accepted"/);
    assert.equal(coverageBlock({ remaining_hours: 0 }, 8), 'That task is already covered');
    assert.equal(coverageBlock({ remaining_hours: 4 }, 8), 'That task is already covered');
    assert.equal(coverageBlock({ remaining_hours: 8 }, 8), '');
    const talent = fs.readFileSync('js/talent.js', 'utf8');
    const page = fs.readFileSync('talent.html', 'utf8');
    const decide = talent.slice(talent.indexOf('async function decideSuggestion'));
    assert.ok(decide.indexOf('await loadTalentData()') < decide.indexOf('coverageBlock('));
    assert.ok(decide.indexOf('coverageBlock(') < decide.indexOf('writeTaskAssignment('));
    assert.match(page, /\.talent-suggest-plan/);
    assert.match(page, /\.talent-suggest-alt/);
});

test('schedule suggestion migration', () => {
    const migration = fs.readFileSync('supabase/migrations/20261216030000_schedule_suggestions.sql', 'utf8');
    const talent = fs.readFileSync('js/talent.js', 'utf8');
    const page = fs.readFileSync('talent.html', 'utf8');
    assert.match(migration, /EXCEPTION: schedule_suggestions and schedule_trade_seeds have no grant to anon/);
    assert.match(migration, /grant select, insert, update, delete on table public\.schedule_suggestions to authenticated/);
    assert.match(migration, /grant select, insert, update, delete on table public\.schedule_suggestions to service_role/);
    assert.match(migration, /grant select, insert, update, delete on table public\.schedule_trade_seeds to authenticated/);
    assert.match(migration, /grant select, insert, update, delete on table public\.schedule_trade_seeds to service_role/);
    assert.doesNotMatch(migration, /grant .+ to anon/i);
    assert.match(migration, /Only admin or ops can suggest or decide crew/);
    assert.match(migration, /Only an admin can edit trade seeds/);
    assert.match(migration, /set search_path = public/);
    assert.match(migration, /revoke all on function public\.guard_schedule_suggestion\(\) from public, anon, authenticated/);
    assert.match(migration, /revoke all on function public\.guard_schedule_trade_seed\(\) from public, anon, authenticated/);
    assert.doesNotMatch(migration, /pg_cron|pg_net|create extension/i);
    assert.match(talent, /function writeTaskAssignment/);
    assert.equal(talent.split('writeTaskAssignment(').length - 1, 3);
    assert.match(page, /id="btn-suggest-crew"/);
    assert.match(page, /id="btn-trade-seeds"/);
});
