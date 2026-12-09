import { geminiModels } from './env.mjs';

export const AI_UNAVAILABLE_BODY = {
  error: 'ai_unavailable',
  message: 'AI is temporarily unavailable',
};

let logContext = { action: 'unknown', model: null };

/** Set by the /api/ai router so failure logs name the action without handlers threading it through. */
export function setAiLogContext({ action, model } = {}) {
  logContext = {
    action: typeof action === 'string' && action ? action : 'unknown',
    model: safeModelId(model),
  };
}

function safeModelId(value) {
  if (typeof value !== 'string') return null;
  const id = value.trim();
  return /^[A-Za-z0-9._-]{1,80}$/.test(id) ? id : null;
}

function modelIdFromUrl(url) {
  if (typeof url !== 'string' || !url) return null;
  const match = url.match(/\/models\/([A-Za-z0-9._-]{1,80}):generateContent/);
  return match ? match[1] : null;
}

function currentModel(responseUrl) {
  return modelIdFromUrl(responseUrl) || logContext.model || safeModelId(geminiModels()[0]);
}

/** Keep error text useful and free of keys, URLs, and prompt-sized blobs. */
export function sanitizeLogField(value) {
  if (value == null) return null;
  let text = String(value).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  text = text.replace(/https?:\/\/\S+/gi, '[url]');
  text = text.replace(/\bkey=[^&\s]+/gi, 'key=[redacted]');
  text = text.replace(/\bAIza[0-9A-Za-z\-_]{8,}\b/g, '[redacted]');
  text = text.replace(/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [redacted]');
  if (text.length > 300) text = text.slice(0, 300);
  return text;
}

/**
 * One structured line when a Gemini failure becomes ai_unavailable.
 * Fields only: action, model, HTTP status, error.status, error.message.
 */
export function logAiUnavailable(details = {}) {
  const line = {
    event: 'ai_unavailable',
    action: logContext.action,
    model: currentModel(details.responseUrl),
    httpStatus: Number.isInteger(details.httpStatus) ? details.httpStatus : null,
    errorStatus: sanitizeLogField(details.errorStatus),
    errorMessage: sanitizeLogField(details.errorMessage),
  };
  console.error(JSON.stringify(line));
}

export function aiUnavailableResponse(corsHeaders, status = 503, details) {
  logAiUnavailable(details || {});
  return new Response(JSON.stringify(AI_UNAVAILABLE_BODY), {
    status,
    headers: { ...(corsHeaders || {}), 'Content-Type': 'application/json' },
  });
}

function errorFieldsFromBody(body) {
  const err = body?.error && typeof body.error === 'object' ? body.error : null;
  return {
    errorStatus: err?.status ?? null,
    errorMessage: err?.message ?? null,
  };
}

async function readErrorFields(response) {
  try {
    if (typeof response?.text === 'function') {
      const raw = await response.text();
      if (!raw) return { errorStatus: null, errorMessage: null };
      try {
        return errorFieldsFromBody(JSON.parse(raw));
      } catch {
        return { errorStatus: null, errorMessage: null };
      }
    }
    if (typeof response?.json === 'function') {
      return errorFieldsFromBody(await response.json());
    }
  } catch {
    return { errorStatus: null, errorMessage: null };
  }
  return { errorStatus: null, errorMessage: null };
}

/**
 * Read a Gemini generateContent response. HTTP errors (including 402) and a
 * body with no candidate text are failures. Never touch candidates[0] when
 * it is missing.
 */
export async function readGeminiText(response) {
  const responseUrl = typeof response?.url === 'string' ? response.url : null;
  if (!response) {
    return { ok: false, httpStatus: null, errorStatus: null, errorMessage: 'no response', responseUrl };
  }
  const httpStatus = Number.isInteger(response.status) ? response.status : null;
  if (response.ok !== true) {
    const fields = await readErrorFields(response);
    return { ok: false, httpStatus, responseUrl, ...fields };
  }
  let body;
  try {
    body = await response.json();
  } catch {
    return { ok: false, httpStatus, errorStatus: null, errorMessage: 'unreadable response', responseUrl };
  }
  const text = body?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (typeof text !== 'string' || !text.trim()) {
    const fields = errorFieldsFromBody(body);
    return {
      ok: false,
      httpStatus,
      responseUrl,
      errorStatus: fields.errorStatus,
      errorMessage: fields.errorMessage || 'missing candidates',
    };
  }
  return { ok: true, text };
}

/** Turn a Gemini fetch result into either the model text or the shared unavailable response. */
export async function respondFromGemini(apiResponse, corsHeaders, mapText) {
  const read = await readGeminiText(apiResponse);
  if (!read.ok) return aiUnavailableResponse(corsHeaders, 503, read);
  try {
    const mapped = typeof mapText === 'function' ? mapText(read.text) : read.text;
    const payload = typeof mapped === 'string' ? mapped : JSON.stringify(mapped);
    return new Response(payload, {
      status: 200,
      headers: { ...(corsHeaders || {}), 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return aiUnavailableResponse(corsHeaders, 503, {
      httpStatus: Number.isInteger(apiResponse?.status) ? apiResponse.status : null,
      responseUrl: typeof apiResponse?.url === 'string' ? apiResponse.url : null,
      errorMessage: err?.message || 'payload parse failed',
    });
  }
}
