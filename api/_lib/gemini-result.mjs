export const AI_UNAVAILABLE_BODY = {
  error: 'ai_unavailable',
  message: 'AI is temporarily unavailable',
};

export function aiUnavailableResponse(corsHeaders, status = 503) {
  return new Response(JSON.stringify(AI_UNAVAILABLE_BODY), {
    status,
    headers: { ...(corsHeaders || {}), 'Content-Type': 'application/json' },
  });
}

/**
 * Read a Gemini generateContent response. HTTP errors (including 402) and a
 * body with no candidate text are failures. Never touch candidates[0] when
 * it is missing.
 */
export async function readGeminiText(response) {
  if (!response || response.ok !== true) return { ok: false };
  let body;
  try {
    body = await response.json();
  } catch {
    return { ok: false };
  }
  const text = body?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (typeof text !== 'string' || !text.trim()) return { ok: false };
  return { ok: true, text };
}

/** Turn a Gemini fetch result into either the model text or the shared unavailable response. */
export async function respondFromGemini(apiResponse, corsHeaders, mapText) {
  const read = await readGeminiText(apiResponse);
  if (!read.ok) return aiUnavailableResponse(corsHeaders);
  try {
    const mapped = typeof mapText === 'function' ? mapText(read.text) : read.text;
    const payload = typeof mapped === 'string' ? mapped : JSON.stringify(mapped);
    return new Response(payload, {
      status: 200,
      headers: { ...(corsHeaders || {}), 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('Gemini payload could not be read', err?.message);
    return aiUnavailableResponse(corsHeaders);
  }
}
