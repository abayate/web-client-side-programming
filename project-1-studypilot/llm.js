// Shared Gemini layer for every agent: model fallback, per-call timeout, and a
// per-request budget (model calls + wall time) so one request can't spin forever.

import { GoogleGenAI } from '@google/genai';

// Model chain, tried in order. During testing (Dec 2026) gemini-flash-latest hung
// until a 504 on most calls, so the fast lite models go first and the big model is
// the last resort. Override with PRIMARY_MODEL / FALLBACK_MODEL / LAST_MODEL.
export const MODEL = process.env.PRIMARY_MODEL || 'gemini-flash-lite-latest';
export const FALLBACK_MODEL = process.env.FALLBACK_MODEL || 'gemini-3.1-flash-lite';
export const LAST_MODEL = process.env.LAST_MODEL || 'gemini-flash-latest';
// The first model gets a short leash (a hang wastes the whole request); later ones a longer one.
const CALL_TIMEOUT_MS = { primary: 12_000, fallback: 25_000 };
const PARK_MS = 60_000;
const parkedUntil = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ai;
function client() {
  if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set on the server.');
  return (ai ||= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));
}

export class BudgetError extends Error {}

/** A request budget shared by all agents working on one student message. */
export function makeBudget({ maxCalls = 12, maxMs = 50_000 } = {}) {
  return { maxCalls, maxMs, calls: 0, tokens: 0, started: Date.now(),
    left() { return this.maxCalls - this.calls; },
    msLeft() { return this.maxMs - (Date.now() - this.started); } };
}

// Gemini's free tier fails three ways: 503 "high demand" (worth one retry),
// 429 quota exhausted, and calls that hang until a 504. Retrying the last two
// on the same model is pointless, so that model is parked for a minute and we
// go straight to the lighter fallback model.
export async function generate(req, budget) {
  if (budget) {
    if (budget.calls >= budget.maxCalls) throw new BudgetError(`call budget used (${budget.maxCalls} model calls)`);
    if (budget.msLeft() < 11_000) throw new BudgetError(`time budget used (${Math.round(budget.maxMs / 1000)} s)`);
  }
  let lastErr;
  const tStart = Date.now();
  const models = process.env.FORCE_MODEL ? [process.env.FORCE_MODEL] : [...new Set([MODEL, FALLBACK_MODEL, LAST_MODEL])];
  for (const model of models) {
    if ((parkedUntil.get(model) || 0) > Date.now()) continue;
    for (let attempt = 0; attempt < 2; attempt++) {
      const t0 = Date.now();
      const cap = model === models[0] && models.length > 1 ? CALL_TIMEOUT_MS.primary : CALL_TIMEOUT_MS.fallback;
      const timeout = Math.max(10_000, Math.min(cap, budget ? budget.msLeft() - 2000 : cap));
      try {
        if (budget) budget.attempts = (budget.attempts || 0) + 1;
        const res = await client().models.generateContent({ model, ...req, config: { ...req.config, httpOptions: { timeout } } });
        const tokens = res.usageMetadata?.totalTokenCount || 0;
        if (budget) { budget.calls++; budget.tokens += tokens; }
        res._meta = { model, ms: Date.now() - tStart, tokens, failedOver: model !== models[0] };
        return res;
      } catch (e) {
        lastErr = e;
        console.log(`[gemini] ${model} failed in ${Date.now() - t0}ms: ${e.message.slice(0, 120)}`);
        if (/\b(429|504)\b|quota|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED|timeout|timed out|abort/i.test(e.message)) { parkedUntil.set(model, Date.now() + PARK_MS); break; }
        if (!/\b(503|500)\b|UNAVAILABLE|overloaded|high demand/i.test(e.message)) throw e;
        if (budget && budget.msLeft() < 11_000) throw new BudgetError('time budget used during retries');
        await sleep(1200);
      }
    }
  }
  throw lastErr || new Error('503 UNAVAILABLE: all models are rate-limited right now');
}

/** One structured-output call. Returns { data, meta }. */
export async function generateJSON({ system, parts, schema, temperature = 0.2 }, budget) {
  const res = await generate({
    contents: [{ role: 'user', parts }],
    config: { systemInstruction: system, responseMimeType: 'application/json', responseJsonSchema: schema, temperature },
  }, budget);
  let data;
  try { data = JSON.parse(res.text); } catch { throw new Error('Agent returned malformed JSON'); }
  return { data, meta: res._meta };
}
