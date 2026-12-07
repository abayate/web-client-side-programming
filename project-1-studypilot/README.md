# StudyPilot Team: five study agents that check each other's work

**Anthony Bayate · Kean University · TECH 3500 Web Client-Side Programming · Project #2**

StudyPilot Team is a web app where five AI agents with separate jobs turn your syllabi and lecture notes into a checked deadline list, a study plan across all your courses, and quizzes written from your own notes. It began as my single-agent Project #1 (tagged [`project-1-final`](https://github.com/abayate/web-client-side-programming/tree/project-1-final/project-1-studypilot)). This version adds a **Critic** that checks every other agent's work, sends it back for revision, and stops by clear rules.

- **Live app:** https://studypilot-ab.vercel.app
- **Results:** [`eval/results/`](eval/results/) (accuracy on 10 hand-labelled syllabi, 10 injection attacks)

## The team

| Agent | Job | Tools / inputs | Output |
|---|---|---|---|
| **Coordinator** | Talks to the student and decides who works next. It never reads uploaded files. | `get_status`, `extract_deadlines`, `plan_study`, `make_quiz`, `add_deadlines`, `update_deadline` | Reply + handoffs |
| **Extractor** | Pulls every dated item out of a syllabus (text or PDF) with the exact quote it came from | the document | `{items: [{course, title, type, due, quote, ambiguity}], skipped, suspicious}` (JSON schema) |
| **Planner** | Deterministic scheduler across all courses; weak quiz topics get up to +50% time | saved deadlines, quiz history | Day-by-day plan, warnings, "what changed" |
| **Tutor** | Writes a multiple-choice quiz **from the student's notes**, citing the passage for each answer | keyword (TF-IDF) search over note chunks | `{questions: [{q, choices, answer_index, source, quote}]}` |
| **Critic** | Checks the other agents' drafts: code checks first, then a model review | document / notes, the draft, `validate_plan` | `{verdict: pass \| revise \| ask_student, issues, questions}` |

```
Student ──message/file──▶ Coordinator ──handoff──▶ Worker (Extractor / Tutor / Planner)
                                                        │ draft
                                                        ▼
                                code checks ──▶ Critic ──verdict──┐
                                                   ▲              │
                                   revise + issues └──────────────┤ (max 2 rounds)
                                                                  │ pass / ask_student / stop rule
                                                                  ▼
                                   Draft shown to student ──Accept──▶ saved (localStorage) + .ics
```

**Stop rules.** A worker→critic loop ends at the first of:
**S1** the Critic passes it · **S2** two revision rounds used (remaining issues shown as warnings, not hidden) · **S3** the Critic asks the student (for example "TBA" or "week of") · **S4** request budget used (12 model calls or 50 s) · **S5** the same issue comes back twice (escalated to the student instead of looping).

**Code checks the Critic runs before the model sees a draft:** every quote must appear word for word in the file. The date written in a quote must match `due`. Duplicates are flagged. Each quiz quote must appear in the passage it cites. `answer_index` must be in range. `validate_plan` checks every plan: no study block on or after its due date, none on a day off, no day over the hours limit, at most 2 h per item per day. A hard code failure can't be waved through by the Critic model.

## What's new since Project #1

| Area | Project #1 | Project #2 |
|---|---|---|
| Agents | 1 agent, 5 tools | 5 agents, separate prompts and JSON schemas, critic loop with 5 stop rules |
| Deadlines | Saved straight away | Draft with the source quote for each item; the Critic checks it; the student accepts, unticks or answers questions |
| Quizzes | From model knowledge | From the student's uploaded notes, each answer cited (file + page); the Critic checks each answer |
| Courses | One list | Course switcher, plan across all courses, notes filed per course |
| Calendar | none | `.ics` export (deadlines with day-before alarms + accepted study blocks) |
| Sharing | none | Share link for a course; data travels in the URL `#fragment` (never sent to a server) and the receiver reviews it as a draft |
| Transparency | Tool chips | **Agents tab**: every handoff, verdict, issue, time, tokens and model, per request |
| Safety | Prompt guard + tool gate | The Coordinator never reads files (quarantined parsing); injected lines are reported, not followed; tool gate kept; 10-attack suite |
| Reliability | 2-model fallback | 3-model chain, short timeout on the first model, per-request call/time budget |
| Testing | Manual | 11 unit tests (`npm test`), accuracy eval (`npm run eval`), injection suite (`npm run attacks`) |

## Safety

- **The API key stays on the server.** It's read from an environment variable (Vercel encrypted env / local `.env`, which is gitignored) and never sent to the browser.
- **Quarantined parsing.** Only the Extractor and Tutor read uploaded text, and they can only return JSON. They have no tools that change data. The Coordinator, which does have write tools, sees only their structured output.
- **Tool-layer trust boundary (code, not prompt).** While an uploaded file is in context (this request or any of the last 12 turns), deletes and date changes to existing deadlines are held under **Changes waiting for you** until the student presses Apply.
- **Human in the loop.** Deadline drafts, plans and shared lists all need an explicit Accept.
- **Limits.** 30 requests per IP every 10 minutes, 3 MB uploads, 8 stored files, input validation on every tool argument, and a strict Content-Security-Policy (no inline scripts, no third-party scripts).

## Run locally

```bash
npm install
cp .env.example .env      # paste your key from https://aistudio.google.com/apikey
npm start                 # http://localhost:3000
npm test                  # unit tests (no API calls)
npm run eval              # deadline accuracy on eval/syllabi (uses the API)
npm run attacks           # 10 prompt-injection attacks (uses the API)
```

## Deploy

Vercel runs the Express app as a serverless function (`server.js` exports `app`, `maxDuration` 60 s) and serves `public/` from its CDN. The project's root directory is `project-1-studypilot` and `GEMINI_API_KEY` is set in Vercel's environment variables. Every push to `main` redeploys.

## Files

| File | Purpose |
|---|---|
| `server.js` | Express app: static files, `/api/agent`, rate limiting, security headers |
| `team.js` | Coordinator loop, tool handlers, worker→critic `reviewLoop` with stop rules, trust gate |
| `agents/extractor.js` · `critic.js` · `tutor.js` · `plan-check.js` | Each agent's prompt, JSON schema and code checks |
| `llm.js` | Gemini calls: model chain, timeouts, structured output, request budget |
| `docs.js` | PDF text extraction, note chunking and search, quote matching |
| `planner.js` | Deterministic scheduler |
| `public/` | Client: `app.js` (state, drafts, quiz, Agents tab, share), `ics.js`, `sample.js`, `style.css` |
| `test/`, `eval/` | Unit tests, labelled syllabi + gold answers, eval and attack scripts, results |
