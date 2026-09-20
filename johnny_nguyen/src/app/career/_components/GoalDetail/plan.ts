/**
 * The generated plan's shared shape: what Claude is asked to produce, what the
 * review panel renders, and what the route writes. One type, three places — the
 * same arrangement `QuickAdd/draft.ts` uses, and for the same reason.
 *
 * Pure and dependency-free. Imported by the client panel, by the route handler and
 * by `scripts/check-career-plan.ts`, so it must not reach for `node:` anything, for
 * drizzle, or for React.
 *
 * The contract the feature rests on: **generating never writes.** The route hands
 * back a plan, the panel lets you untick and re-word every line of it, and only an
 * explicit commit of what survived that pass inserts anything. A model that returns
 * six milestones you did not want costs six unticks, not six rows to go and delete.
 *
 * Which is also why `coercePlan` is deliberately forgiving rather than strict. It
 * runs twice — once on the way out of the model, once on the way into the database
 * with the client's edits, where it is a trust boundary and not a convenience. A
 * plan that arrives half-malformed should lose the malformed parts and keep the
 * rest, because the person is about to read every line anyway.
 */

import { isEffort, type Effort } from '@/lib/career/types';

/* --------------------------------------------------------------------- limits */

/**
 * What a plan may contain. These are ceilings, not targets — the prompt asks for
 * 3–5 milestones of 2–4 tasks, and these exist so that a model which ignores that
 * cannot hand the panel ninety rows or the transaction ninety inserts.
 *
 * `TITLE_MAX` is 300 to match `reqText(body, 'title', 300)` in the milestone and
 * task routes: a title this module lets through must be one those routes would
 * also accept, or committing a plan would fail on a row that looked fine.
 */
export const PLAN_LIMITS = {
  milestones: 8,
  tasksPerMilestone: 8,
  /** Characters. The model is asked for ~60; this is the hard cut. */
  titleMax: 300,
} as const;

/*
 * There is deliberately no ceiling on the steer note. It is the one field here
 * the person writes themselves, for one prompt, on their own machine — a cap on
 * it only ever truncated the half of the instruction that said what to leave out.
 * The prompt goes to the CLI on stdin, so length costs tokens and time, and both
 * of those already fail into a sentence the panel shows.
 */

/* ----------------------------------------------------------------- the note */

/**
 * The steer note as it goes into the prompt.
 *
 * Length is not touched — see the note on `PLAN_LIMITS`. What this does is tidy:
 * line endings normalised, trailing spaces off each line, runs of blank lines
 * closed up to one, trimmed at both ends. Real line breaks survive, because a
 * long steer is usually a list of things to include and avoid and flattening it
 * to a single line threw away the shape the person wrote it in.
 */
export function normaliseNote(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[^\S\n]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/* --------------------------------------------------------------------- shapes */

export type PlanTask = {
  title: string;
  effort: Effort;
};

export type PlanMilestone = {
  title: string;
  tasks: PlanTask[];
};

export type GeneratedPlan = {
  milestones: PlanMilestone[];
};

/**
 * A plan with the panel's per-row state attached.
 *
 * `included` starts true on every row: the common case is accepting most of what
 * came back, so the cheap gesture should be removing the odd line rather than
 * picking the whole plan out one checkbox at a time. `id` is local to the panel —
 * React keys and checkbox labels only, never sent anywhere and never a database id.
 */
export type ReviewTask = PlanTask & {
  id: string;
  included: boolean;
};

export type ReviewMilestone = {
  id: string;
  title: string;
  included: boolean;
  tasks: ReviewTask[];
};

/* ------------------------------------------------------------------ coercion */

function str(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  // Collapse whitespace before measuring: a model that returns a title wrapped
  // over two lines means one title, not a title with a newline in it.
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Strip the numbering a model adds when it is thinking in lists rather than in
 * JSON — `"1. "`, `"2) "`, `"- "`, `"• "`. The title that reaches the tree should
 * read like the ones typed by hand, and the tree already carries the ordering in
 * `sort_order`, so a number in the text is a duplicate of information the row has.
 */
function cleanTitle(value: unknown): string {
  return str(value, PLAN_LIMITS.titleMax).replace(/^(?:[-•*–]|\d+[.)])\s+/, '');
}

function coerceTask(raw: unknown): PlanTask | null {
  // A bare string is accepted as well as `{ title }`: asked for a list of tasks,
  // a model quite reasonably sometimes returns a list of strings.
  if (typeof raw === 'string') {
    const title = cleanTitle(raw);
    return title ? { title, effort: 'M' } : null;
  }
  if (typeof raw !== 'object' || raw === null) return null;

  const input = raw as Record<string, unknown>;
  const title = cleanTitle(input.title);
  if (!title) return null;

  return { title, effort: isEffort(input.effort) ? input.effort : 'M' };
}

function coerceMilestone(raw: unknown): PlanMilestone | null {
  if (typeof raw !== 'object' || raw === null) return null;

  const input = raw as Record<string, unknown>;
  const title = cleanTitle(input.title);
  // A milestone with no title is dropped whatever it carries. Its tasks are not
  // rescued onto the goal — they were written to belong under a checkpoint, and
  // silently re-homing work nobody can see the shape of is worse than losing it.
  if (!title) return null;

  const rawTasks = Array.isArray(input.tasks) ? input.tasks : [];
  const tasks: PlanTask[] = [];
  for (const entry of rawTasks) {
    if (tasks.length >= PLAN_LIMITS.tasksPerMilestone) break;
    const task = coerceTask(entry);
    if (task) tasks.push(task);
  }

  return { title, tasks };
}

/**
 * Whatever came back, turned into a plan that is safe to render and safe to
 * insert. Never throws: a model that returns a string, an array, half an object or
 * nothing at all produces an empty plan, and an empty plan is a state the panel
 * knows how to show.
 *
 * Accepts either `{ milestones: [...] }` or a bare array, because both are things
 * a model hands back when asked for a list of milestones.
 */
export function coercePlan(raw: unknown): GeneratedPlan {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'object' && raw !== null && Array.isArray((raw as Record<string, unknown>).milestones)
      ? ((raw as Record<string, unknown>).milestones as unknown[])
      : [];

  const milestones: PlanMilestone[] = [];
  const seen = new Set<string>();

  for (const entry of list) {
    if (milestones.length >= PLAN_LIMITS.milestones) break;
    const milestone = coerceMilestone(entry);
    if (!milestone) continue;

    // Two milestones with the same title are indistinguishable in the tree, and
    // the panel would show them as two identical rows with no way to tell which
    // checkbox is which.
    const key = milestone.title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    milestones.push(milestone);
  }

  return { milestones };
}

/** True when there is nothing worth showing a review panel for. */
export function isEmptyPlan(plan: GeneratedPlan): boolean {
  return plan.milestones.length === 0;
}

/* -------------------------------------------------------------- review state */

/**
 * A generated plan, ready for the panel. Everything ticked, ids assigned.
 *
 * `makeId` is injected rather than imported so this module stays pure and the
 * check script can pass a counter instead of a UUID generator.
 */
export function toReview(plan: GeneratedPlan, makeId: () => string): ReviewMilestone[] {
  return plan.milestones.map((milestone) => ({
    id: makeId(),
    title: milestone.title,
    included: true,
    tasks: milestone.tasks.map((task) => ({
      id: makeId(),
      title: task.title,
      effort: task.effort,
      included: true,
    })),
  }));
}

/**
 * What the panel would actually commit: ticked milestones, each carrying its own
 * ticked tasks, with blank titles dropped.
 *
 * Unticking a milestone takes its tasks with it regardless of their own checkboxes.
 * The panel greys them out to say so, and the rule is the honest one — a task whose
 * milestone is not being created has nowhere to go, and quietly re-homing it onto
 * the goal is a decision the person did not make.
 */
export function selectedPlan(review: readonly ReviewMilestone[]): GeneratedPlan {
  const milestones: PlanMilestone[] = [];

  for (const milestone of review) {
    if (!milestone.included) continue;
    const title = milestone.title.trim().slice(0, PLAN_LIMITS.titleMax);
    if (!title) continue;

    const tasks: PlanTask[] = [];
    for (const task of milestone.tasks) {
      if (!task.included) continue;
      const taskTitle = task.title.trim().slice(0, PLAN_LIMITS.titleMax);
      if (!taskTitle) continue;
      tasks.push({ title: taskTitle, effort: task.effort });
    }

    milestones.push({ title, tasks });
  }

  return { milestones };
}

/** `{ milestones: 2, tasks: 5 }` for what is currently ticked. Drives the button's label. */
export function countSelected(review: readonly ReviewMilestone[]): {
  milestones: number;
  tasks: number;
} {
  const plan = selectedPlan(review);
  return {
    milestones: plan.milestones.length,
    tasks: plan.milestones.reduce((total, milestone) => total + milestone.tasks.length, 0),
  };
}
