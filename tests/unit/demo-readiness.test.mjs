import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cognitoScoreOnFive, formatCognitoScore } from '../../js/score-scale.js';
import { clientSummaryText, projectNeedsClientSummary } from '../../js/client-summary.js';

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
