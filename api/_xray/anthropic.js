// Shared helpers for the X-ray endpoints (api/xray/*). Not a route: Vercel skips files under api/_*.
import { TOOTH_STATUS } from './prompts.js';

export const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6';

export function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

export function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

// Wraps a handler: CORS, POST only, JSON errors.
export function route(fn) {
  return async function handler(req, res) {
    setCors(res);
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      return res.status(200).json(await fn(body));
    } catch (e) {
      console.error('[xray]', e.message);
      return res.status(e.status || 500).json({ error: e.message });
    }
  };
}

// One forced tool call → structured JSON (no free-text parsing).
export async function callTool({ system, content, tool, maxTokens = 8000 }) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw httpError(500, 'API key not configured on server');
  const r = await fetch(process.env.ANTHROPIC_API_URL || 'https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: MODEL, max_tokens: maxTokens, system,
      tools: [tool], tool_choice: { type: 'tool', name: tool.name },
      messages: [{ role: 'user', content }]
    })
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw httpError(502, data?.error?.message || `Anthropic API error ${r.status}`);
  if (data.stop_reason === 'max_tokens') throw httpError(502, 'The analysis was cut off before finishing. Please try again.');
  const block = (data.content || []).find(b => b.type === 'tool_use');
  if (!block) throw httpError(502, 'The model did not return a structured result. Please try again.');
  return block.input;
}

export const text = t => ({ type: 'text', text: t });
export const clean = (s, max = 120) => String(s ?? '').replace(/[\r\n]+/g, ' ').slice(0, max);

export function imageBlock(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!m) throw httpError(400, 'Invalid or missing image');
  return { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } };
}

export function metaText(b) {
  const orient = b.orientation === 'patient'
    ? "PATIENT (lingual) orientation — the patient's right appears on the RIGHT of the image"
    : "VIEWER (labial) orientation — the patient's right appears on the LEFT of the image";
  return [
    `Clinician-stated orientation: ${orient}.`,
    `Film type selected by clinician: ${!b.filmType || b.filmType === 'auto' ? 'auto — detect it' : clean(b.filmType, 30)}.`,
    `Region hint from clinician: ${!b.region || b.region === 'auto' ? 'none — determine from anatomy' : clean(b.region)}.`,
    `Image size: ${+b.width || '?'} × ${+b.height || '?'} px${b.lowRes ? ' — LOW RESOLUTION: state explicitly which findings cannot be ruled out.' : '.'}`
  ].join('\n');
}

export function studyText(b) {
  const films = (b.films || []).map((f, i) => `${i + 1}. ${clean(f.name)} — ${clean(f.filmType, 30)}${f.region && f.region !== 'auto' ? ', region: ' + clean(f.region) : ''}`).join('\n');
  return [
    `Mount orientation: ${b.orientation === 'patient' ? 'patient (lingual) view' : 'viewer (labial) view'}.`,
    `Clinical indication: ${b.indication ? clean(b.indication, 300) : 'not provided'}.`,
    `Films in this study (${(b.films || []).length}):\n${films || '(none listed)'}`
  ].join('\n');
}

export function normalizeInventory(inv) {
  const byTooth = new Map();
  for (const t of inv.teeth || []) {
    const n = Number(t?.tooth);
    if (Number.isInteger(n) && n >= 1 && n <= 32 && !byTooth.has(n)) byTooth.set(n, t);
  }
  inv.teeth = [];
  for (let n = 1; n <= 32; n++) {
    const t = { ...(byTooth.get(n) || { visible: false, confidence: 'low', numbering_rationale: 'Not returned by model' }), tooth: n };
    if (!t.visible) t.status = 'not_in_field';
    if (!TOOTH_STATUS.includes(t.status)) t.status = 'not_evaluable';
    t.restorations = Array.isArray(t.restorations) ? t.restorations : [];
    t.radiopaque_findings = Array.isArray(t.radiopaque_findings) ? t.radiopaque_findings : [];
    t.x_pct = typeof t.x_pct === 'number' ? t.x_pct : null;
    t.y_pct = typeof t.y_pct === 'number' ? t.y_pct : null;
    inv.teeth.push(t);
  }
  inv.teeth_flagged_for_review = (inv.teeth_flagged_for_review || []).filter(n => n >= 1 && n <= 32);
  inv.image_quality = inv.image_quality || { adequate: true, issues: [] };
  inv.image_quality.issues = inv.image_quality.issues || [];
  return inv;
}

export function normalizeLucency(r) {
  r.findings = (r.findings || []).filter(f => Number.isInteger(+f?.tooth) && +f.tooth >= 1 && +f.tooth <= 32).map(f => ({ ...f, tooth: +f.tooth }));
  r.limitations = r.limitations || [];
  r.teeth_reviewed = r.teeth_reviewed || [];
  return r;
}

export function normalizeReport(r) {
  r.study_details = r.study_details || {};
  r.findings = r.findings || {};
  for (const k of ['maxilla', 'mandible', 'implants', 'other_structures']) r.findings[k] = r.findings[k] || [];
  r.technique_notes = r.technique_notes || [];
  r.tooth_chart = r.tooth_chart || [];
  r.impression = r.impression || [];
  r.recommendations = r.recommendations || [];
  return r;
}
