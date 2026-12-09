import { createClient } from '@supabase/supabase-js';
import { env, geminiUrl } from '../env.mjs';
import { aiUnavailableResponse, respondFromGemini } from '../gemini-result.mjs';
import { quotaForUser, requestUser, senderFromSources, senderLines } from '../sender.mjs';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

function generateDynamicExample(stepTypes) {
  const exampleSteps = stepTypes.map((type, index) => ({
    type: type,
    delay_days: index * 2 + 1,
    subject: type === 'Email' ? 'Example Subject' : '',
    message: `Sample message for ${type}.`
  }));
  return JSON.stringify({ steps: exampleSteps });
}

export function buildSequencePrompt({ goal, steps, duration, types, persona, sender, example }) {
  return `
      You write outreach for Ten Works. We give shape to "Wild Ideas" via bespoke fabrication.
      ${senderLines(sender)}
      Generate an outreach sequence of ${steps} steps over ${duration} days.
      Topic: "${goal}"
      Persona/Voice: "${persona}"

      **CRITICAL:** - Step Types MUST BE: ${types.join(', ')}.
      - For 'Email', provide 'subject' and 'message'.
      - For others, 'subject' MUST be empty.
      - Use placeholders: [FirstName], [LastName], [AccountName].
      - Follow the sender sign-off above on every email. Never invent a sender name.

      Return ONLY a raw JSON object with a single key "steps".
      Example: ${example}
    `;
}

async function quotaFromRequest(req, userId) {
  if (!userId) return null;
  const url = env('SUPABASE_URL');
  const anon = env('SUPABASE_ANON_KEY');
  const authorization = req.headers.get('Authorization');
  if (!url || !anon || !authorization) return null;
  try {
    const supabaseUser = createClient(url, anon, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    return await quotaForUser(supabaseUser, userId);
  } catch {
    return null;
  }
}

export default async function handler(req) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const body = await req.json();

    // FLEXIBLE MAPPING
    const goal = body.sequenceGoal || body.goal;
    const steps = body.numSteps || body.steps;
    const duration = body.totalDuration || body.duration;
    const types = body.stepTypes || body.types;
    const persona = body.personaPrompt || body.persona;

    if (!goal || !steps || !duration || !types || types.length === 0 || !persona) {
       throw new Error("Missing essential sequence parameters.");
    }

    const gemini_api_key = env("GEMINI_API_KEY");
    const dynamicExample = generateDynamicExample(types);
    const user = requestUser();
    const quota = await quotaFromRequest(req, user?.id);
    const sender = senderFromSources({ user, quota });
    const prompt = buildSequencePrompt({
      goal, steps, duration, types, persona, sender, example: dynamicExample,
    });

    const API_URL = geminiUrl(gemini_api_key);
    
    const payload = {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: {
            "steps": {
              type: "ARRAY",
              items: {
                type: "OBJECT",
                properties: {
                  "type": { "type": "STRING" },
                  "delay_days": { "type": "INTEGER" },
                  "subject": { "type": "STRING" },
                  "message": { "type": "STRING" }
                },
                required: ["type", "delay_days", "message"]
              }
            }
          },
          required: ["steps"]
        }
      }
    };

    const apiResponse = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    return respondFromGemini(apiResponse, corsHeaders);

  } catch (error) {
    if (error?.message === 'Missing essential sequence parameters.') {
      return new Response(JSON.stringify({ error: error.message }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 400
      });
    }
    return aiUnavailableResponse(corsHeaders, 503, { errorMessage: error?.message || 'handler exception' });
  }
}
