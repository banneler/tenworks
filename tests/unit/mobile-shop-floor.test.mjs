import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { groupLeaderTaskCards } from '../../js/mobile-tasks.js';
import { getPostLoginPath } from '../../js/post-login-path.js';

describe('shop floor login routing', () => {
    it('sends phones to mobile.html and keeps iPad and desktop on the command center', () => {
        assert.equal(getPostLoginPath({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' }), 'mobile.html');
        assert.equal(getPostLoginPath({ userAgent: 'Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X)' }), 'mobile.html');
        assert.equal(getPostLoginPath({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36' }), 'mobile.html');
        assert.equal(getPostLoginPath({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)' }), 'command-center.html');
        assert.equal(getPostLoginPath({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }), 'command-center.html');
        assert.equal(getPostLoginPath({ userAgent: 'Mozilla/5.0 (Windows NT 10.0)', narrow: true }), 'mobile.html');
        assert.equal(getPostLoginPath({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', search: '?desktop=1' }), 'command-center.html');
        assert.equal(getPostLoginPath({ userAgent: 'Mozilla/5.0 (Windows NT 10.0)', narrow: true, search: 'desktop=1' }), 'command-center.html');
        assert.equal(getPostLoginPath({ standalone: true, userAgent: 'Mozilla/5.0 (Macintosh)' }), 'mobile.html');
        assert.equal(getPostLoginPath({ search: '?app=mobile' }), 'mobile.html');
        assert.equal(getPostLoginPath({ search: '?desktop=1&app=mobile', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', narrow: true }), 'command-center.html');
        assert.equal(getPostLoginPath({ userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36' }), 'command-center.html');
    });
});

describe('leader task cards', () => {
    it('groups repeated assignments into one card per task and keeps each person', () => {
        const tasks = [
            { id: 1, name: 'Haas mill — rod posts & connectors', project_id: 9, status: 'In Progress' },
            { id: 2, name: 'Timber top', project_id: 9, status: 'Pending' },
            { id: 3, name: 'Tread millwork', project_id: 9, status: 'Pending' },
        ];
        const projects = [{ id: 9, name: 'ZZ Summit Atrium Stair' }];
        const team = [
            { id: 10, name: 'Ada' },
            { id: 11, name: 'Chris' },
        ];
        const assignments = [
            ...Array.from({ length: 11 }, (_, i) => ({ id: 100 + i, task_id: 1, talent_id: i % 2 === 0 ? 10 : 11 })),
            ...Array.from({ length: 4 }, (_, i) => ({ id: 200 + i, task_id: 2, talent_id: 10 })),
            { id: 300, task_id: 3, talent_id: 11 },
        ];
        const cards = groupLeaderTaskCards(assignments, { tasks, team, projects });
        assert.equal(cards.length, 3);
        assert.equal(cards[0].people.length, 11);
        assert.equal(cards[1].people.length, 4);
        assert.equal(cards[2].people.length, 1);
        assert.equal(cards[0].project.name, 'ZZ Summit Atrium Stair');
        assert.deepEqual(cards[0].people[0], { assignmentId: 100, talentId: 10, name: 'Ada', status: 'In Progress' });
        assert.equal(cards[2].people[0].name, 'Chris');
    });

    it('skips assignments with no task and labels a missing person Unassigned', () => {
        const cards = groupLeaderTaskCards(
            [
                { id: 1, task_id: 9, talent_id: 4 },
                { id: 2, task_id: 8, talent_id: 99 },
            ],
            { tasks: [{ id: 8, name: 'Timber top', project_id: 1, status: '' }], team: [], projects: [] },
        );
        assert.equal(cards.length, 1);
        assert.equal(cards[0].task.name, 'Timber top');
        assert.deepEqual(cards[0].people[0], { assignmentId: 2, talentId: 99, name: 'Unassigned', status: 'Pending' });
    });
});
