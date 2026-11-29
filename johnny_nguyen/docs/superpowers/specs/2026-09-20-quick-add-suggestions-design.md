# Quick-add suggestions — design

**Date:** 2026-09-20
**Status:** approved, ready for an implementation plan
**Touches:** `src/lib/career/claudeCli.ts`, `src/app/api/career/quick-add/route.ts`, `src/app/api/career/goals/[id]/plan/route.ts`, `src/app/career/_components/QuickAdd/*`, `src/app/career/_components/GoalDetail/GeneratePlan.tsx`

## What this adds

When quick-add parses a line of plain language into a **goal**, the confirm step gains one
optional button: **Suggest milestones**. Pressing it asks Claude — with web search on — for
a handful of milestones with tasks under them, and shows them as the same reviewable,
editable, untickable rows the goal-detail screen already uses. Saving then writes the goal
and everything still ticked, in one request.

Not pressing it leaves quick-add exactly as it is today.

## Why it is shaped this way

The spec's capture principle is *adding takes under ten seconds*, and a web-searched plan
takes ten to thirty. Those two facts cannot both be honoured in a single blocking flow, so
the research is a second step you opt into rather than a tax on every capture. The fast path
stays fast; the slow path is slow only when you asked for it.

The goal-detail screen already solved the review half of this problem — `GeneratePlan`
renders selectable rows with editable titles and an effort picker, and `plan.ts` already
models selection (`toReview`, `selectedPlan`, `countSelected`). Rebuilding any of that for
quick-add would give the app two review panels that drift apart within a month. The review
rows get extracted and shared instead.

## Decisions

| Decision | Choice | Why |
|---|---|---|
| When suggestions arrive | Optional second step inside the confirm form | Keeps capture instant; the wait is opt-in |
| Which drafts get it | Goals only | A milestone already has a goal with a plan; a task is one line with nothing under it |
| Web search | Claude Code CLI's `WebSearch`, opt-in per call | The only way to get current specifics; scoped so no other caller gains a tool |
| No CLI (deployed) | Hide the affordance | Never offer what cannot be delivered |
| Where the plan is written | Quick-add's own `commit`, in one request | One press of Save = goal and approved plan together, or neither |

## Architecture

### The route

`POST /api/career/quick-add` gains `action: 'suggest'` alongside `parse` and `commit`.

- **`suggest` never writes.** Same contract as `parse` and as the plan route's `generate`:
  whatever comes back from the model, no row is touched. A bad suggestion costs a glance.
- It takes the **draft**, not a goal id — the goal does not exist yet. Context is the
  draft's title, why-line, kind, horizon and competency, plus an optional steer note the
  person types, the same steer the plan panel already offers.
- **`commit` gains an optional `plan`.** When present and the draft is a goal, the route
  inserts the goal, then its milestones and tasks, and returns the goal id and the counts
  written. When absent, `commit` behaves exactly as it does now.

`GET /api/career/quick-add` gains `suggest: boolean` beside the goal options, so the client
knows whether to render the button at all.

### The insert, shared

The milestone-and-task insert currently living in the plan route's `commit` moves into one
exported helper — `writePlan(goalId, competencyId, plan)` — used by both routes. The
competency travels with it because a generated milestone inherits the goal's, exactly as the
hand-written add form does. Two code paths writing
the same three tables with different sort-order rules is the bug this prevents.

### The CLI

`askClaudeCli` gains three optional arguments, each defaulting to today's behaviour:

```ts
tools?: readonly string[];   // default []  -> --allowedTools ''
maxTurns?: number;           // default 1
timeoutMs?: number;          // default CLAUDE_TIMEOUT_MS (90_000)
```

Quick-add's `suggest` passes `['WebSearch']`, `6`, and a longer timeout. Every existing
caller — the plan route, quick-add's `parse` — keeps the current flags exactly.

`--max-turns 1` is why this cannot work without the change: a tool call and the answer that
follows it are separate turns, so a one-turn agent can never use a tool it is granted.

The module header's promise that the agent "cannot read a file or reach the network" gets
restated truthfully: no filesystem, no MCP, and no tools **unless a caller names one** — and
the only name any caller passes is `WebSearch`.

A new `claudeCliAvailable(): Promise<boolean>`, resolved once per process, backs the `GET`
flag. Absent binary, absent button.

### The panel

`ReviewRows` (and the `Tick` and `EffortPicker` it depends on) move out of
`GeneratePlan.tsx` into a component both screens import. `plan.ts` is not touched — its
types and selection helpers already serve both. `GeneratePlan` keeps its own framing,
prompt box and regenerate button; only the rows are shared.

In quick-add, the rows sit inside the scrolling region of the sheet, never in the pinned
footer, so the mobile layout keeps its two fixed buttons above the home indicator. The Save
button keeps its own wording and reads **"Log it + 5"** when five rows are ticked — two
milestones and three tasks, say — and plain **"Log it"** when none are.

## What search is for, and where its output may go

The prompt steers search toward **current specifics** — named courses, certification
versions, release dates, real documentation — in preference to advice the model could have
written blind. That is the entire justification for spending the extra twenty seconds.

**Sources are displayed, never stored.** The panel lists what was consulted as a footnote;
nothing lands in `evidence_url` or `evidence_note`. Those columns mean *proof you did the
thing*, and pre-filling them with links nobody has read would quietly corrupt the one
artefact this whole app exists to produce.

## Failure

| Case | Behaviour |
|---|---|
| No `claude` on PATH | Button absent; `GET` said so |
| Model fails, times out, or returns junk | A sentence in the panel; the form still saves the goal alone |
| Sheet closed mid-search | `reset()` clears the rows, the note and the sources; the in-flight answer lands nowhere. No AbortController, matching `GeneratePlan` |
| Anything at all | `suggest` has written nothing |

Quick-add's two standing promises are untouched, because the feature lives entirely behind
a button: it always returns a form, and capture never depends on the network.

## Verification

- `npm run check` gains a new script, `scripts/check-career-suggest.ts`, for the new pure
  pieces: the CLI argument shaping (pinned byte-for-byte to today's argv, so granting one
  caller a tool cannot leak into the others), the draft-to-context builder, and the source
  coercion. `check-career-plan.ts` stays about `plan.ts`'s own coercion.
- Locally, end to end: a real capture with search on, rows edited and unticked, saved, and
  the resulting goal inspected.
- The deployed shape, simulated by running with `claude` off PATH: the button must be
  absent rather than present and broken.

## Risks

- **Latency and cost.** A searched generation is 10–30s and spends materially more tokens
  than the current single-turn call. Mitigated by being opt-in, never automatic.
- **A search tool does not make a model truthful.** It can still misread what it finds,
  which is why sources are display-only and every row is editable and untickable before
  anything is written.
- **Local-only.** Like every other Claude path in this app, this works on the laptop and not
  on Vercel until there is a console API key. The UI tells the truth about that by omission.

## Verified before planning

`claude -p --output-format json --model claude-sonnet-5 --max-turns 6 --allowedTools WebSearch
--strict-mcp-config` was run by hand against CLI 2.1.278: it searched, took 3 turns, and
returned a correct current fact. One turn cannot — a tool call and the answer after it are
separate turns — which is why `maxTurns` has to move together with `tools`.

## Out of scope

Suggestions for wins, milestones and tasks; storing sources; regenerating a plan from
quick-add after it has been saved (the goal page already does that).
