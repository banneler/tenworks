import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { buildSequencePrompt } from '../../api/_lib/handlers/generate-sequence-steps.mjs';
import { emailLocalPart, senderFromSources, signoffInstruction } from '../../api/_lib/sender.mjs';

describe('sender identity', () => {
    it('uses the profile name, then user_metadata, then the email local part', () => {
        const fromProfile = senderFromSources({
            user: { email: 'ada@tenworks.test', user_metadata: { full_name: 'Ada Meta' } },
            quota: { full_name: 'Ada Profile', title: 'Estimator' },
        });
        assert.deepEqual(fromProfile, { name: 'Ada Profile', title: 'Estimator' });

        const fromMetadata = senderFromSources({
            user: { email: 'ada@tenworks.test', user_metadata: { full_name: 'Ada Meta', title: 'Detailer' } },
            quota: { full_name: '   ' },
        });
        assert.deepEqual(fromMetadata, { name: 'Ada Meta', title: 'Detailer' });

        const fromEmail = senderFromSources({
            user: { email: 'bryan.anneler@tenworks.test', user_metadata: {} },
        });
        assert.equal(fromEmail.name, 'bryan.anneler');
        assert.equal(fromEmail.title, '');
        assert.equal(emailLocalPart('  not-an-email  '), '');
    });

    it('signs off as that person with Ten Works and never invents a name', () => {
        const named = signoffInstruction({ name: 'Bryan Annelier', title: 'Project Manager' });
        assert.equal(
            named,
            'Sign off as Bryan Annelier, Project Manager, with Ten Works. Never invent a sender name. If no name is known, sign off as "The Ten Works team".'
        );
        const noTitle = signoffInstruction({ name: 'bryan' });
        assert.match(noTitle, /^Sign off as bryan with Ten Works\./);
        const unknown = signoffInstruction(senderFromSources({ user: { email: '' } }));
        assert.equal(unknown, 'Sign off as "The Ten Works team". Never invent a sender name.');
    });
});

describe('sequence generate prompt', () => {
    it('names the logged-in sender and does not invent one', () => {
        const prompt = buildSequencePrompt({
            goal: 'Follow up on the stair package',
            steps: 3,
            duration: 10,
            types: ['Email', 'Call'],
            persona: 'Direct and short.',
            sender: { name: 'Bryan Annelier', title: 'Project Manager' },
            example: '{"steps":[]}',
        });
        assert.match(prompt, /Sender name: Bryan Annelier/);
        assert.match(prompt, /Sender title: Project Manager/);
        assert.match(prompt, /Sign off as Bryan Annelier, Project Manager, with Ten Works/);
        assert.match(prompt, /Never invent a sender name/);
        assert.match(prompt, /The Ten Works team/);
        assert.equal(prompt.includes('Chad'), false);
        assert.equal(prompt.includes('Do NOT include signatures'), false);
    });

    it('uses the team sign-off when the sender is unknown', () => {
        const prompt = buildSequencePrompt({
            goal: 'Intro',
            steps: 1,
            duration: 3,
            types: ['Email'],
            persona: 'Plain.',
            sender: { name: '', title: '' },
            example: '{"steps":[]}',
        });
        assert.match(prompt, /Sign off as "The Ten Works team"/);
        assert.equal(prompt.includes('Chad'), false);
    });
});

describe('other email prompts', () => {
    it('contacts, cognito, and account briefing use the shared sign-off and do not hardcode a sender', () => {
        const files = [
            'generate-sequence-steps.mjs',
            'generate-prospect-email.mjs',
            'get-gemini-suggestion.mjs',
            'generate-custom-suggestion.mjs',
            'get-account-briefing.mjs',
        ];
        for (const file of files) {
            const src = readFileSync(new URL(`../../api/_lib/handlers/${file}`, import.meta.url), 'utf8');
            assert.equal(src.includes('Chad'), false, file);
            assert.match(src, /senderLines/, file);
            assert.match(src, /Never invent a sender name/, file);
        }
    });
});
