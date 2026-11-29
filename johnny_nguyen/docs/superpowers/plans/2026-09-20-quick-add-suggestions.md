# Quick-add suggestions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give quick-add an optional "Suggest milestones" step that asks Claude — with web search on — for a plan under the goal being captured, shows it as editable, untickable rows, and writes the goal plus whatever is still ticked in one request.

**Architecture:** `askClaudeCli` gains opt-in `tools`/`maxTurns`/`timeoutMs` (defaults byte-identical to today, so no existing caller changes). Quick-add's route gains `action: 'suggest'` — read-only, like `parse` — and its `commit` grows an optional `plan`. The milestone/task insert moves out of the plan route into a shared `writePlan`, and the review rows move out of `GeneratePlan.tsx` into a shared component, so both screens write and render the same way.

**Tech Stack:** Next 15 App Router (route handlers, `runtime = 'nodejs'`), React 19, Drizzle + neon-http (no interactive transactions — use `db.batch`), `motion/react`, Claude Code CLI as a subprocess, `tsx` assertion scripts in place of a test runner.

**Spec:** `docs/superpowers/specs/2026-09-20-quick-add-suggestions-design.md`

## Global Constraints

- **`suggest` never writes.** Like `parse`, and like the plan route's `generate`. No row is touched whatever the model returns.
- **Every existing `askClaudeCli` caller must keep today's exact flags:** `--max-turns 1`, `--allowedTools ''`. Only quick-add's `suggest` opts in, and only to `WebSearch`.
- **Goals only.** Suggestions are offered when `draft.kind === 'goal'` and the title is non-empty. Never for wins, milestones or tasks.
- **Sources are displayed, never stored.** Nothing from search goes into `evidence_url` or `evidence_note`.
- **No test runner exists.** Pure logic is verified by `tsx scripts/check-*.ts`, chained in `package.json`'s `check` script. Check scripts use **relative** imports (`'../src/...'`), never the `@/` alias, run top-to-bottom with no `main()`, and end with `console.log('check-<name>: ok');`.
- **Mobile layout is load-bearing.** New quick-add content goes inside the scrolling body (the `overflow-y-auto` div that opens at `QuickAdd.tsx:373` and closes at `:677`), never in the pinned footer (`:721-752`).
- `db.batch([...])` is the atomicity tool; neon-http has no interactive transactions.
- Titles cap at `PLAN_LIMITS.titleMax` (300) — the value the milestone and task routes accept.

---

### Task 1: CLI — opt-in tools, turns and timeout

**Files:**
- Modify: `src/lib/career/claudeCli.ts:43-51` (options type), `:70-92` (args), `:100-106` (timeout)
- Create: `scripts/check-career-suggest.ts`
- Modify: `package.json:17` (the `check` chain)

**Interfaces:**
- Consumes: nothing.
- Produces: `buildCliArgs({ system, model, tools?, maxTurns? }): string[]`; `ClaudeCliOptions` extended with `tools?: readonly string[]`, `maxTurns?: number`, `timeoutMs?: number`.

Verified by hand before this plan was written: `claude -p --output-format json --model claude-sonnet-5 --max-turns 6 --allowedTools WebSearch --strict-mcp-config` searches and answers (3 turns, `is_error: false`). One turn cannot — a tool call and the answer after it are separate turns, which is why `maxTurns` has to move with `tools`.

- [ ] **Step 1: Write the failing assertions**

Create `scripts/check-career-suggest.ts`:

```ts
/**
 * Assertions over the pure half of quick-add's suggestion path.
 *
 * Two things are defended here. The first is that granting one caller a tool did
 * not quietly grant every caller one: `buildCliArgs` with no options must still
 * produce the exact argv this project has always spawned. The second is the
 * prompt context builder, which decides whether a draft is even eligible.
 */

import assert from 'node:assert/strict';

import { buildCliArgs } from '../src/lib/career/claudeCli';

/* ------------------------------------------------- the default: no tools, one turn */

{
  // Byte-for-byte the argv that shipped before tools existed. If this drifts, some
  // other caller has silently gained a capability it was never reviewed for.
  assert.deepEqual(buildCliArgs({ system: 'SYS', model: 'claude-sonnet-5' }), [
    '-p',
    '--output-format',
    'json',
    '--model',
    'claude-sonnet-5',
    '--system-prompt',
    'SYS',
    '--max-turns',
    '1',
    '--allowedTools',
    '',
    '--strict-mcp-config',
  ]);
}

{
  // An explicitly empty tool list is the same thing as none.
  const args = buildCliArgs({ system: 'SYS', model: 'm', tools: [] });
  assert.equal(args[args.indexOf('--allowedTools') + 1], '');
  assert.equal(args[args.indexOf('--max-turns') + 1], '1');
}

/* --------------------------------------------------------------- the opt-in */

{
  const args = buildCliArgs({
    system: 'SYS',
    model: 'claude-sonnet-5',
    tools: ['WebSearch'],
    maxTurns: 6,
  });

  assert.equal(args[args.indexOf('--allowedTools') + 1], 'WebSearch');
  // Searching takes a turn to call the tool and another to answer. One turn can
  // never use a tool it was granted, so this pair moves together or not at all.
  assert.equal(args[args.indexOf('--max-turns') + 1], '6');
  assert.ok(args.includes('--strict-mcp-config'), 'MCP stays off even with a tool on');
}

{
  // Several tools are space-separated, the form the CLI documents.
  const args = buildCliArgs({ system: 'S', model: 'm', tools: ['WebSearch', 'WebFetch'] });
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'WebSearch WebFetch');
}

console.log('check-career-suggest: ok');
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `npx tsx scripts/check-career-suggest.ts`
Expected: FAIL — `SyntaxError: The requested module '../src/lib/career/claudeCli' does not provide an export named 'buildCliArgs'`

- [ ] **Step 3: Implement**

In `src/lib/career/claudeCli.ts`, replace the options type at `:43-51` with:

```ts
export type ClaudeCliOptions = {
  /** Replaces Claude Code's own agent prompt wholesale. */
  system: string;
  /** The user turn. Sent on stdin. */
  prompt: string;
  model: string;
  /** Caller's cancellation. Raced against the timeout. */
  signal?: AbortSignal;
  /**
   * Tools the agent may use. Empty — the default — means none at all, which is
   * what every caller but quick-add's suggestion path wants.
   */
  tools?: readonly string[];
  /**
   * Turns the agent may take. A tool call and the answer after it are separate
   * turns, so a one-turn agent can never use a tool it was granted: raise this
   * whenever `tools` is non-empty.
   */
  maxTurns?: number;
  /** Overrides `CLAUDE_TIMEOUT_MS`. Searching takes longer than answering. */
  timeoutMs?: number;
};

/**
 * The argv, alone, so it can be asserted without spawning anything.
 *
 * Exported for `scripts/check-career-suggest.ts`, which pins the no-arguments
 * result to the exact array this project has always used. That assertion is the
 * guard on the decision below: tools are opt-in per call, so granting one caller
 * a capability cannot leak into the others.
 */
export function buildCliArgs({
  system,
  model,
  tools = [],
  maxTurns = 1,
}: {
  system: string;
  model: string;
  tools?: readonly string[];
  maxTurns?: number;
}): string[] {
  return [
    '-p', // print mode: one turn, prompt on stdin, then exit
    '--output-format',
    'json',
    '--model',
    model,
    '--system-prompt',
    system,
    '--max-turns',
    String(maxTurns),
    // No MCP servers, ever, and no tools unless the caller named one. The only
    // name any caller passes is WebSearch, from quick-add's suggestion path —
    // nothing here can read a file, and nothing reaches the network uninvited.
    '--allowedTools',
    tools.join(' '),
    '--strict-mcp-config',
  ];
}
```

Then in `askClaudeCli`, replace the destructure and the `args` literal at `:70-92` with:

```ts
export async function askClaudeCli({
  system,
  prompt,
  model,
  signal,
  tools,
  maxTurns,
  timeoutMs,
}: ClaudeCliOptions): Promise<string> {
  const args = buildCliArgs({ system, model, tools, maxTurns });
```

and the timeout line at `:100`:

```ts
  const timeout = AbortSignal.timeout(timeoutMs ?? CLAUDE_TIMEOUT_MS);
```

Finally, correct the module header at `:28-30`, which currently promises the agent "is given no tools and no MCP servers, so a single turn cannot read a file or reach the network". Replace that clause with:

```
 * the agent is given no MCP servers and no tools at all unless the caller names
 * one — the only caller that does is quick-add's suggestion path, and the only
 * name it passes is `WebSearch`, so nothing spawned here can read a file and
 * nothing reaches the network without a deliberate opt-in;
```

- [ ] **Step 4: Run the assertions and the typecheck**

Run: `npx tsx scripts/check-career-suggest.ts && npx tsc --noEmit`
Expected: `check-career-suggest: ok`, then tsc silent.

- [ ] **Step 5: Add it to the check chain**

In `package.json:17`, insert `tsx scripts/check-career-suggest.ts && ` immediately before `tsx scripts/check-desktop.ts`.

Run: `npm run check`
Expected: every line prints `ok`, including `check-career-suggest: ok`.

- [ ] **Step 6: Commit**

```bash
git add src/lib/career/claudeCli.ts scripts/check-career-suggest.ts package.json
git commit -m "feat(career): let a claude CLI caller opt into tools and turns"
```

---

### Task 2: Knowing whether the CLI is there

**Files:**
- Modify: `src/lib/career/claudeCli.ts` (append)
- Modify: `src/app/api/career/quick-add/route.ts:344-354` (the `GET`)

**Interfaces:**
- Consumes: nothing from Task 1 but the same module.
- Produces: `claudeCliAvailable(): Promise<boolean>`; `GET /api/career/quick-add` now answers `{ ok: true, goals, suggest: boolean }`.

- [ ] **Step 1: Implement the probe**

Append to `src/lib/career/claudeCli.ts`:

```ts
/**
 * Is there a `claude` on PATH at all?
 *
 * Resolved once per process and cached, because the answer cannot change inside
 * a running server and because this is on the path of opening quick-add. It
 * spawns `--version` rather than shelling out to `which`, so it answers the
 * question that actually matters — can this process start the binary — on every
 * platform, without a shell.
 *
 * Used to decide whether to *offer* a feature. It is never a security control:
 * `adminOnly()` guards the route whatever this returns.
 */
let availability: Promise<boolean> | null = null;

export function claudeCliAvailable(): Promise<boolean> {
  availability ??= new Promise<boolean>((resolve) => {
    const child = spawn('claude', ['--version'], { stdio: 'ignore', cwd: tmpdir() });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
  return availability;
}
```

- [ ] **Step 2: Report it from the GET**

Replace the body of `GET` in `src/app/api/career/quick-add/route.ts:344-354` with:

```ts
/** The goal picker's options, and whether suggestions can be offered at all. */
export async function GET() {
  const denied = await adminOnly();
  if (denied) return denied;

  try {
    // Both in parallel: the probe is a spawn, and there is no reason for the
    // goal list to wait behind it.
    const [goals, suggest] = await Promise.all([getAttachableGoals(), claudeCliAvailable()]);
    return Response.json({ ok: true, goals, suggest });
  } catch (error) {
    console.error('career/quick-add: goal list failed', error);
    return Response.json({ ok: false, error: 'unavailable' }, { status: 503 });
  }
}
```

Add `claudeCliAvailable` to the existing import at `:22`:

```ts
import { askClaudeCli, claudeCliAvailable, isCliMissing } from '@/lib/career/claudeCli';
```

- [ ] **Step 3: Verify both answers by hand**

With the dev server running (`npm run dev`) and an admin session cookie in `$C`:

```bash
curl -s -b "$C" http://localhost:3000/api/career/quick-add | python3 -m json.tool | grep suggest
```
Expected: `"suggest": true` on a machine with the CLI.

Then prove the deployed shape, in a shell where the binary cannot be found:

```bash
PATH=/usr/bin:/bin npm run dev   # a PATH without the claude install
```
and repeat the curl. Expected: `"suggest": false`.

- [ ] **Step 4: Commit**

```bash
git add src/lib/career/claudeCli.ts src/app/api/career/quick-add/route.ts
git commit -m "feat(career): report whether the claude CLI is available to quick-add"
```

---

### Task 3: The pure suggestion module

**Files:**
- Create: `src/app/career/_components/QuickAdd/suggest.ts`
- Modify: `scripts/check-career-suggest.ts` (append assertions)

**Interfaces:**
- Consumes: `QuickAddDraft` from `./draft`; `horizonLabel` from `@/lib/career/horizon` (a `QuickAddDraft` structurally satisfies `HorizonSpec` — it has `horizonType`, `horizonValue`, `customStart`, `customEnd`).
- Produces: `SUGGEST_LIMITS`; `type SuggestContext`; `type PlanSource`; `suggestContext(draft): SuggestContext | null`; `coerceSources(raw): PlanSource[]`; `suggestSystemPrompt(): string`; `suggestUserPrompt(context, note): string`.

This module must stay pure — no `db`, no `node:` imports, no React — because a check script imports it directly, exactly as `plan.ts` is imported today.

- [ ] **Step 1: Write the failing assertions**

Append to `scripts/check-career-suggest.ts`, above its final `console.log`:

```ts
/* ------------------------------------------------------------ the draft context */

import { emptyDraft } from '../src/app/career/_components/QuickAdd/draft';
import {
  coerceSources,
  suggestContext,
  suggestUserPrompt,
  SUGGEST_LIMITS,
} from '../src/app/career/_components/QuickAdd/suggest';

const goalDraft = () => ({
  ...emptyDraft('2026-09-20'),
  kind: 'goal' as const,
  title: 'Pass the AWS solutions architect exam',
  why: 'The team keeps waiting on me for infrastructure calls.',
  horizonType: 'quarterly' as const,
  horizonValue: '2026-Q4',
});

{
  const context = suggestContext(goalDraft());
  assert.ok(context, 'a titled goal is eligible');
  assert.equal(context.title, 'Pass the AWS solutions architect exam');
  assert.equal(context.horizon, 'Q4 2026', 'the horizon arrives as a label, not raw fields');
}

{
  // Only goals. A milestone already belongs to a goal that has a plan, and a task
  // is one line with nothing under it.
  for (const kind of ['win', 'milestone', 'task'] as const) {
    assert.equal(suggestContext({ ...goalDraft(), kind }), null, `${kind} is not eligible`);
  }
  assert.equal(suggestContext({ ...goalDraft(), title: '   ' }), null, 'an untitled goal is not');
}

{
  const prompt = suggestUserPrompt(suggestContext(goalDraft())!, 'avoid paid courses');
  assert.ok(prompt.includes('Pass the AWS solutions architect exam'));
  assert.ok(prompt.includes('The team keeps waiting'));
  assert.ok(prompt.includes('Q4 2026'));
  assert.ok(prompt.includes('avoid paid courses'), 'the steer note reaches the model');
}

/* ------------------------------------------------------------------- sources */

{
  const sources = coerceSources({
    sources: [
      { title: 'AWS exam guide', url: 'https://aws.amazon.com/certification/' },
      { title: 'A duplicate', url: 'https://aws.amazon.com/certification/' },
      // Everything below is dropped: a model that cites its own memory, or a
      // relative path, or a non-object, has not cited anything checkable.
      { title: 'From my training data', url: 'internal' },
      { title: 'No scheme', url: '/certification' },
      'https://example.com',
      null,
    ],
  });

  assert.equal(sources.length, 1, 'only real, de-duplicated http(s) urls survive');
  assert.deepEqual(sources[0], {
    title: 'AWS exam guide',
    url: 'https://aws.amazon.com/certification/',
  });
}

{
  assert.deepEqual(coerceSources(null), []);
  assert.deepEqual(coerceSources({ milestones: [] }), []);

  const many = coerceSources({
    sources: Array.from({ length: 40 }, (_, i) => ({ title: `S${i}`, url: `https://x.test/${i}` })),
  });
  assert.equal(many.length, SUGGEST_LIMITS.sources);

  // A source with no usable title falls back to its url rather than rendering blank.
  const untitled = coerceSources({ sources: [{ url: 'https://x.test/a' }] });
  assert.equal(untitled[0].title, 'https://x.test/a');
}
```

Move both new `import` statements up to sit with the existing import at the top of the file — they are shown inline here only to keep this step in one piece.

- [ ] **Step 2: Run it to make sure it fails**

Run: `npx tsx scripts/check-career-suggest.ts`
Expected: FAIL — cannot resolve `'../src/app/career/_components/QuickAdd/suggest'`.

- [ ] **Step 3: Implement**

Create `src/app/career/_components/QuickAdd/suggest.ts`:

```ts
/**
 * Everything quick-add's suggestion step needs that is not IO.
 *
 * Pure on purpose, like `plan.ts` beside it: no database, no `node:` imports, no
 * React, so `scripts/check-career-suggest.ts` can import it directly. The route
 * supplies the model call; this file decides what is eligible, what is asked, and
 * what is allowed back.
 */

import { horizonLabel } from '@/lib/career/horizon';
import type { QuickAddDraft } from './draft';

export const SUGGEST_LIMITS = {
  /** Footnote, not a bibliography. */
  sources: 6,
  /** Characters of a source's link text. */
  sourceTitleMax: 120,
} as const;

/** A link the model says it actually opened. Shown under the rows, never stored. */
export type PlanSource = {
  title: string;
  url: string;
};

/** The goal as the prompt sees it. Built from a draft, because no row exists yet. */
export type SuggestContext = {
  title: string;
  why: string;
  kind: string;
  competencyId: string;
  horizon: string;
};

/**
 * The draft as prompt context, or null when suggestions do not apply.
 *
 * Goals only. A milestone draft already belongs to a goal that has a plan and a
 * Break-this-down button of its own, and a task is a single line with nothing
 * underneath it — offering to decompose either is offering a worse version of
 * something that already exists.
 */
export function suggestContext(draft: QuickAddDraft): SuggestContext | null {
  if (draft.kind !== 'goal') return null;

  const title = draft.title.trim();
  if (!title) return null;

  return {
    title,
    why: draft.why.trim(),
    kind: draft.goalKind,
    competencyId: draft.competencyId,
    // A label rather than the four raw columns: "Q4 2026" is what a person would
    // say, and the model plans against a deadline it can read.
    horizon: horizonLabel(draft),
  };
}

/**
 * The rules, plus the one thing that makes this different from the goal page's
 * generator: it may search, and it is told what searching is *for*.
 */
export function suggestSystemPrompt(): string {
  return [
    'You break a career goal into milestones, and each milestone into a few tasks.',
    'You have web search. Use it before answering.',
    'Reply with one JSON object and nothing else. No prose, no code fences.',
    '',
    'Shape:',
    '  { "milestones": [ { "title": string, "tasks": [ { "title": string, "effort": "S"|"M"|"L" } ] } ],',
    '    "sources": [ { "title": string, "url": string } ] }',
    '',
    'What search is for:',
    '  - Current specifics. The real name and current version of a certification,',
    '    the actual title of a course or a book, the documentation that exists now.',
    '  - Prefer a named, dated, checkable thing over advice you could have written',
    '    without looking. "Pass SAA-C03" beats "study for the AWS exam".',
    '  - If searching turns up nothing better than what you already knew, say so by',
    '    returning an empty "sources" array. Never cite a page you did not open.',
    '',
    'Rules for the plan:',
    '  - 3 to 5 milestones. Each one a checkpoint worth telling someone about —',
    '    something with a visible result, not a phase of work like "research".',
    '  - 2 to 4 tasks per milestone. A task is one sitting to a week of work.',
    '  - Order the milestones so each one is possible once the one before it is done.',
    '  - Titles under 60 characters, phrased as outcomes, in plain words.',
    '    Good: "Ship the API to staging". Bad: "Phase 2: Implementation & Deployment".',
    '  - No leading numbers, no "Milestone 1:", no trailing full stops.',
    '  - effort: "S" a sitting, "M" a few days, "L" a week or more. Default "M".',
    '  - No dates anywhere. Never invent a deadline.',
    '',
    'This goal is being captured right now and has nothing under it yet, so plan it',
    'from the start. Returning {"milestones": []} is valid if the goal is too vague',
    'to break down honestly.',
  ].join('\n');
}

/** The goal itself, and the person's own steer if they wrote one. */
export function suggestUserPrompt(context: SuggestContext, note: string): string {
  const lines = [
    `Goal: ${context.title}`,
    `Why: ${context.why || '(not given)'}`,
    `Kind: ${context.kind}`,
    `Horizon: ${context.horizon}`,
  ];

  if (note) {
    lines.push('', 'What I want from this plan, in my own words:');
    for (const line of note.split('\n')) lines.push(`  ${line}`);
  }

  return lines.join('\n');
}

/**
 * The `sources` array, cleaned.
 *
 * A model with a search tool is not thereby truthful, and the one failure that
 * matters here is a confident citation of something it never opened. So anything
 * that is not an absolute http(s) URL is dropped rather than shown — an entry
 * reading "internal knowledge" is exactly the entry a person would trust.
 */
export function coerceSources(raw: unknown): PlanSource[] {
  const list =
    typeof raw === 'object' && raw !== null && Array.isArray((raw as Record<string, unknown>).sources)
      ? ((raw as Record<string, unknown>).sources as unknown[])
      : [];

  const out: PlanSource[] = [];
  const seen = new Set<string>();

  for (const entry of list) {
    if (out.length >= SUGGEST_LIMITS.sources) break;
    if (typeof entry !== 'object' || entry === null) continue;

    const item = entry as Record<string, unknown>;
    const url = typeof item.url === 'string' ? item.url.trim() : '';
    if (!/^https?:\/\/\S+$/i.test(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);

    const title =
      typeof item.title === 'string'
        ? item.title.replace(/\s+/g, ' ').trim().slice(0, SUGGEST_LIMITS.sourceTitleMax)
        : '';

    out.push({ title: title || url, url });
  }

  return out;
}
```

- [ ] **Step 4: Run the assertions**

Run: `npx tsx scripts/check-career-suggest.ts && npx tsc --noEmit`
Expected: `check-career-suggest: ok`, then tsc silent.

- [ ] **Step 5: Commit**

```bash
git add src/app/career/_components/QuickAdd/suggest.ts scripts/check-career-suggest.ts
git commit -m "feat(career): the pure half of quick-add suggestions"
```

---

### Task 4: Extract `writePlan`

**Files:**
- Create: `src/lib/career/writePlan.ts`
- Modify: `src/app/api/career/goals/[id]/plan/route.ts:279-349` (delete the local `commit`), `:28-43` (imports), `:419` (call site)

**Interfaces:**
- Consumes: `GeneratedPlan` from `@/app/career/_components/GoalDetail/plan`.
- Produces: `writePlan(goalId: string, competencyId: string, plan: GeneratedPlan): Promise<{ milestones: number; tasks: number }>`.

A pure move: same queries, same columns, same batch, same revalidate. Task 6 is the second caller.

- [ ] **Step 1: Create the module**

Create `src/lib/career/writePlan.ts` with the body lifted verbatim from the plan route's `commit` (`:290-349`):

```ts
/**
 * Write an approved plan under a goal: milestones, then their tasks.
 *
 * Lifted out of the plan route so quick-add can write the same rows the same way.
 * Two code paths inserting into these two tables with their own sort-order rules
 * is the bug this prevents — the second one always drifts.
 *
 * The driver is neon-http, which has no interactive transactions, so ids are
 * minted here and both inserts go as one `db.batch`. Nothing is read back.
 */

import { desc, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { v4 as uuid } from 'uuid';

import { db } from '@/lib/db';
import { milestones, tasks } from '@/lib/db/schema';
import type { GeneratedPlan } from '@/app/career/_components/GoalDetail/plan';

export async function writePlan(
  goalId: string,
  competencyId: string,
  plan: GeneratedPlan,
): Promise<{ milestones: number; tasks: number }> {
  const [last] = await db
    .select({ sortOrder: milestones.sortOrder })
    .from(milestones)
    .where(eq(milestones.goalId, goalId))
    .orderBy(desc(milestones.sortOrder))
    .limit(1);

  let sortOrder = (last?.sortOrder ?? -1) + 1;

  const milestoneRows: (typeof milestones.$inferInsert)[] = [];
  const taskRows: (typeof tasks.$inferInsert)[] = [];

  for (const milestone of plan.milestones) {
    const milestoneId = uuid();
    milestoneRows.push({
      id: milestoneId,
      goalId,
      title: milestone.title,
      sortOrder: sortOrder++,
      status: 'todo',
      // Inherited from the goal, exactly as the hand-written add form does it.
      competencyId,
      evidenceUrl: null,
      evidenceNote: null,
      targetDate: null,
    });

    for (const task of milestone.tasks) {
      taskRows.push({
        id: uuid(),
        goalId,
        milestoneId,
        title: task.title,
        status: 'todo',
        effort: task.effort,
        startedOn: null,
        completedAt: null,
      });
    }
  }

  if (milestoneRows.length === 0) return { milestones: 0, tasks: 0 };

  if (taskRows.length > 0) {
    await db.batch([
      db.insert(milestones).values(milestoneRows),
      db.insert(tasks).values(taskRows),
    ]);
  } else {
    // Every milestone came back with no tasks. One statement is already atomic.
    await db.insert(milestones).values(milestoneRows);
  }

  revalidatePath('/career', 'layout');
  return { milestones: milestoneRows.length, tasks: taskRows.length };
}
```

- [ ] **Step 2: Point the plan route at it**

Delete `commit` and its doc comment from `src/app/api/career/goals/[id]/plan/route.ts:279-349`. Add to the imports:

```ts
import { writePlan } from '@/lib/career/writePlan';
```

Change the call site at `:419` from `await commit(goalId, goal.competencyId, plan)` to:

```ts
      const written = await writePlan(goalId, goal.competencyId, plan);
```

Then prune the now-unused imports from `:28-43`: `desc` and `revalidatePath` and `uuid` are used only by the code just removed — remove each one that `npm run lint` reports as unused, and keep the rest (`and`, `asc`, `eq`, `inArray`, `isNull` are still used by `loadContext`).

- [ ] **Step 3: Verify nothing moved**

Run: `npx tsc --noEmit && npm run lint`
Expected: both clean, no unused-import warnings.

- [ ] **Step 4: Prove the goal page still writes**

With the dev server up, open a throwaway goal at `/career/admin/goal/<id>`, press **Break this down with Claude**, accept the plan, and confirm the milestones appear in the tree with tasks under them and the progress bar's denominator grows.

- [ ] **Step 5: Commit**

```bash
git add src/lib/career/writePlan.ts "src/app/api/career/goals/[id]/plan/route.ts"
git commit -m "refactor(career): share the plan writer between routes"
```

---

### Task 5: `action: 'suggest'`

**Files:**
- Modify: `src/app/api/career/quick-add/route.ts` — imports `:16-33`, new constants near `:94`, new branch after the `parse` branch (`:376`)

**Interfaces:**
- Consumes: Task 1's `askClaudeCli({ tools, maxTurns, timeoutMs })`; Task 3's `suggestContext`, `suggestSystemPrompt`, `suggestUserPrompt`, `coerceSources`.
- Produces: `POST { action: 'suggest', draft, note? }` → `{ ok: true, plan: GeneratedPlan, sources: PlanSource[] }` on success; `{ ok: false, error, message }` with status 400 (ineligible draft) or 503 (model) otherwise.

- [ ] **Step 1: Add the imports and constants**

Add to the import block at `:16-33`:

```ts
import { coercePlan, normaliseNote } from '@/app/career/_components/GoalDetail/plan';
import {
  coerceSources,
  suggestContext,
  suggestSystemPrompt,
  suggestUserPrompt,
} from '@/app/career/_components/QuickAdd/suggest';
```

Add beneath `PARSE_TIMEOUT_MS` at `:94`:

```ts
/**
 * Suggesting is a different animal from parsing and gets its own budget.
 *
 * A search is two round trips to the model with a web fetch between them, and it
 * is opt-in: nobody is waiting on this to capture anything, because the form is
 * already on the screen and already saveable. Ninety seconds was tuned for a
 * single answer; a searched plan wants twice that before it is worth giving up.
 */
const SUGGEST_TIMEOUT_MS = 150_000;

/** A search, a read, an answer — and headroom for a second search. */
const SUGGEST_MAX_TURNS = 6;
```

- [ ] **Step 2: Add the branch**

Insert immediately after the `parse` branch closes at `:376`:

```ts
  if (input.action === 'suggest') {
    // The draft is re-coerced like every other client payload, then asked whether
    // it is even the sort of thing that gets suggestions.
    const context = suggestContext(coerceDraft(input.draft, today));
    if (!context) {
      return Response.json(
        {
          ok: false,
          error: 'not_suggestable',
          message: 'Suggestions are only offered for a goal that has a title.',
        },
        { status: 400 },
      );
    }

    const note = typeof input.note === 'string' ? normaliseNote(input.note) : '';

    try {
      const text = await askClaudeCli({
        model: CLAUDE.model,
        system: suggestSystemPrompt(),
        prompt: suggestUserPrompt(context, note),
        // The one place in this app that grants a tool. See lib/career/claudeCli.ts.
        tools: ['WebSearch'],
        maxTurns: SUGGEST_MAX_TURNS,
        timeoutMs: SUGGEST_TIMEOUT_MS,
      });

      // One parse, two readings of it: the plan, and the links it says it opened.
      // Both are coerced — this is the trust boundary, even though nothing here
      // writes, because both go straight to a screen.
      const raw = extractJson(text);
      return Response.json({ ok: true, plan: coercePlan(raw), sources: coerceSources(raw) });
    } catch (error) {
      console.error('career/quick-add: suggest failed', error);

      // Same reasoning as the parse path: a missing binary is every deployed
      // build, not an incident, so it never raises an alert.
      if (!isCliMissing(error)) after(() => notifyClaudeParseFailure(error));

      const [code, message] = describeSuggestFailure(error);
      return Response.json({ ok: false, error: code, message }, { status: 503 });
    }
  }
```

And the failure describer, next to the constants:

```ts
/**
 * Why a suggestion did not happen, in words. Every one of these is recoverable by
 * doing nothing: the form underneath is filled in and the goal still saves.
 */
function describeSuggestFailure(error: unknown): [code: string, message: string] {
  if (isCliMissing(error)) {
    return [
      'cli_missing',
      'Suggestions run through the Claude Code CLI, which only exists on the machine ' +
        'you develop on — not on this deployment.',
    ];
  }
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return ['timed_out', 'Claude took too long looking this up. Save the goal and try from its page.'];
  }
  return ['model_failed', 'Claude could not draft a plan just now. The goal still saves without one.'];
}
```

- [ ] **Step 3: Exercise it**

With the dev server up and an admin cookie in `$C`:

```bash
curl -s -b "$C" -X POST http://localhost:3000/api/career/quick-add \
  -H 'content-type: application/json' \
  -d '{"action":"suggest","draft":{"kind":"goal","title":"Pass the AWS solutions architect exam","why":"The team waits on me for infrastructure calls","competencyId":"technical_judgment","horizonType":"quarterly","horizonValue":"2026-Q4"}}' \
  | python3 -m json.tool
```
Expected: `ok: true`, 3–5 milestones with tasks, and a `sources` array of real `https://` links. Takes 10–30s.

Then the ineligible case:

```bash
curl -s -b "$C" -X POST http://localhost:3000/api/career/quick-add \
  -H 'content-type: application/json' \
  -d '{"action":"suggest","draft":{"kind":"win","title":"Shipped it"}}'
```
Expected: 400, `"error": "not_suggestable"`.

Confirm in the database that **nothing was written** by either call:

```bash
curl -s -b "$C" http://localhost:3000/api/career/goals | python3 -c 'import sys,json;print(len(json.load(sys.stdin)["goals"]),"goals")'
```
Expected: the same count as before the calls.

- [ ] **Step 4: Commit**

```bash
git add src/app/api/career/quick-add/route.ts
git commit -m "feat(career): quick-add can ask claude for a searched plan"
```

---

### Task 6: `commit` writes the approved plan with the goal

**Files:**
- Modify: `src/app/api/career/quick-add/route.ts:254-339` (the `commit` helper), `:378-395` (the `commit` branch)

**Interfaces:**
- Consumes: Task 4's `writePlan`; `coercePlan` (already imported in Task 5).
- Produces: `POST { action: 'commit', draft, plan? }` → `{ ok: true, kind, id, milestones, tasks }`.

- [ ] **Step 1: Take a plan in the helper**

Change the signature at `:254` and the goal branch at `:272-298`:

```ts
async function commit(
  draft: QuickAddDraft,
  plan: GeneratedPlan,
): Promise<{ kind: string; id: string; milestones: number; tasks: number }> {
```

Every existing `return` in that function gains `milestones: 0, tasks: 0` — the win, milestone and task branches write one row and never a plan. In the goal branch, after the `db.insert(goals)` call and before its `return`:

```ts
    // The plan the person actually ticked, written under the goal that now exists.
    // Second, never first: a goal with no milestones is a normal goal, whereas
    // milestones with no goal are not rows this schema can hold.
    const written =
      plan.milestones.length > 0
        ? await writePlan(id, draft.competencyId, plan)
        : { milestones: 0, tasks: 0 };

    return { kind: 'goal', id, ...written };
```

Add the imports:

```ts
import { writePlan } from '@/lib/career/writePlan';
import { coercePlan, normaliseNote, type GeneratedPlan } from '@/app/career/_components/GoalDetail/plan';
```
(merging with the import Task 5 added).

- [ ] **Step 2: Pass it from the branch**

In the `commit` branch at `:378-395`, between the blocker check and the `try`:

```ts
    // Coerced exactly like the draft beside it, and for the same reason: this has
    // been through an editing panel in a browser and is a suggestion, not a fact.
    // A plan sent with anything other than a goal is dropped rather than refused —
    // the capture is what matters, and there is nowhere to put milestones.
    const plan = draft.kind === 'goal' ? coercePlan(input.plan) : { milestones: [] };
```

and change the call to `const result = await commit(draft, plan);`.

- [ ] **Step 3: Verify the whole write**

```bash
curl -s -b "$C" -X POST http://localhost:3000/api/career/quick-add \
  -H 'content-type: application/json' \
  -d '{"action":"commit","draft":{"kind":"goal","title":"E2E plan commit","why":"Checking the goal and its plan land together","competencyId":"technical_judgment"},"plan":{"milestones":[{"title":"First checkpoint","tasks":[{"title":"A task","effort":"S"}]},{"title":"Second checkpoint","tasks":[]}]}}' \
  | python3 -m json.tool
```
Expected: `{ ok: true, kind: "goal", id: "...", milestones: 2, tasks: 1 }`.

Open `/career/admin/goal/<that id>`: both milestones in order, the task under the first, `sortOrder` starting at 0. Then delete the throwaway goal from its edit form.

Also confirm the old shape still works — a commit with no `plan` key at all must answer `milestones: 0, tasks: 0` and write exactly one goal.

- [ ] **Step 4: Commit**

```bash
git add src/app/api/career/quick-add/route.ts
git commit -m "feat(career): quick-add commits a goal and its approved plan together"
```

---

### Task 7: Share the review rows

**Files:**
- Create: `src/app/career/_components/PlanReview/ReviewRows.tsx`
- Modify: `src/app/career/_components/GoalDetail/GeneratePlan.tsx:66-229` (delete), `:33-47` (imports)

**Interfaces:**
- Consumes: `ReviewMilestone`, `PLAN_LIMITS` from `../GoalDetail/plan`; `Check` from `../GoalDetail/AddForms`; `EFFORTS`, `Effort` from `@/lib/career/types`.
- Produces: `ReviewRows` (named export) with props `{ review: readonly ReviewMilestone[]; busy: boolean; onToggleMilestone(id); onToggleTask(milestoneId, taskId); onRenameMilestone(id, title); onRenameTask(milestoneId, taskId, title); onEffort(milestoneId, taskId, effort) }`, and `type ReviewRowsProps`.

A pure move. `Tick`, `EffortPicker` and `ReviewRows` (`GeneratePlan.tsx:66-229`) depend on nothing declared in that file — only on those four imported symbols — so they relocate unchanged.

- [ ] **Step 1: Create the shared module**

Create `src/app/career/_components/PlanReview/ReviewRows.tsx` beginning with:

```tsx
'use client';

/**
 * The rows a generated plan is approved in: a checkbox, an editable title, and an
 * effort picker per task.
 *
 * Fully controlled and stateless. Every caller holds its own `ReviewMilestone[]`
 * and its own `busy`, which is what lets the goal page and quick-add show the
 * identical list while committing it through completely different routes.
 *
 * It lives here rather than inside `GoalDetail/GeneratePlan.tsx`, where it was
 * written, because the second caller is a sheet in a different tree. Two copies
 * of this list would drift within a month, and the drift would land on the one
 * screen where a person is deciding what is true about their own work.
 */

import { EFFORTS, type Effort } from '@/lib/career/types';
import { Check } from '../GoalDetail/AddForms';
import { PLAN_LIMITS, type ReviewMilestone } from '../GoalDetail/plan';
```

Then paste `Tick` (`:66-99`), `EffortPicker` (`:101-134`) and `ReviewRows` (`:138-229`) verbatim, changing only the `ReviewRows` declaration to a named export and giving its props a name:

```tsx
export type ReviewRowsProps = {
  review: readonly ReviewMilestone[];
  busy: boolean;
  onToggleMilestone: (id: string) => void;
  onToggleTask: (milestoneId: string, taskId: string) => void;
  onRenameMilestone: (id: string, title: string) => void;
  onRenameTask: (milestoneId: string, taskId: string, title: string) => void;
  onEffort: (milestoneId: string, taskId: string, effort: Effort) => void;
};

export function ReviewRows({
  review,
  busy,
  onToggleMilestone,
  onToggleTask,
  onRenameMilestone,
  onRenameTask,
  onEffort,
}: ReviewRowsProps) {
```

`Tick` and `EffortPicker` stay module-private.

- [ ] **Step 2: Delete the originals and import instead**

Remove `GeneratePlan.tsx:66-229` entirely. In its import block (`:33-47`):
- change `import { EFFORTS, type Effort } from '@/lib/career/types';` to `import type { Effort } from '@/lib/career/types';`
- drop `Check` from the `./AddForms` import, keeping `areaClass`, `Close`, `filledClass`, `ghostClass`, `outlinedClass`
- drop `PLAN_LIMITS` from the `./plan` import, keeping `coercePlan`, `countSelected`, `selectedPlan`, `toReview`, `type ReviewMilestone`
- add `import { ReviewRows } from '../PlanReview/ReviewRows';`

The render site at `:461-477` does not change — same component name, same props.

- [ ] **Step 3: Verify the move changed nothing**

Run: `npx tsc --noEmit && npm run lint`
Expected: clean, and in particular no "declared but never read" on `EFFORTS`, `Check` or `PLAN_LIMITS`.

Then open a goal page, press **Break this down with Claude**, and confirm the rows render identically: ticking a milestone greys its tasks and strikes the title, the S/M/L picker works, and the commit button counts correctly.

- [ ] **Step 4: Commit**

```bash
git add src/app/career/_components/PlanReview/ReviewRows.tsx src/app/career/_components/GoalDetail/GeneratePlan.tsx
git commit -m "refactor(career): share the plan review rows between screens"
```

---

### Task 8: The quick-add panel

**Files:**
- Modify: `src/app/career/_components/QuickAdd/QuickAdd.tsx` — imports `:29-43`, state `:152-158`, `reset` `:160-165`, the goal-options effect `:169-186`, `save` `:264-292`, the confirm body (inside `:373-677`), the footer label `:743-749`

**Interfaces:**
- Consumes: Task 7's `ReviewRows`; Task 3's `PlanSource`; `toReview`, `selectedPlan`, `countSelected`, `coercePlan`, `type ReviewMilestone` from `../GoalDetail/plan`; Task 2's `suggest` flag on the `GET`; Task 5's `action: 'suggest'`; Task 6's `plan` on commit.
- Produces: nothing downstream.

- [ ] **Step 1: Imports and state**

Add to the imports at `:29-43`:

```tsx
import { v4 as uuid } from 'uuid';

import {
  coercePlan,
  countSelected,
  selectedPlan,
  toReview,
  type ReviewMilestone,
} from '../GoalDetail/plan';
import { ReviewRows } from '../PlanReview/ReviewRows';
import type { PlanSource } from './suggest';
```

Add beside the existing state at `:152-158`:

```tsx
/* The suggestion step. Deliberately NOT folded into `Phase`: that union drives the
   Save button's label and the whole sheet's busy state, and searching must leave
   both alone — the goal is saveable the entire time this is running. */
const [canSuggest, setCanSuggest] = useState(false);
const [suggesting, setSuggesting] = useState(false);
const [review, setReview] = useState<ReviewMilestone[]>([]);
const [sources, setSources] = useState<PlanSource[]>([]);
const [suggestError, setSuggestError] = useState<string | null>(null);
const [note, setNote] = useState('');
```

Extend `reset` at `:160-165` so nothing survives a close:

```tsx
const reset = useCallback(() => {
  setText('');
  setPhase({ kind: 'typing' });
  setDraft(emptyDraft(browserToday()));
  setError(null);
  // Suggestions belong to the capture that asked for them. Reopening the sheet to
  // find the last goal's plan attached to a blank draft would be a data-loss bug
  // wearing a helpful hat.
  setReview([]);
  setSources([]);
  setSuggestError(null);
  setSuggesting(false);
  setNote('');
}, []);
```

In the goal-options effect at `:169-186`, read the new flag from the same response — alongside the existing `setGoalOptions(...)`:

```tsx
setCanSuggest(body.suggest === true);
```
widening that response's type to `{ goals?: GoalOption[]; suggest?: boolean }`.

- [ ] **Step 2: The request**

Add next to `runParse`:

```tsx
/**
 * Ask for a plan. Ten to thirty seconds, because it searches — which is why it is
 * a button rather than part of the parse, and why nothing else on the sheet is
 * disabled while it runs. Writes nothing: the route's `suggest` action is
 * read-only, so the worst outcome here is a wasted wait.
 */
const suggest = useCallback(async () => {
  setSuggesting(true);
  setSuggestError(null);

  try {
    const response = await fetch('/api/career/quick-add', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'suggest', draft, note: note.trim() }),
    });
    const body = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      plan?: unknown;
      sources?: PlanSource[];
      message?: string;
    };

    if (!response.ok || body.ok !== true) {
      setSuggestError(body.message ?? 'Claude could not draft a plan just now.');
      return;
    }

    const rows = toReview(coercePlan(body.plan), () => uuid());
    if (rows.length === 0) {
      setSuggestError('Claude had nothing to suggest for this one. Save it and break it down later.');
      return;
    }

    setReview(rows);
    setSources(Array.isArray(body.sources) ? body.sources : []);
  } catch {
    setSuggestError('No connection, so nothing was suggested.');
  } finally {
    setSuggesting(false);
  }
}, [draft, note]);
```

And the five row mutators, which `ReviewRows` requires — copy them verbatim from `GeneratePlan.tsx:344-394` (`toggleMilestone`, `toggleTask`, `renameMilestone`, `renameTask`, `setEffort`), deleting the `setError(null)` line inside `toggleMilestone`, which belongs to that screen's error model rather than this one's.

- [ ] **Step 3: The panel**

Inside the confirm body, immediately after the goal-only field block that ends at `:571` (so it is last before the error paragraph at `:672`), and gated exactly as that block is:

```tsx
{draft.kind === 'goal' && canSuggest ? (
  <div className="flex flex-col gap-2 border-t border-rule pt-4">
    {review.length === 0 ? (
      <>
        <button
          type="button"
          onClick={suggest}
          disabled={suggesting || !draft.title.trim()}
          className="h-11 w-full rounded-md border border-rule bg-surface px-4 text-[14px] text-ink transition-colors hover:border-rule-strong disabled:cursor-not-allowed disabled:opacity-40 sm:h-9 sm:w-auto sm:self-start sm:text-[13px]"
        >
          {suggesting ? 'Looking it up…' : 'Suggest milestones'}
        </button>
        <p className="m-0 text-[12px] leading-snug text-ink-faint">
          {suggesting
            ? 'Searching for what this actually involves. Ten to thirty seconds — the goal saves without it.'
            : 'Optional. Claude searches, then suggests milestones you can edit or untick.'}
        </p>
      </>
    ) : (
      <>
        <ReviewRows
          review={review}
          busy={busy}
          onToggleMilestone={toggleMilestone}
          onToggleTask={toggleTask}
          onRenameMilestone={renameMilestone}
          onRenameTask={renameTask}
          onEffort={setEffort}
        />

        {sources.length > 0 ? (
          /* What it read, not what it proved. These are shown so a suggestion can
             be checked before it is accepted — they are never written to the
             evidence fields, which mean something else entirely. */
          <p className="m-0 text-[11.5px] leading-[1.5] text-ink-faint">
            Read while drafting:{' '}
            {sources.map((source, index) => (
              <span key={source.url}>
                {index > 0 ? ', ' : ''}
                <a
                  href={source.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="underline underline-offset-2 hover:text-ink-muted"
                >
                  {source.title}
                </a>
              </span>
            ))}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <input
            value={note}
            onChange={(event) => setNote(event.target.value)}
            disabled={suggesting}
            maxLength={300}
            placeholder="Steer it — what to include, what to skip"
            aria-label="What to steer the next suggestion towards"
            className={inputClass}
          />
          <button
            type="button"
            onClick={suggest}
            disabled={suggesting}
            className="h-11 shrink-0 rounded-md border border-rule bg-surface px-3 text-[13px] text-ink-muted transition-colors hover:border-rule-strong hover:text-ink disabled:opacity-40 sm:h-9 sm:text-[12.5px]"
          >
            {suggesting ? 'Looking it up…' : 'Suggest again'}
          </button>
        </div>
      </>
    )}

    {suggestError ? (
      <p role="alert" className="m-0 text-[12.5px] leading-[1.45] text-overdue">
        {suggestError}
      </p>
    ) : null}
  </div>
) : null}
```

- [ ] **Step 4: Save it with the goal**

In `save` at `:264-292`, compute the plan and send it:

```tsx
const plan = draft.kind === 'goal' ? selectedPlan(review) : { milestones: [] };
```

changing the fetch body to `JSON.stringify({ action: 'commit', draft, plan })`, and the success notification so it says what actually landed:

```tsx
const added = plan.milestones.length;
chrome?.notify(
  added > 0
    ? `Logged “${draft.title}” with ${added} milestone${added === 1 ? '' : 's'}`
    : `Logged “${draft.title}”`,
);
```

And the button label at `:743-749`, so the count is visible before the press:

```tsx
{phase.kind === 'parsing'
  ? 'Reading'
  : phase.kind === 'saving'
    ? 'Saving'
    : confirming
      ? selected.milestones > 0
        ? `Log it + ${selected.milestones + selected.tasks}`
        : 'Log it'
      : 'Continue'}
```

with, beside the other derived values near `:300`:

```tsx
const selected = useMemo(() => countSelected(review), [review]);
```
adding `useMemo` to the React import at `:29`.

- [ ] **Step 5: Drive it**

Run `npm run dev`, open quick-add, type *"Pass the AWS solutions architect exam so the team stops waiting on me for infrastructure calls"*, press Continue, then **Suggest milestones**. Confirm, in order:

1. The rows arrive with sources under them, and the Save button now reads `Log it + N`.
2. Editing a milestone title, unticking one task and unticking a whole milestone each change N.
3. The footer buttons stay pinned at the bottom of the sheet at phone width (375px) with the rows scrolling above them.
4. Pressing Cancel and reopening shows an empty sheet with no rows left over.
5. Saving writes the goal and exactly the ticked rows, and lands on a goal page that shows them.

- [ ] **Step 6: Commit**

```bash
git add src/app/career/_components/QuickAdd/QuickAdd.tsx
git commit -m "feat(career): suggest, review and save a plan from quick add"
```

---

### Task 9: Whole-feature verification

**Files:** none modified unless a check fails.

- [ ] **Step 1: The full gate**

Run: `npx tsc --noEmit && npm run lint && npm run check`
Expected: tsc silent, lint clean, every check script `ok`.

- [ ] **Step 2: The deployed shape**

Start the server with a PATH that has no `claude` on it (`PATH=/usr/bin:/bin npm run dev`), open quick-add on a goal draft, and confirm **the button is absent entirely** — not present-and-broken. Then confirm the goal still captures and saves normally.

- [ ] **Step 3: The read-only promise**

Count the goals, run three `suggest` calls (one good, one on a win draft, one with the server's model unreachable), count again. Expected: identical counts, no milestones, no tasks.

- [ ] **Step 4: Commit anything the gate changed**

```bash
git add -A
git commit -m "chore(career): verification fixes for quick-add suggestions"
```

---

## Self-review

**Spec coverage.** Every section of the design maps to a task: the route's `suggest` and `commit` (Tasks 5, 6), the shared `writePlan` (Task 4), the CLI opt-in and header correction (Task 1), availability and hiding the affordance (Tasks 2, 9), the shared panel (Tasks 7, 8), the prompt and the display-only sources (Tasks 3, 8), failure behaviour (Tasks 5, 8), and verification (Tasks 1, 3, 9).

**Type consistency.** `writePlan(goalId, competencyId, plan)` is produced in Task 4 and consumed with that exact arity in Tasks 4 and 6. `ReviewRows`'s seven props are produced in Task 7 and passed in full in Task 8. `suggestContext`/`coerceSources`/`suggestSystemPrompt`/`suggestUserPrompt` are produced in Task 3 and consumed in Task 5 under those names. `buildCliArgs`'s parameter object matches between Task 1's implementation and its assertions.

**One deviation from the spec, deliberate:** the spec said new assertions would go in `scripts/check-career-plan.ts`; this plan creates `scripts/check-career-suggest.ts` instead, because that file is about `plan.ts`'s coercion and the new assertions are about the CLI and the suggestion context. The spec has been updated to match.
