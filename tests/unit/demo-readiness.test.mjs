import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { cognitoScoreOnFive, formatCognitoScore } from '../../js/score-scale.js';
import { clientSummaryText, projectNeedsClientSummary } from '../../js/client-summary.js';
import { analyticsBucket, isCampaignContent, visibleAdminContent } from '../../js/admin-metrics.js';
import { inventoryLinePrice } from '../../js/inventory-price.js';
import { readGeminiText, respondFromGemini, AI_UNAVAILABLE_BODY } from '../../api/_lib/gemini-result.mjs';
import { launchedDealIdSet } from '../../js/project_launch_shared.js';

describe('Cognito score scale', () => {
    it('keeps a 0–5 score and maps a 0–100 score onto /5', () => {
        assert.equal(cognitoScoreOnFive(5), 5);
        assert.equal(cognitoScoreOnFive(4), 4);
        assert.equal(cognitoScoreOnFive(98), 5);
        assert.equal(cognitoScoreOnFive(80), 4);
        assert.equal(cognitoScoreOnFive(50), 3);
        assert.equal(cognitoScoreOnFive(0), 0);
        assert.equal(formatCognitoScore(98).label, '5/5');
        assert.equal(formatCognitoScore(5).label, '5/5');
        assert.equal(formatCognitoScore(3).label, '3/5');
        assert.equal(formatCognitoScore(98).hot, true);
        assert.equal(formatCognitoScore(3).hot, false);
    });
});

describe('client summary flag', () => {
    const stamped = {
        status: 'In Progress',
        client_summary: 'Stair is in fit-up.',
        client_summary_updated_at: '2024-02-22T00:00:00.000Z',
        created_at: '2026-06-01T00:00:00.000Z',
    };

    it('does not flag a project that has summary text, even with the column-default timestamp', () => {
        assert.equal(projectNeedsClientSummary(stamped), false);
        assert.equal(clientSummaryText(stamped), 'Stair is in fit-up.');
    });

    it('flags only a blank summary, and skips completed jobs', () => {
        assert.equal(projectNeedsClientSummary({ status: 'Fabrication', client_summary: '   ' }), true);
        assert.equal(projectNeedsClientSummary({ status: 'Pre-Production', client_summary: null }), true);
        assert.equal(projectNeedsClientSummary({ status: 'Completed', client_summary: null }), false);
    });
});

describe('admin analytics and content', () => {
    it('reads deals from deals_tw and does not throw when a bucket is missing', () => {
        const deals = [{ id: 1, value: 18000 }];
        assert.deepEqual(analyticsBucket({ deals_tw: deals }, 'deals'), deals);
        assert.deepEqual(analyticsBucket({}, 'deals'), []);
        assert.deepEqual(analyticsBucket({ activities: null }, 'activities'), []);
        assert.deepEqual(analyticsBucket({ deals: deals }, 'deals'), deals);
    });

    it('hides campaign templates without treating other templates as campaigns', () => {
        const rows = [
            { id: 1, name: 'Campaign: Step 1' },
            { id: 2, name: 'Campaign: Step 5' },
            { id: 3, name: 'Shop introduction', template_type: 'email' },
            { id: 4, name: 'Follow up', sequence_type: 'Campaign' },
        ];
        assert.equal(isCampaignContent(rows[0]), true);
        assert.equal(isCampaignContent(rows[2]), false);
        assert.deepEqual(visibleAdminContent(rows).map(row => row.id), [3]);
    });
});

describe('inventory line price', () => {
    it('uses a sell column when the row has one', () => {
        const priced = inventoryLinePrice({ cost_per_unit: 4.25, sell_price: 11 });
        assert.equal(priced.source, 'sell');
        assert.equal(priced.amount, '11');
        assert.equal(priced.label, 'Sell');
    });

    it('falls back to cost and labels it as cost when no sell column or markup exists', () => {
        const priced = inventoryLinePrice({ sku: 'STL-14', cost_per_unit: 4.25 });
        assert.equal(priced.source, 'cost');
        assert.equal(priced.amount, '4.25');
        assert.equal(priced.label, 'Cost');
    });

    it('prefers sell_price over cost_per_unit', () => {
        const priced = inventoryLinePrice({ cost_per_unit: 4.25, sell_price: 9.5, unit_price: 8 });
        assert.equal(priced.field, 'sell_price');
        assert.equal(priced.label, 'Sell');
        assert.equal(priced.amount, '9.5');
    });
});

describe('Gemini response guard', () => {
    it('treats HTTP 402 as unavailable and does not read candidates', async () => {
        const res = {
            ok: false,
            status: 402,
            async json() { throw new Error('should not parse a failed response'); }
        };
        assert.deepEqual(await readGeminiText(res), { ok: false });
        assert.equal(AI_UNAVAILABLE_BODY.error, 'ai_unavailable');
        assert.equal(AI_UNAVAILABLE_BODY.message, 'AI is temporarily unavailable');
    });

    it('rejects a 200 with no candidates', async () => {
        const res = { ok: true, async json() { return { candidates: [] }; } };
        assert.deepEqual(await readGeminiText(res), { ok: false });
    });

    it('returns candidate text on success', async () => {
        const res = {
            ok: true,
            async json() {
                return { candidates: [{ content: { parts: [{ text: '{"steps":[]}' }] } }] };
            }
        };
        const read = await readGeminiText(res);
        assert.equal(read.ok, true);
        assert.equal(read.text, '{"steps":[]}');
    });

    it('returns the shared JSON error for a 402 Gemini response', async () => {
        const res = new Response(JSON.stringify({ error: { message: 'prepayment credits depleted' } }), { status: 402 });
        const out = await respondFromGemini(res, { 'Access-Control-Allow-Origin': '*' });
        assert.equal(out.status, 503);
        assert.deepEqual(await out.json(), AI_UNAVAILABLE_BODY);
    });
});

describe('inventory sell_price migration', () => {
    it('is the additive column only', () => {
        const sql = readFileSync(new URL('../../supabase/migrations/20261209120000_inventory_sell_price.sql', import.meta.url), 'utf8').trim();
        assert.equal(sql, 'alter table public.inventory_items add column if not exists sell_price numeric;');
    });
});

describe('launch modal deals', () => {
    it('marks deals that already have a project via deal_id', () => {
        const launched = launchedDealIdSet([
            { id: 6, deal_id: 10, name: 'Ark Valley' },
            { id: 7, deal_id: null },
        ]);
        assert.equal(launched.has('10'), true);
        assert.equal(launched.has('11'), false);
    });
});
