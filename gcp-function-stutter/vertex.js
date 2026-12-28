// Gemini through Vertex AI: the same model and price as the Gemini API, without its
// daily request limit. Signed in as the Cloud Run service account, so there is no key.
//
// callVertex() returns the 200 response, or null when the caller should use the
// Gemini API instead. This file is the same in gemini-proxy (cloud-functions) and in
// gcp-function-lisp and gcp-function-stutter (rhotacism-website).
const TOKEN_URL = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
const PROJECT = process.env.VERTEX_PROJECT || 'rollr-academy';
const MODELS = new Set((process.env.VERTEX_MODELS || 'gemini-3.1-pro-preview').split(',').map(s => s.trim()).filter(Boolean));

const enabled = model => process.env.USE_VERTEX === '1' && MODELS.has(model);

let cached = { token: '', until: 0 };
async function accessToken() {
  if (Date.now() < cached.until) return cached.token;
  const res = await fetch(TOKEN_URL, { headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`token ${res.status}`);
  const { access_token, expires_in } = await res.json();
  cached = { token: access_token, until: Date.now() + (expires_in - 120) * 1000 };
  return access_token;
}

// Vertex refuses a thinking budget the Gemini API accepts (40000). VERTEX_MAX_THINKING caps it
// for Vertex only; unset, the budget goes out as it is.
const MAX_THINKING_BUDGET = Number(process.env.VERTEX_MAX_THINKING) || Infinity;

/** Vertex insists on a role for every message; the Gemini API assumes "user". Nothing else changes, bar that cap. */
function forVertex(body) {
  const request = JSON.parse(body);
  const thinking = request.generationConfig?.thinkingConfig;
  if (thinking?.thinkingBudget > MAX_THINKING_BUDGET) thinking.thinkingBudget = MAX_THINKING_BUDGET;
  return JSON.stringify({ ...request, contents: (request.contents || []).map(c => ({ role: 'user', ...c })) });
}

/** `post(url, options)` lets a caller bring its own fetch, for longer timeouts. */
async function callVertex(model, body, { post = fetch, log = () => {} } = {}) {
  const started = Date.now();
  let res = null, problem;
  try {
    const token = await accessToken();
    res = await post(`https://aiplatform.googleapis.com/v1/projects/${PROJECT}/locations/global/publishers/google/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: forVertex(body)
    });
    if (res.status !== 200) {
      // Google's status word only: its message can quote the request.
      problem = (await res.json().catch(() => null))?.error?.status || 'refused';
      if (res.status === 401) cached.until = 0;
    }
  } catch (e) {
    problem = e.cause?.code || e.name;
  }
  log({ route: 'vertex', status: res?.status || 0, ms: Date.now() - started, ...(problem && { fallback: problem }) });
  return problem ? null : res;
}

module.exports = { enabled, callVertex };
