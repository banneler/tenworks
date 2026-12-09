import { createClient } from '@supabase/supabase-js';
import { env, geminiUrl } from '../env.mjs';
import { aiUnavailableResponse, respondFromGemini } from '../gemini-result.mjs';
import { requestUser, senderFromSources, senderLines } from '../sender.mjs';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type'
};

export default async function handler(req) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    // 1. SIMPLIFIED INPUT: No products or industry
    const { contactName, accountName, userPrompt } = await req.json();
    const gemini_api_key = env("GEMINI_API_KEY");
    
    const supabaseAdmin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'));
    const supabaseUser = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
      global: { headers: { Authorization: req.headers.get('Authorization') } }
    });

    const { data: { user } } = await supabaseUser.auth.getUser();

    // 2. Fetch Identity & Personalized Voice
    const { data: userData } = await supabaseUser.from('user_quotas').select('full_name, title').eq('user_id', user?.id).maybeSingle();
    const sender = senderFromSources({ user: requestUser() || user, quota: userData });
    
    const { data: config } = await supabaseAdmin
      .from('ai_configs')
      .select('persona, voice, custom_instructions')
      .eq('function_id', 'generate-prospect-email')
      .or(`user_id.eq.${user?.id},user_id.is.null`)
      .order('user_id', { ascending: false, nullsFirst: false })
      .limit(1)
      .single();

    // 3. THE PROMPT (TenWorks Branded Fallbacks)
    // We removed the product context block entirely.
    const prompt = `
      ${config?.persona || (sender.name ? `You are ${sender.name}${sender.title ? `, ${sender.title}` : ''}, with Ten Works.` : 'You write for Ten Works.')}
      Voice: ${config?.voice || "Industrial, executive, and direct."}
      Directive: ${config?.custom_instructions || "Focus on operational efficiency and ROI. Keep it concise."}
      ${senderLines(sender)}

      Goal: ${userPrompt}
      Recipient: ${contactName} at ${accountName}

      Constraints: 
      - Use [FirstName] as a placeholder for the contact's first name.
      - Follow the sender sign-off above. Never invent a sender name.
      - Return a raw JSON object with keys: "subject" and "body".
    `;

    // 4. THE FETCH
    const API_URL = geminiUrl(gemini_api_key);
    const apiResponse = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json" }
      })
    });

    return respondFromGemini(apiResponse, corsHeaders, (text) => text.replace(/```json|```/g, "").trim());

  } catch (err) {
    return aiUnavailableResponse(corsHeaders, 503, { errorMessage: err?.message || 'handler exception' });
  }
}
