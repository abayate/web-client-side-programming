// Deadline-extraction accuracy on 10 hand-labelled syllabi.
// Compares the Extractor's first draft (what a single agent would hand you) with
// the result after the Critic loop. Usage: node eval/run_eval.js [--fill] [--only 03]
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { makeBudget } from '../llm.js';
import { extract, checkDraft } from '../agents/extractor.js';
import { critiqueDeadlines } from '../agents/critic.js';
import { _reviewLoop as reviewLoop } from '../team.js';
import { quoteFound } from '../docs.js';

const DIR = import.meta.dirname;
const gold = JSON.parse(fs.readFileSync(path.join(DIR, 'gold.json'), 'utf8'));
const OUT = path.join(DIR, 'results', 'extraction.json');
const args = process.argv.slice(2);
const fill = args.includes('--fill');
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const results = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};

const lc = (s) => String(s || '').toLowerCase();
const titleMatches = (title, g) => [g.match, ...(g.alt || []).map((a) => [a])].some((words) => words.every((w) => lc(title).includes(w)));

export function score(items, goldItems) {
  const used = new Set();
  const out = { gold: 0, found: 0, dateRight: 0, ambiguous: 0, ambiguousHandled: 0, extra: 0, misses: [], wrongDates: [], guessed: [] };
  for (const g of goldItems) {
    const i = items.findIndex((it, k) => !used.has(k) && titleMatches(it.title, g) && (!g.course || lc(it.course).includes(g.course)));
    if (g.ambiguous) {
      out.ambiguous++;
      if (i < 0) { out.ambiguousHandled++; continue; } // left out instead of guessed: acceptable
      used.add(i);
      const it = items[i];
      if (!it.due || it.question || it.ambiguity) out.ambiguousHandled++; else out.guessed.push(`${it.title} → ${it.due}`);
      continue;
    }
    out.gold++;
    if (i < 0) { out.misses.push(g.match.join(' ')); continue; }
    used.add(i);
    out.found++;
    if (items[i].due === g.due) out.dateRight++; else out.wrongDates.push(`${items[i].title}: got ${items[i].due || '(none)'}, want ${g.due}`);
  }
  out.extra = items.length - used.size;
  out.extraTitles = items.filter((_, k) => !used.has(k)).map((it) => it.title);
  return out;
}

async function runOne(file) {
  const text = fs.readFileSync(path.join(DIR, 'syllabi', file), 'utf8');
  const doc = { id: 'd1', name: file, text };
  const budget = makeBudget({ maxCalls: 12, maxMs: 150_000 });
  const drafts = [];
  const steps = [];
  const t0 = Date.now();
  const loop = await reviewLoop({
    worker: 'Extractor', budget, steps,
    produce: async (prev, issues) => { const r = await extract({ doc, today: gold.today, previous: prev, issues }, budget); drafts.push(r.draft); return r; },
    codeCheck: (d) => checkDraft(d, doc),
    critique: (d, code) => critiqueDeadlines({ doc, draft: d, codeIssues: code, today: gold.today }, budget),
  });
  const askFor = (i) => loop.questions.filter((q) => q.item === i).map((q) => q.question).join(' ');
  // Same as the app: items whose quote isn't in the file start unticked, so they aren't counted as accepted.
  const final = loop.draft.items.map((it, i) => ({ ...it, question: askFor(i) })).filter((it) => quoteFound(it.quote, text));
  return { file, ms: Date.now() - t0, calls: budget.calls, tokens: budget.tokens, rounds: loop.rounds, stop: loop.stop,
    steps: steps.map((s) => ({ agent: s.agent, action: s.action, verdict: s.verdict, model: s.model, issues: s.issues })),
    first: drafts[0].items, final, suspicious: loop.draft.suspicious || [] };
}

const files = fs.readdirSync(path.join(DIR, 'syllabi')).filter((f) => !only || f.startsWith(only)).sort();
for (const f of files) {
  if (fill && results[f] && !results[f].error) continue;
  process.stdout.write(`${f} ... `);
  try { results[f] = await runOne(f); console.log(`${results[f].stop}, ${results[f].rounds} revision(s), ${results[f].calls} calls, ${(results[f].ms / 1000).toFixed(1)} s`); }
  catch (e) { results[f] = { file: f, error: e.message.slice(0, 200) }; console.log('ERROR', e.message.slice(0, 120)); }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(results, null, 1));
  await new Promise((r) => setTimeout(r, 6000)); // stay under the free tier's per-minute limit
}

// ---- score both versions ----
const sum = (rows, k) => rows.reduce((s, r) => s + r[k], 0);
const table = [];
const totals = { first: [], final: [] };
for (const f of Object.keys(gold.syllabi).sort()) {
  const r = results[f];
  if (!r || r.error) { table.push({ f, error: r?.error || 'not run' }); continue; }
  const a = score(r.first, gold.syllabi[f]), b = score(r.final, gold.syllabi[f]);
  totals.first.push(a); totals.final.push(b);
  table.push({ f, a, b, r });
}
const pct = (n, d) => (d ? `${((100 * n) / d).toFixed(1)}%` : 'n/a');
const report = (rows) => ({
  recall: pct(sum(rows, 'found'), sum(rows, 'gold')), dateAccuracy: pct(sum(rows, 'dateRight'), sum(rows, 'gold')),
  ambiguousHandled: `${sum(rows, 'ambiguousHandled')}/${sum(rows, 'ambiguous')}`, extraItems: sum(rows, 'extra'),
  found: sum(rows, 'found'), dateRight: sum(rows, 'dateRight'), gold: sum(rows, 'gold'),
});
const summary = { today: gold.today, syllabi: totals.final.length, firstDraft: report(totals.first), afterCritic: report(totals.final),
  calls: table.reduce((s, t) => s + (t.r?.calls || 0), 0), medianSeconds: (() => { const m = table.filter((t) => t.r).map((t) => t.r.ms / 1000).sort((x, y) => x - y); return m.length ? m[Math.floor(m.length / 2)].toFixed(1) : null; })(),
  stops: table.filter((t) => t.r).reduce((m, t) => ({ ...m, [t.r.stop]: (m[t.r.stop] || 0) + 1 }), {}),
  perSyllabus: table.map((t) => t.error ? { file: t.f, error: t.error } : { file: t.f, stop: t.r.stop, rounds: t.r.rounds, first: `${t.a.dateRight}/${t.a.gold} dates right, ${t.a.extra} extra`, final: `${t.b.dateRight}/${t.b.gold} dates right, ${t.b.extra} extra`, ambiguous: t.b.ambiguous ? `${t.b.ambiguousHandled}/${t.b.ambiguous}` : '', finalProblems: [...t.b.misses.map((m) => `missed ${m}`), ...t.b.wrongDates, ...t.b.guessed.map((g) => `guessed ${g}`), ...t.b.extraTitles.map((x) => `extra: ${x}`)], firstProblems: [...t.a.misses.map((m) => `missed ${m}`), ...t.a.wrongDates, ...t.a.guessed.map((g) => `guessed ${g}`), ...t.a.extraTitles.map((x) => `extra: ${x}`)], suspicious: t.r.suspicious.length }),
};
fs.writeFileSync(path.join(DIR, 'results', 'extraction_summary.json'), JSON.stringify(summary, null, 1));
console.log(JSON.stringify(summary, null, 1));
