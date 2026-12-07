// validate_plan: the critic's code check for study plans. A plan the scheduler
// produced should never break these rules; this proves it on every run.

const EPS = 1e-9;
const weekday = (iso) => new Date(iso + 'T12:00:00Z').getUTCDay();

export function validatePlan(plan, deadlines) {
  const v = [];
  const byId = Object.fromEntries(deadlines.map((d) => [d.id, d]));
  const perDay = {}, perItemDay = {};
  for (const b of plan.blocks) {
    const d = byId[b.deadlineId];
    if (!d) { v.push(`block on ${b.date} is for an unknown deadline`); continue; }
    if (d.done) v.push(`block on ${b.date} is for "${d.title}", which is already done`);
    if (b.date >= d.due) v.push(`"${d.title}" is studied on ${b.date}, on or after its due date ${d.due}`);
    if (b.date < plan.start) v.push(`block on ${b.date} is before the plan start ${plan.start}`);
    if (plan.skipWeekdays?.includes(weekday(b.date))) v.push(`block on ${b.date} falls on a day off`);
    if (!(b.hours > 0)) v.push(`block on ${b.date} has ${b.hours} hours`);
    perDay[b.date] = (perDay[b.date] || 0) + b.hours;
    const k = `${b.date}|${b.deadlineId}`;
    perItemDay[k] = (perItemDay[k] || 0) + b.hours;
  }
  for (const [day, h] of Object.entries(perDay)) if (h > plan.hoursPerDay + EPS) v.push(`${day} has ${h}h, over the ${plan.hoursPerDay}h/day limit`);
  for (const [k, h] of Object.entries(perItemDay)) if (h > 2 + EPS) v.push(`${k.split('|')[0]} has ${h}h on one item (max 2h)`);
  return v;
}

/** Hours per deadline, old plan vs new: the "what changed" line for the student. */
export function planDiff(oldPlan, newPlan, deadlines) {
  if (!oldPlan) return [];
  const sum = (p) => p.blocks.reduce((m, b) => ({ ...m, [b.deadlineId]: (m[b.deadlineId] || 0) + b.hours }), {});
  const a = sum(oldPlan), b = sum(newPlan);
  const out = [];
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const delta = (b[id] || 0) - (a[id] || 0);
    const d = deadlines.find((x) => x.id === id);
    if (Math.abs(delta) >= 0.5 && d) out.push(`${d.title}: ${a[id] || 0}h → ${b[id] || 0}h`);
  }
  return out;
}
