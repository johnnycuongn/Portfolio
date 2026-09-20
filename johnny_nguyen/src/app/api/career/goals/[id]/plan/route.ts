/**
 * POST /api/career/goals/[id]/plan — break a goal down with Claude, then commit it.
 *
 * Two actions, and the split between them is the whole design:
 *
 *   action: 'generate'   read-only, always. Asks Sonnet for 3–5 milestones with a
 *                        couple of tasks each and hands them back. Writes nothing,
 *                        ever, whatever comes out of the model.
 *   action: 'commit'     inserts the plan the person actually approved, after
 *                        re-coercing it server-side.
 *
 * Generating cannot write, so a bad plan costs a glance. That is what lets the
 * panel offer "Regenerate" as a cheap button rather than as a thing you think twice
 * about, and it is the same contract quick-add runs on.
 *
 * **No Gemini/Groq fallback here, unlike quick-add.** Quick-add's fallback chain
 * exists to keep a promise — the form opens even with every model down, because
 * your typed text alone is enough to fill it. There is no equivalent promise to
 * keep here: a failed generation degrades to nothing useful, so it fails honestly
 * with a sentence and a Retry rather than quietly handing over a worse plan from a
 * smaller model. Nothing is lost by that — the two add forms underneath are exactly
 * where they were.
 *
 * Both actions are admin-gated, generating included. An ungated generate endpoint
 * is a free model-quota tap for anyone holding the URL.
 */

import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { after } from 'next/server';

import { notifyClaudeParseFailure } from '@/lib/career/alerts';
import { adminOnly } from '@/lib/career/auth';
import { askClaudeCli, isCliMissing } from '@/lib/career/claudeCli';
import { db } from '@/lib/db';
import { goals, milestones, tasks } from '@/lib/db/schema';
import { horizonLabel } from '@/lib/career/horizon';
import { writePlan } from '@/lib/career/writePlan';
import {
  coercePlan,
  normaliseNote,
  type GeneratedPlan,
} from '@/app/career/_components/GoalDetail/plan';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/* ------------------------------------------------------------------- the model */

/**
 * Sonnet, reached through the local Claude Code CLI rather than the HTTP API — see
 * `lib/career/claudeCli.ts` for why the subscription token cannot call `/v1/messages`
 * from here, and for what that costs in a deployed build.
 *
 * There is no `effort` knob on this path: the CLI does not expose one. Generating a
 * plan was worth `high` on the API, and losing that is the real price of the CLI
 * route — the model still answers well, it just is not being told to take its time.
 */
const CLAUDE = { model: 'claude-sonnet-5' } as const;

/* -------------------------------------------------------------------- context */

type GoalContext = {
  title: string;
  why: string;
  kind: string;
  competencyId: string;
  horizon: string;
  parent: { title: string; why: string } | null;
  existing: { title: string; tasks: string[] }[];
};

function systemPrompt(): string {
  return [
    'You break a career goal into milestones, and each milestone into a few tasks.',
    'Reply with one JSON object and nothing else. No prose, no code fences.',
    '',
    'Shape:',
    '  { "milestones": [ { "title": string, "tasks": [ { "title": string, "effort": "S"|"M"|"L" } ] } ] }',
    '',
    'Rules:',
    '  - 3 to 5 milestones. Each one a checkpoint worth telling someone about —',
    '    something with a visible result, not a phase of work like "research" or "planning".',
    '  - 2 to 4 tasks per milestone. A task is one sitting to a week of work.',
    '  - Order the milestones so each one is possible once the one before it is done.',
    '  - Titles under 60 characters, phrased as outcomes, in plain words.',
    '    Good: "Ship the API to staging". Bad: "Phase 2: Implementation & Deployment".',
    '  - No leading numbers, no "Milestone 1:", no trailing full stops.',
    '  - effort: "S" a sitting, "M" a few days, "L" a week or more. Default "M".',
    '  - No dates anywhere. Never invent a deadline.',
    '',
    'You will be shown any milestones the goal already has, with their tasks.',
    'Continue the plan from there: never restate work that is already listed, and',
    'never produce a milestone that merely rewords one of them. If the existing',
    'milestones already cover the goal end to end, return fewer — or none at all,',
    'as {"milestones": []}. Returning nothing is a valid and useful answer.',
  ].join('\n');
}

/**
 * The goal, as the model sees it.
 *
 * The parent goal is included when there is one because a child goal's why-line is
 * usually written assuming its parent — "so the migration can start" only says what
 * it means next to the migration. The existing milestones are included so the model
 * continues a plan rather than restating it, which is the difference between the
 * button being useful once and being useful every time.
 */
function userPrompt(context: GoalContext, note: string): string {
  const lines = [
    `Goal: ${context.title}`,
    `Why: ${context.why}`,
    `Kind: ${context.kind}`,
    `Horizon: ${context.horizon}`,
  ];

  if (context.parent) {
    lines.push('', `This goal rolls up into: ${context.parent.title}`);
    if (context.parent.why) lines.push(`That parent exists because: ${context.parent.why}`);
  }

  if (context.existing.length > 0) {
    lines.push('', 'Milestones this goal already has, in order:');
    for (const milestone of context.existing) {
      lines.push(`  - ${milestone.title}`);
      for (const task of milestone.tasks) lines.push(`      · ${task}`);
    }
    lines.push('', 'Continue from these. Do not repeat or reword any of them.');
  } else {
    lines.push('', 'This goal has no milestones yet. Plan it from the start.');
  }

  if (note) {
    // Last, and labelled: it is the one instruction in here written by the person
    // rather than assembled from a row, and it should win where the two disagree.
    // Indented rather than interpolated into the label, because a note long enough
    // to have its own paragraphs would otherwise read as more prompt sections.
    lines.push('', 'What I want from this plan, in my own words:');
    for (const line of note.split('\n')) lines.push(`  ${line}`);
  }

  return lines.join('\n');
}

function extractJson(raw: string): unknown {
  const withoutFence = raw.replace(/```(?:json)?/gi, '').trim();
  const start = withoutFence.indexOf('{');
  const end = withoutFence.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(withoutFence.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** Throws on any failure. The caller turns that into a sentence and an alert. */
async function generate(context: GoalContext, note: string): Promise<GeneratedPlan> {
  const text = await askClaudeCli({
    model: CLAUDE.model,
    system: systemPrompt(),
    prompt: userPrompt(context, note),
  });

  // An empty plan is a state the panel already knows how to show, so a decline or
  // an unparseable answer lands there rather than as an error.
  return coercePlan(extractJson(text));
}

/* -------------------------------------------------------------------- helpers */

function fail(status: number, error: string, message: string): Response {
  return Response.json({ ok: false, error, message }, { status });
}

/**
 * Why the generation failed, as a code and a sentence the panel shows verbatim.
 *
 * Kept as three cases because the right *next move* differs, and "something went
 * wrong" would hide that. A missing CLI is permanent for this deployment and there
 * is no point offering a retry; a timeout is worth pressing again; anything else is
 * worth one more try before giving up on it.
 */
function describeFailure(error: unknown): [code: string, message: string] {
  if (isCliMissing(error)) {
    return [
      'cli_missing',
      'Plan generation runs through the Claude Code CLI, which only exists on the ' +
        'machine you develop on — not on this deployment. Add the milestones by hand below.',
    ];
  }

  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return ['timed_out', 'Claude took too long to answer. Press Generate to try again.'];
  }

  return [
    'model_failed',
    'Claude could not draft a plan just now. Try again, or add the milestones by hand below.',
  ];
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await request.json();
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    /* fall through */
  }
  return {};
}

/** Everything the prompt needs, in three round trips. Null when the goal is gone. */
async function loadContext(goalId: string): Promise<GoalContext | null> {
  const [goal] = await db.select().from(goals).where(eq(goals.id, goalId)).limit(1);
  if (!goal) return null;

  const [existingMilestones, parentRows] = await Promise.all([
    db
      .select({ id: milestones.id, title: milestones.title })
      .from(milestones)
      // Archived milestones are left out: this list is what the model is told the
      // goal already holds, and a row you have put out of sight is not something
      // it should go on building from.
      .where(and(eq(milestones.goalId, goalId), isNull(milestones.archivedAt)))
      .orderBy(asc(milestones.sortOrder), asc(milestones.createdAt)),
    goal.parentGoalId
      ? db
          .select({ title: goals.title, why: goals.why })
          .from(goals)
          .where(eq(goals.id, goal.parentGoalId))
          .limit(1)
      : Promise.resolve([] as { title: string; why: string }[]),
  ]);

  // One query for every existing milestone's tasks rather than one per milestone.
  const milestoneIds = existingMilestones.map((m) => m.id);
  const existingTasks =
    milestoneIds.length > 0
      ? await db
          .select({ milestoneId: tasks.milestoneId, title: tasks.title })
          .from(tasks)
          .where(
            and(
              eq(tasks.goalId, goalId),
              inArray(tasks.milestoneId, milestoneIds),
              isNull(tasks.archivedAt),
            ),
          )
          .orderBy(asc(tasks.createdAt))
      : [];

  const byMilestone = new Map<string, string[]>();
  for (const task of existingTasks) {
    if (!task.milestoneId) continue;
    const list = byMilestone.get(task.milestoneId);
    if (list) list.push(task.title);
    else byMilestone.set(task.milestoneId, [task.title]);
  }

  return {
    title: goal.title,
    why: goal.why,
    kind: goal.kind,
    competencyId: goal.competencyId,
    horizon: horizonLabel(goal),
    parent: parentRows[0] ?? null,
    existing: existingMilestones.map((milestone) => ({
      title: milestone.title,
      tasks: byMilestone.get(milestone.id) ?? [],
    })),
  };
}

/* --------------------------------------------------------------------- routes */

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const denied = await adminOnly();
  if (denied) return denied;

  const { id: goalId } = await context.params;
  if (!goalId) return fail(400, 'missing_goal', 'No goal in the URL.');

  const body = await readBody(request);

  /* ------------------------------------------------------------- generate */

  if (body.action === 'generate') {
    // No availability precheck: there is no env var that says whether `claude` is
    // on PATH, and the only honest test is to run it. `describeFailure` turns the
    // absence into `cli_missing`, which explains itself.
    // Uncapped, and its line breaks are kept. A long steer is usually a list of
    // things to include and avoid, and flattening that to one line was throwing
    // away the shape the person wrote it in. Only runs of blank lines and trailing
    // spaces are tidied, so nothing they typed is dropped.
    const note = typeof body.note === 'string' ? normaliseNote(body.note) : '';

    let goalContext: GoalContext | null;
    try {
      goalContext = await loadContext(goalId);
    } catch (error) {
      console.error('career/plan: context load failed', error);
      return fail(503, 'unavailable', 'Could not read the goal just now. Try again in a moment.');
    }
    if (!goalContext) return fail(404, 'not_found', 'That goal no longer exists.');

    try {
      const plan = await generate(goalContext, note);
      return Response.json({ ok: true, plan });
    } catch (error) {
      console.error('career/plan: generate failed', error);
      // Same alert quick-add uses: an expired OAuth token is the likeliest cause
      // of both, and it is throttled internally, so calling it per failure is the
      // intended usage. `after` keeps the email off the person's wait.
      after(() => notifyClaudeParseFailure(error));

      return fail(503, ...describeFailure(error));
    }
  }

  /* --------------------------------------------------------------- commit */

  if (body.action === 'commit') {
    // Re-coerced server-side. The client's plan has been through an editing panel
    // and is a suggestion, never trusted — this is the trust boundary, and it caps
    // the row counts as well as cleaning the titles.
    const plan = coercePlan(body.plan);
    if (plan.milestones.length === 0) {
      return fail(400, 'empty_plan', 'Nothing was ticked, so nothing was added.');
    }

    try {
      const [goal] = await db
        .select({ id: goals.id, competencyId: goals.competencyId })
        .from(goals)
        .where(eq(goals.id, goalId))
        .limit(1);
      if (!goal) return fail(404, 'not_found', 'That goal no longer exists.');

      const written = await writePlan(goalId, goal.competencyId, plan);
      return Response.json({ ok: true, ...written }, { status: 201 });
    } catch (error) {
      console.error('career/plan: commit failed', error);
      return fail(500, 'server_error', 'The plan did not save, so nothing was added.');
    }
  }

  return fail(400, 'unknown_action', 'Expected action "generate" or "commit".');
}
