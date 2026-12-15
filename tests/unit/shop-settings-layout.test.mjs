import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const settingsHtml = readFileSync(new URL('../../shop-settings.html', import.meta.url), 'utf8');
const settingsJs = readFileSync(new URL('../../js/shop-settings.js', import.meta.url), 'utf8');
const peopleHtml = readFileSync(new URL('../../people.html', import.meta.url), 'utf8');
const peopleJs = readFileSync(new URL('../../js/people.js', import.meta.url), 'utf8');

describe('shop settings layout', () => {
    it('drops the crew panel and gives trades and machines two equal columns', () => {
        assert.equal(settingsHtml.includes('>Crew<'), false);
        assert.equal(settingsHtml.includes('Open People'), false);
        assert.equal(settingsHtml.includes('settings-talent-list'), false);
        assert.match(settingsHtml, /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
        assert.match(settingsHtml, /@media \(max-width:\s*768px\)/);
        assert.match(settingsHtml, /id="settings-trades-list"/);
        assert.match(settingsHtml, /id="settings-machines-list"/);
        assert.match(settingsHtml, /id="btn-add-trade"/);
        assert.match(settingsHtml, /id="btn-add-machine"/);
        assert.match(settingsHtml, /id="settings-refresh-btn"/);
        assert.match(settingsHtml, /id="btn-add-template"/);
        assert.match(settingsHtml, /Shop Trades \(Resources\)/);
        assert.match(settingsHtml, /Machines & Equipment/);
    });

    it('removes only the crew panel wiring from shop settings', () => {
        assert.equal(settingsJs.includes('shop_talent'), false);
        assert.equal(settingsJs.includes('renderTalent'), false);
        assert.equal(settingsJs.includes('editTalent'), false);
        assert.equal(settingsJs.includes('btn-add-talent'), false);
        assert.match(settingsJs, /shop_trades/);
        assert.match(settingsJs, /shop_machines/);
        assert.match(settingsJs, /btn-add-trade/);
        assert.match(settingsJs, /btn-add-machine/);
        assert.match(settingsJs, /settings-refresh-btn/);
    });

    it('leaves the People page and its crew data in place', () => {
        assert.match(peopleHtml, /id="tab-crew"/);
        assert.match(peopleJs, /shop_talent/);
    });
});
