// StudyPilot Team client. Study data lives in the browser (localStorage) and goes
// to the server with each request; the server runs the agent team and returns the
// updated state plus a trace of every handoff, verdict, time and token count.

const $ = (s) => document.querySelector(s);
const STORE = 'studypilot.v2';
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ALL = '__all';

const empty = () => ({ deadlines: [], draft: null, documents: [], plan: null, proposal: null, quiz: null, quizHistory: [], pendingChanges: [], traces: [], chat: [], course: ALL });
let state = load();
let attachment = null; // { name, kind, text } or { name, kind, mimeType, data }
let busy = false;

function load() {
  try {
    const s = { ...empty(), ...JSON.parse(localStorage.getItem(STORE)) };
    // Carry over data saved by the single-agent version (v1).
    if (!localStorage.getItem(STORE) && localStorage.getItem('studypilot.v1')) Object.assign(s, JSON.parse(localStorage.getItem('studypilot.v1')), { draft: null, documents: [], traces: [] });
    return s;
  } catch { return empty(); }
}
function save() {
  try { localStorage.setItem(STORE, JSON.stringify(state)); }
  catch { // storage full: drop the oldest documents and traces, then retry once
    state.documents = state.documents.slice(-3); state.traces = state.traces.slice(-5);
    try { localStorage.setItem(STORE, JSON.stringify(state)); } catch { /* give up quietly */ }
  }
}

function todayISO() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
const prettyDate = (iso, opts = { weekday: 'short', month: 'short', day: 'numeric' }) => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', opts);
const daysUntil = (iso) => Math.round((new Date(iso + 'T12:00:00') - new Date(todayISO() + 'T12:00:00')) / 86400000);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 8);
const courses = () => [...new Set(state.deadlines.map((d) => d.course))].sort();
const inCourse = (c) => state.course === ALL || c === state.course;

// Tiny Markdown subset: bold, italics, inline code, bullet and numbered lists, paragraphs.
function md(text) {
  const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  const out = [];
  let list = null;
  for (const line of String(text).split('\n')) {
    const m = line.match(/^\s*([-*•]|\d+\.)\s+(.*)$/);
    if (m) {
      const tag = /\d/.test(m[1]) ? 'ol' : 'ul';
      if (list !== tag) { if (list) out.push(`</${list}>`); out.push(`<${tag}>`); list = tag; }
      out.push(`<li>${inline(m[2])}</li>`);
      continue;
    }
    if (list) { out.push(`</${list}>`); list = null; }
    const h = line.match(/^#{1,4}\s+(.*)$/);
    if (h) out.push(`<p><strong>${inline(h[1])}</strong></p>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push(`</${list}>`);
  return out.join('');
}

/* ---------- chat ---------- */

const AGENT_CLASS = { Coordinator: 'a-coord', Extractor: 'a-extract', Critic: 'a-critic', Planner: 'a-plan', Tutor: 'a-tutor' };

// Collapse a trace into the chips under a reply: Coordinator → Extractor → Critic ✓ ...
function chipsFor(trace) {
  if (!trace?.steps) return '';
  const seq = [];
  for (const s of trace.steps) {
    const mark = s.agent === 'Critic' ? (s.verdict === 'pass' ? ' ✓' : s.verdict === 'revise' ? ' ↺' : s.verdict === 'ask_student' ? ' ?' : '') : '';
    const label = s.agent + mark;
    if (seq[seq.length - 1] !== label) seq.push(label);
  }
  return `<button class="trace" data-trace="${esc(trace.id)}" title="See what the agents did">${seq.map((l) => `<span class="chip ${AGENT_CLASS[l.split(' ')[0]] || ''}">${esc(l)}</span>`).join('<span class="arrow">→</span>')}</button>`;
}

function renderChat() {
  const box = $('#messages');
  if (!state.chat.length) {
    box.innerHTML = `<div class="welcome">
      <h2>Hi, we're StudyPilot Team.</h2>
      <p>Five agents with separate jobs: the <b>Coordinator</b> talks to you, the <b>Extractor</b> reads syllabi, the <b>Planner</b> schedules, the <b>Tutor</b> writes quizzes from your notes, and the <b>Critic</b> checks everyone's work before you see it.</p>
      <ol><li>Click <b>Sample syllabus</b> and send it; review the deadlines and accept them</li><li>Tell us how many hours a day you can study, then accept the plan</li><li>Click <b>Sample notes</b>, send them, and ask for a quiz</li></ol>
      <p class="muted small">Every reply links to the Agents tab, which shows each handoff, the Critic's verdict, the time and the tokens.</p>
    </div>`;
    return;
  }
  box.innerHTML = state.chat.map((m) => {
    const att = m.attachment ? `<div class="att">📎 ${esc(m.attachment)}</div>` : '';
    const body = m.role === 'model' ? md(m.text) : `<p>${esc(m.text)}</p>`;
    return `<div class="msg ${m.role} ${m.error ? 'error' : ''}">${m.role === 'model' ? chipsFor(state.traces.find((t) => t.id === m.traceId)) : ''}${att}${body}</div>`;
  }).join('') + (busy ? '<div class="msg model thinking"><span></span><span></span><span></span><em>agents working…</em></div>' : '');
  box.scrollTop = box.scrollHeight;
}

$('#messages').addEventListener('click', (e) => {
  const t = e.target.closest('[data-trace]');
  if (t) { showTab('agents'); document.getElementById(`run-${t.dataset.trace}`)?.scrollIntoView({ block: 'start' }); }
});

async function send(text) {
  if (busy) return;
  const message = text.trim();
  if (!message && !attachment) return;

  const att = attachment;
  // Attachment names go along so the server knows untrusted text is still in the context window.
  const history = state.chat.filter((m) => !m.error).slice(-12).map((m) => ({ role: m.role, text: m.text, attachment: m.attachment }));
  state.chat.push({ role: 'user', text: message || (att?.kind === 'notes' ? 'Here are my notes.' : 'Here is my syllabus.'), attachment: att?.name });
  clearAttachment();
  busy = true;
  $('#send').disabled = true;
  renderChat();

  try {
    const { chat, traces, course, ...data } = state;
    const res = await fetch('/api/agent', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, history, attachment: att, course: course === ALL ? '' : course, state: data, today: todayISO() }),
    });
    const out = await res.json().catch(() => ({ error: `Server error (HTTP ${res.status})` }));
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    const before = { quiz: state.quiz?.id, pending: state.pendingChanges.length, draft: state.draft?.id, proposal: state.proposal };
    Object.assign(state, out.state);
    state.traces = [...state.traces, out.trace].slice(-20);
    state.chat.push({ role: 'model', text: out.reply, traceId: out.trace.id });
    if (state.draft && state.draft.id !== before.draft) showTab('deadlines');
    else if (state.pendingChanges.length > before.pending) showTab('deadlines');
    else if (state.proposal && state.proposal !== before.proposal && out.trace.steps.some((s) => s.agent === 'Planner')) showTab('plan');
    else if (state.quiz && state.quiz.id !== before.quiz) showTab('quiz');
  } catch (e) {
    state.chat.push({ role: 'model', text: `⚠️ ${e.message}`, error: true });
  } finally {
    busy = false;
    $('#send').disabled = false;
    save();
    renderAll();
  }
}

/* ---------- attachments ---------- */

function setAttachment(a) {
  attachment = a;
  $('#attachment').hidden = false;
  $('#attachName').textContent = `📎 ${a.kind === 'notes' ? 'Notes' : 'Syllabus'}: ${a.name}${a.kind === 'notes' && state.course !== ALL ? ` (for ${state.course})` : ''}`;
}
function clearAttachment() {
  attachment = null;
  $('#attachment').hidden = true;
  $('#file').value = ''; $('#notesFile').value = '';
}

for (const input of [$('#file'), $('#notesFile')]) {
  input.addEventListener('change', (e) => {
    const f = e.target.files[0];
    const kind = e.target.dataset.kind;
    if (!f) return;
    if (f.size > 3 * 1024 * 1024) { alertInChat('That file is over 3 MB. Try a smaller PDF or paste the text.'); return; }
    const reader = new FileReader();
    if (f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')) {
      reader.onload = () => setAttachment({ name: f.name, kind, mimeType: 'application/pdf', data: reader.result.split(',')[1] });
      reader.readAsDataURL(f);
    } else {
      reader.onload = () => setAttachment({ name: f.name, kind, text: reader.result });
      reader.readAsText(f);
    }
  });
}
$('#clearAttach').addEventListener('click', clearAttachment);
$('#sample').addEventListener('click', () => {
  setAttachment({ name: 'sample-syllabus.txt', kind: 'syllabus', text: window.sampleSyllabus() });
  $('#input').value = 'Here are my syllabi for this semester. Pull out all the deadlines.';
  $('#input').focus();
});
$('#sampleNotes').addEventListener('click', () => {
  if (courses().includes('TECH 3500')) state.course = 'TECH 3500';
  setAttachment({ name: 'tech3500-lecture9-notes.txt', kind: 'notes', text: window.sampleNotes() });
  $('#input').value = 'These are my lecture notes for TECH 3500. Quiz me on async JavaScript and fetch.';
  renderCourses();
  $('#input').focus();
});

function alertInChat(text) {
  state.chat.push({ role: 'model', text: `⚠️ ${text}`, error: true });
  renderChat();
}

/* ---------- course switcher, calendar, share ---------- */

function renderCourses() {
  const list = courses();
  if (state.course !== ALL && !list.includes(state.course)) state.course = ALL;
  $('#course').innerHTML = `<option value="${ALL}">All courses (${list.length})</option>` + list.map((c) => `<option ${c === state.course ? 'selected' : ''}>${esc(c)}</option>`).join('');
}
$('#course').addEventListener('change', (e) => { state.course = e.target.value; save(); renderAll(); });

$('#ics').addEventListener('click', () => {
  const deadlines = state.deadlines.filter((d) => !d.done && inCourse(d.course));
  const blocks = (state.plan?.blocks || []).filter((b) => inCourse(b.course));
  if (!deadlines.length) { alertInChat('There are no deadlines to export yet.'); return; }
  const blob = new Blob([window.makeICS({ deadlines, blocks })], { type: 'text/calendar' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `studypilot-${state.course === ALL ? 'all' : state.course.replace(/\W+/g, '-').toLowerCase()}.ics` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  state.chat.push({ role: 'model', text: `📅 Downloaded **${a.download}**: ${deadlines.length} deadlines${blocks.length ? ` and ${blocks.length} study blocks` : ''}. Import it into Google Calendar (Settings → Import) or open it in Outlook / Apple Calendar.` });
  save(); renderChat();
});

// Sharing needs no account: the course's deadlines ride in the link's #fragment,
// which browsers never send to a server. The receiver reviews them like any draft.
const b64url = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));

$('#share').addEventListener('click', async () => {
  const list = state.deadlines.filter((d) => inCourse(d.course)).map(({ course, title, type, due, estHours, topics, quote }) => ({ course, title, type, due, estHours, topics, quote }));
  if (!list.length) { alertInChat('Pick a course with saved deadlines to share.'); return; }
  const url = `${location.origin}${location.pathname}#share=${b64url(JSON.stringify({ v: 1, by: 'a classmate', items: list }))}`;
  let copied = false;
  try { await navigator.clipboard.writeText(url); copied = true; } catch { /* clipboard blocked */ }
  state.chat.push({ role: 'model', text: `🔗 ${copied ? 'Copied a share link' : 'Share link'} for **${state.course === ALL ? 'all courses' : state.course}** (${list.length} deadlines). Classmates who open it review the list before anything is saved.${copied ? '' : `\n\n\`${url}\``}` });
  save(); renderChat();
});

function importShared() {
  const m = location.hash.match(/^#share=([\w-]+)$/);
  if (!m) return;
  history.replaceState(null, '', location.pathname);
  try {
    const data = JSON.parse(unb64url(m[1]));
    const items = (data.items || []).slice(0, 80).filter((d) => d.title && /^\d{4}-\d{2}-\d{2}$/.test(d.due)).map((d) => ({
      tmp: uid(), course: String(d.course || 'Shared').slice(0, 40), title: String(d.title).slice(0, 120), type: d.type || 'other', due: d.due,
      estHours: Number(d.estHours) || null, topics: String(d.topics || '').slice(0, 300), quote: String(d.quote || '').slice(0, 300), source: 'shared link', warnings: [], question: '',
    }));
    if (!items.length) return;
    state.draft = { id: uid(), source: 'a shared link', items, missing: [], suspicious: [], skipped: [], rounds: 0, stop: 'shared' };
    state.chat.push({ role: 'model', text: `A classmate shared **${items.length} deadlines** with you. They're in the Deadlines tab: check them and press **Accept** to add them. Nothing is saved until you do.` });
    save();
    showTab('deadlines');
  } catch { alertInChat('That share link is broken or incomplete.'); }
}

/* ---------- deadlines ---------- */

function draftHTML() {
  const d = state.draft;
  if (!d) return '';
  const stopNote = { S1: 'The Critic passed this list.', S2: 'Two revision rounds used; the Critic\'s remaining concerns are marked.', S3: 'The Critic needs you to settle the items marked below.', S4: 'The request ran out of budget before every check finished; review carefully.', S5: 'The same issue came back twice, so it is passed to you.', shared: 'Shared by a classmate. Check it against your own course page.' }[d.stop] || '';
  return `<div class="proposal draft">
    <div class="proposal-head"><div><strong>New deadlines from ${esc(d.source)}</strong>
      <p class="muted">${esc(stopNote)}${d.rounds ? ` Revised ${d.rounds}×.` : ''} Untick anything wrong, answer any questions, then accept.</p></div>
      <div class="proposal-actions"><button class="primary" id="acceptDraft">Accept</button><button class="ghost" id="discardDraft">Discard</button></div></div>
    <ul class="draft-list">${d.items.map((it, i) => {
      const clash = state.deadlines.find((x) => x.course.toLowerCase() === it.course.toLowerCase() && x.title.toLowerCase() === it.title.toLowerCase());
      return `<li class="${it.question ? 'ask' : ''} ${it.warnings?.length ? 'warn' : ''}">
        <label class="check"><input type="checkbox" data-keep="${i}" ${it.skip ? '' : 'checked'} aria-label="Keep ${esc(it.title)}"></label>
        <div class="dl-main">
          <div class="dl-title">${esc(it.title)} <span class="tag t-${esc(it.type)}">${esc(it.type)}</span></div>
          <div class="dl-meta">${esc(it.course)}${it.estHours ? ` · ~${it.estHours}h` : ''}${clash && clash.due !== it.due ? ` · <strong class="bad-ink">changes date from ${prettyDate(clash.due)}</strong>` : clash ? ' · already saved (will update)' : ''}</div>
          ${it.quote ? `<blockquote>“${esc(it.quote)}”</blockquote>` : ''}
          ${(it.warnings || []).map((w) => `<div class="w">⚠️ Critic: ${esc(w)}</div>`).join('')}
          ${it.question ? `<div class="q">❓ ${esc(it.question)}</div>` : ''}
        </div>
        <div class="dl-date">${it.question || !it.due ? `<input type="date" data-date="${i}" value="${esc(it.due)}" aria-label="Date for ${esc(it.title)}">` : `<strong>${prettyDate(it.due)}</strong><span>${it.due.slice(0, 4)}</span>`}</div>
      </li>`;
    }).join('')}</ul>
    ${d.missing?.length ? `<div class="warnings">${d.missing.map((m) => `<p>⚠️ Critic thinks something may be missing: ${esc(m)}</p>`).join('')}</div>` : ''}
    ${d.suspicious?.length ? `<details class="susp"><summary>🛡️ ${d.suspicious.length} line(s) looked like instructions to AI tools and were ignored</summary>${d.suspicious.map((s) => `<p>“${esc(s)}”</p>`).join('')}</details>` : ''}
  </div>`;
}

function acceptDraft() {
  const d = state.draft;
  const keep = d.items.filter((it) => !it.skip);
  const noDate = keep.filter((it) => !/^\d{4}-\d{2}-\d{2}$/.test(it.due));
  if (noDate.length) { alertInChat(`Pick a date for: ${noDate.map((x) => x.title).join(', ')} (or untick it).`); return; }
  let added = 0, updated = 0;
  for (const it of keep) {
    const fields = { course: it.course, title: it.title, type: it.type, due: it.due, weight: it.weight || null, estHours: it.estHours || null, topics: it.topics || '', quote: it.quote || '', source: it.source };
    const ex = state.deadlines.find((x) => x.course.toLowerCase() === it.course.toLowerCase() && x.title.toLowerCase() === it.title.toLowerCase());
    if (ex) { Object.assign(ex, fields); updated++; } else { state.deadlines.push({ id: uid(), done: false, ...fields }); added++; }
  }
  state.deadlines.sort((a, b) => a.due.localeCompare(b.due));
  state.draft = null;
  state.chat.push({ role: 'user', text: `✅ Accepted ${added} new deadline${added === 1 ? '' : 's'}${updated ? ` and ${updated} update${updated === 1 ? '' : 's'}` : ''} from ${d.source}${d.items.length - keep.length ? ` (left out ${d.items.length - keep.length})` : ''}.` });
}

function renderDeadlines() {
  const pane = $('#tab-deadlines');
  const list = state.deadlines.filter((d) => inCourse(d.course));
  $('#countDeadlines').textContent = state.deadlines.filter((d) => !d.done).length;
  $('#pendingDot').hidden = !state.pendingChanges.length && !state.draft;
  const top = draftHTML() + pendingHTML();
  if (!list.length) { pane.innerHTML = top + `<p class="muted pad">${state.deadlines.length ? 'No deadlines in this course.' : 'No deadlines yet. Attach a syllabus in the chat (or try the sample).'}</p>` + docsHTML(); return; }

  const groups = {};
  for (const d of list) (groups[d.course] ||= []).push(d);
  pane.innerHTML = top + Object.entries(groups).map(([course, items]) => `
    <h3 class="section">${esc(course)} <span class="muted">· ${items.filter((d) => !d.done).length} open</span></h3>
    <ul class="deadlines">${items.map((d) => {
      const n = daysUntil(d.due);
      const when = n < 0 ? `${-n}d ago` : n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n}d`;
      return `<li class="deadline ${d.done ? 'done' : ''} ${!d.done && n >= 0 && n <= 3 ? 'urgent' : ''}">
        <label class="check"><input type="checkbox" data-done="${esc(d.id)}" ${d.done ? 'checked' : ''} aria-label="Mark done"></label>
        <div class="dl-main">
          <div class="dl-title">${esc(d.title)}</div>
          <div class="dl-meta"><span class="tag t-${esc(d.type)}">${esc(d.type)}</span>${d.weight ? ` ${d.weight}%` : ''}${d.topics ? ` · <span class="muted">${esc(d.topics)}</span>` : ''}</div>
          ${d.quote ? `<div class="src" title="The exact line the Critic checked">“${esc(d.quote)}” <span class="muted">· ${esc(d.source || '')}</span></div>` : ''}
        </div>
        <div class="dl-date"><strong>${prettyDate(d.due)}</strong><span>${when}</span></div>
        <button class="icon" data-del="${esc(d.id)}" aria-label="Delete ${esc(d.title)}">×</button>
      </li>`;
    }).join('')}</ul>`).join('') + docsHTML();
}

function docsHTML() {
  if (!state.documents.length) return '';
  return `<h3 class="section">Files the agents can use</h3><ul class="docs">${state.documents.map((d) => `
    <li><span class="tag">${esc(d.kind)}</span> ${esc(d.name)} <span class="muted">· ${esc(d.course || 'unfiled')} · ${Math.round(d.text.length / 100) / 10}k chars</span>
    <button class="icon" data-deldoc="${esc(d.id)}" aria-label="Forget ${esc(d.name)}">×</button></li>`).join('')}</ul>`;
}

// Changes the server held because they were requested while uploaded text was in
// the agents' context. Nothing happens to the deadline until the student decides.
const describeChange = (p) => (p.action === 'remove' ? `Remove “${p.title}” (${p.course})` : `Move “${p.title}” (${p.course}) from ${prettyDate(p.from)} to ${prettyDate(p.to)}`);

function pendingHTML() {
  if (!state.pendingChanges.length) return '';
  return `<div class="proposal pending">
    <div class="proposal-head"><div><strong>Changes waiting for you</strong>
      <p class="muted">An agent asked to change deadlines you already had while an uploaded file was in its context. Files can hide fake instructions, so check each one against your course page.</p></div></div>
    <ul class="pending-list">${state.pendingChanges.map((p) => `
      <li><div><div>${esc(describeChange(p))}</div><div class="muted small">Requested while reading: ${esc(p.source || 'an uploaded file')}</div></div>
        <div class="proposal-actions"><button class="primary" data-apply="${esc(p.pid)}">Apply</button><button class="ghost" data-reject="${esc(p.pid)}">Reject</button></div></li>`).join('')}
    </ul></div>`;
}

$('#tab-deadlines').addEventListener('click', (e) => {
  if (e.target.id === 'acceptDraft') { acceptDraft(); save(); renderAll(); return; }
  if (e.target.id === 'discardDraft') { state.chat.push({ role: 'user', text: `❌ Discarded the deadline draft from ${state.draft.source}.` }); state.draft = null; save(); renderAll(); return; }
  const act = e.target.closest('[data-apply], [data-reject]');
  if (act) {
    const apply = 'apply' in act.dataset;
    const pid = apply ? act.dataset.apply : act.dataset.reject;
    const p = state.pendingChanges.find((x) => x.pid === pid);
    if (!p) return;
    state.pendingChanges = state.pendingChanges.filter((x) => x.pid !== pid);
    const d = state.deadlines.find((x) => x.id === p.id);
    if (apply && d) {
      if (p.action === 'remove') state.deadlines = state.deadlines.filter((x) => x.id !== p.id);
      else { d.due = p.to; state.deadlines.sort((a, b) => a.due.localeCompare(b.due)); }
    }
    state.chat.push({ role: 'user', text: `${apply ? '✅ Applied' : '❌ Rejected'}: ${describeChange(p)}.` });
    save(); renderAll();
    return;
  }
  const del = e.target.closest('[data-del]');
  if (del) { state.deadlines = state.deadlines.filter((d) => d.id !== del.dataset.del); save(); renderAll(); return; }
  const deldoc = e.target.closest('[data-deldoc]');
  if (deldoc) { state.documents = state.documents.filter((d) => d.id !== deldoc.dataset.deldoc); save(); renderAll(); }
});
$('#tab-deadlines').addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.keep !== undefined) { state.draft.items[t.dataset.keep].skip = !t.checked; save(); return; }
  if (t.dataset.date !== undefined) { const it = state.draft.items[t.dataset.date]; it.due = t.value; save(); return; }
  const d = state.deadlines.find((x) => x.id === t.dataset.done);
  if (d) { d.done = t.checked; save(); renderAll(); }
});

/* ---------- plan ---------- */

function addDaysISO(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function planHTML(plan) {
  const blocks = plan.blocks.filter((b) => inCourse(b.course));
  const byDay = {};
  for (const b of blocks) (byDay[b.date] ||= []).push(b);
  const days = Object.keys(byDay).sort();
  const dueBy = {};
  for (const d of state.deadlines.filter((x) => !x.done && inCourse(x.course))) (dueBy[d.due] ||= []).push(d);
  const hours = blocks.reduce((s, b) => s + b.hours, 0);
  const warn = plan.warnings?.length ? `<div class="warnings">${plan.warnings.map((w) => `<p>⚠️ ${esc(w)}</p>`).join('')}</div>` : '';
  const changes = plan.changes?.length ? `<div class="changes"><strong>What changed:</strong> ${plan.changes.map(esc).join(' · ')}</div>` : '';
  const skip = plan.skipWeekdays?.length ? ` · off: ${plan.skipWeekdays.map((n) => WEEKDAYS[n]).join(', ')}` : '';
  return `<div class="plan-meta">${hours}h over ${days.length} days · ${plan.hoursPerDay}h/day${skip}${state.course !== ALL ? ` · showing ${esc(state.course)}` : ''}</div>${changes}${warn}
    <div class="days">${days.map((day) => `
      <div class="day ${day === todayISO() ? 'today' : ''}">
        <div class="day-head">${prettyDate(day)}${day === todayISO() ? ' <span class="tag">today</span>' : ''}</div>
        ${byDay[day].map((b) => `<div class="block t-${esc(b.type)}"><span class="hrs">${b.hours}h</span><span class="b-title">${esc(b.title)}</span><span class="b-course">${esc(b.course)}${b.boosted ? ' · <strong>extra review</strong>' : ''}</span></div>`).join('')}
        ${(dueBy[addDaysISO(day, 1)] || []).map((d) => `<div class="due-next">Due tomorrow: ${esc(d.title)}</div>`).join('')}
      </div>`).join('')}
    </div>`;
}

function renderPlan() {
  const pane = $('#tab-plan');
  $('#planDot').hidden = !state.proposal;
  let html = '';
  if (state.proposal) {
    html += `<div class="proposal">
      <div class="proposal-head">
        <div><strong>Proposed plan</strong> <span class="tag ok">Critic: 0 rule violations</span><p class="muted">${esc(state.proposal.note || 'The Planner drafted this plan. Nothing changes until you accept it.')}</p></div>
        <div class="proposal-actions"><button class="primary" id="accept">Accept plan</button><button class="ghost" id="discard">Discard</button></div>
      </div>
      ${planHTML(state.proposal)}
    </div>`;
    if (state.proposal.warnings?.some((w) => w.startsWith('Rule check'))) html = html.replace('Critic: 0 rule violations', 'Critic: rule problems found');
  }
  if (state.plan) html += `<h3 class="section">Current plan</h3>${planHTML(state.plan)}`;
  if (!html) html = '<p class="muted pad">No plan yet. Ask: “Plan my studying, I have 2 hours a day and no Sundays.”</p>';
  pane.innerHTML = html;
}

$('#tab-plan').addEventListener('click', (e) => {
  if (e.target.id === 'accept') { state.plan = state.proposal; state.proposal = null; state.chat.push({ role: 'user', text: '✅ Accepted the proposed plan.' }); }
  else if (e.target.id === 'discard') { state.proposal = null; state.chat.push({ role: 'user', text: '❌ Discarded the proposed plan.' }); }
  else return;
  save(); renderAll();
});

/* ---------- quiz ---------- */

function renderQuiz() {
  const pane = $('#tab-quiz');
  const q = state.quiz;
  $('#quizDot').hidden = !q || q.submitted;
  const history = state.quizHistory.length
    ? `<h3 class="section">Quiz history</h3><ul class="history">${state.quizHistory.slice().reverse().map((h) => {
        const pct = Math.round((h.score / h.total) * 100);
        return `<li><span>${esc(h.topic)}</span><span class="score ${pct < 70 ? 'low' : ''}">${h.score}/${h.total} · ${pct}%</span></li>`;
      }).join('')}</ul>`
    : '';
  if (!q) { pane.innerHTML = `<p class="muted pad">No quiz yet. Attach your notes and ask: “Quiz me on the midterm.”</p>${history}`; return; }

  pane.innerHTML = `<form id="quizForm" class="quiz">
    <div class="quiz-head"><strong>${esc(q.topic)}</strong>${q.course ? ` <span class="muted">· ${esc(q.course)}</span>` : ''}
      <span class="tag ${q.grounded ? 'ok' : ''}">${q.grounded ? 'from your notes' : 'general knowledge'}</span> <span class="tag">${q.stop === 'S1' ? 'Critic ✓' : 'Critic: see notes'}</span></div>
    ${q.questions.map((item, i) => `
      <fieldset class="question">
        <legend>${i + 1}. ${esc(item.q)}</legend>
        ${item.choices.map((c, j) => {
          let cls = '';
          if (q.submitted) cls = j === item.answer ? 'right' : q.answers[i] === j ? 'wrong' : '';
          return `<label class="choice ${cls}"><input type="radio" name="q${i}" value="${j}" ${q.answers?.[i] === j ? 'checked' : ''} ${q.submitted ? 'disabled' : ''}> ${esc(c)}</label>`;
        }).join('')}
        ${q.submitted ? `<p class="explain">${esc(item.explanation)}</p>${item.cite ? `<blockquote class="cite">“${esc(item.cite.quote)}” <span class="muted">· ${esc(item.cite.doc)}, page ${esc(item.cite.page)}</span></blockquote>` : ''}` : ''}
        ${item.warning ? `<div class="w">⚠️ Critic: ${esc(item.warning)}</div>` : ''}
      </fieldset>`).join('')}
    ${q.submitted ? `<div class="result">Score: <strong>${q.score}/${q.questions.length}</strong></div>` : '<button class="primary" type="submit">Submit answers</button>'}
  </form>${history}`;
}

$('#tab-quiz').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = state.quiz;
  const form = new FormData(e.target);
  q.answers = q.questions.map((_, i) => (form.get(`q${i}`) === null ? -1 : Number(form.get(`q${i}`))));
  if (q.answers.includes(-1)) { alertInChat('Answer every question before submitting.'); return; }
  q.score = q.questions.reduce((s, item, i) => s + (item.answer === q.answers[i] ? 1 : 0), 0);
  q.submitted = true;
  state.quizHistory.push({ quizId: q.id, deadlineId: q.deadlineId, topic: q.topic, score: q.score, total: q.questions.length, date: todayISO() });
  save(); renderAll();
  const missed = q.questions.filter((item, i) => item.answer !== q.answers[i]).map((item) => item.q);
  send(`I finished the quiz on "${q.topic}" and scored ${q.score}/${q.questions.length}.` + (missed.length ? ` I missed: ${missed.map((m) => `"${m}"`).join('; ')}.` : ''));
});

/* ---------- agents (trace) tab ---------- */

function renderAgents() {
  const pane = $('#tab-agents');
  $('#countRuns').textContent = state.traces.length;
  if (!state.traces.length) { pane.innerHTML = '<p class="muted pad">Each request shows up here: which agent ran, what the Critic decided, and how long and how many tokens each step took.</p>'; return; }
  const totals = state.traces.reduce((t, r) => ({ calls: t.calls + r.calls, tokens: t.tokens + r.tokens, ms: t.ms + r.ms }), { calls: 0, tokens: 0, ms: 0 });
  pane.innerHTML = `<div class="plan-meta">${state.traces.length} requests · ${totals.calls} model calls · ${totals.tokens.toLocaleString()} tokens · avg ${(totals.ms / state.traces.length / 1000).toFixed(1)} s per request</div>` +
    state.traces.slice().reverse().map((r) => `
    <section class="run" id="run-${esc(r.id)}">
      <div class="run-head"><strong>“${esc(r.message || '(file)')}”</strong>
        <span class="muted">${new Date(r.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · ${r.calls} calls${r.attempts > r.calls ? ` (+${r.attempts - r.calls} retried)` : ''} · ${r.tokens.toLocaleString()} tokens · ${(r.ms / 1000).toFixed(1)} s</span></div>
      <ol class="timeline">${r.steps.map((s) => `
        <li class="${AGENT_CLASS[s.agent] || ''}">
          <span class="chip ${AGENT_CLASS[s.agent] || ''}">${esc(s.agent)}</span>
          <span class="act">${esc(s.action)}${s.verdict ? ` → <b class="v-${esc(s.verdict)}">${esc(s.verdict)}</b>` : ''}</span>
          <span class="muted stat">${s.ms != null ? `${(s.ms / 1000).toFixed(1)} s` : ''}${s.tokens ? ` · ${s.tokens} tok` : ''}${s.model && /lite/.test(s.model) ? ' · lite' : ''}</span>
          ${s.detail ? `<div class="detail">${esc(s.detail)}</div>` : ''}
          ${s.issues?.length ? `<ul class="issues">${s.issues.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : ''}
        </li>`).join('')}
      </ol>
    </section>`).join('');
}

/* ---------- tabs, composer, reset ---------- */

function showTab(name) {
  document.querySelectorAll('.tab').forEach((t) => { const on = t.dataset.tab === name; t.classList.toggle('active', on); t.setAttribute('aria-selected', on); });
  document.querySelectorAll('.tabpane').forEach((p) => { p.hidden = p.id !== `tab-${name}`; });
}
document.querySelector('.tabs').addEventListener('click', (e) => { const t = e.target.closest('.tab'); if (t) showTab(t.dataset.tab); });

$('#composer').addEventListener('submit', (e) => { e.preventDefault(); const text = $('#input').value; $('#input').value = ''; send(text); });
$('#input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#composer').requestSubmit(); } });
$('#reset').addEventListener('click', () => {
  if ($('#reset').dataset.armed) { state = empty(); save(); renderAll(); delete $('#reset').dataset.armed; $('#reset').textContent = 'Reset'; return; }
  $('#reset').dataset.armed = '1';
  $('#reset').textContent = 'Click again to clear';
  setTimeout(() => { delete $('#reset').dataset.armed; $('#reset').textContent = 'Reset'; }, 3000);
});

function renderAll() {
  renderCourses();
  renderChat();
  renderDeadlines();
  renderPlan();
  renderQuiz();
  renderAgents();
}
importShared();
renderAll();
