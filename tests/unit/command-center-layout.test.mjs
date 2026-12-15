import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const css = readFileSync(new URL('../../css/style.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../../command-center.html', import.meta.url), 'utf8');

describe('command center briefing height', () => {
    it('does not pin the briefing body to a collapsing inline min-height', () => {
        assert.equal(html.includes('ai-briefing-card-body" style='), false);
        assert.match(html, /class="ai-briefing-card-body"/);
    });

    it('keeps a real briefing height through the 1280px stack', () => {
        const block = css.slice(css.lastIndexOf('@media (max-width: 1280px)'));
        assert.match(block, /#dashboard \.dashboard-left-top-row \{[^}]*flex-direction: column;/);
        assert.match(block, /#dashboard \.my-tasks-card \{[^}]*min-height: 8rem;/);
        assert.match(block, /#dashboard \.ai-briefing-card \.ai-briefing-card-body,[\s\S]*?overflow: visible;/);
    });

    it('lets task text use the card width instead of a one-word column', () => {
        assert.match(css, /\.task-item \.task-due \{[^}]*white-space: nowrap;/);
        assert.match(css, /\.task-item \.task-content \{[^}]*flex: 1 1 100%;/);
        assert.match(css, /\.task-item \.task-description \{[^}]*overflow-wrap: break-word;/);
    });
});
