'use client';

/**
 * Every write the goal detail screen can make, in one hook.
 *
 * The spec's rule for this screen is "friction scales with rarity", and this file
 * is where that rule is either kept or broken. So:
 *
 *   - Ticking a task is one PATCH and an undo toast. No confirmation, ever.
 *   - Starting a task is one PATCH. No confirmation.
 *   - Adding a milestone or a task is one POST. No confirmation.
 *   - The ONLY thing that asks something of you is evidence on a milestone, and
 *     that lives in EvidenceCapture, not here.
 *
 * Moving a row backwards never removes it: `untickTask` and `reopenMilestone`
 * change a status, and reopening a milestone deliberately leaves its evidence in
 * place — you earned it once.
 *
 * Three things here do destroy something — `deleteTask`, `deleteMilestone` and
 * `deleteGoal` — and they are the exceptions that prove the rule above. Each one
 * is for a row that records an intention you changed your mind about rather than
 * anything you did, none has an undo, and every caller asks twice before it
 * reaches this file.
 *
 * Reads come from the server component. After a successful write this calls
 * `router.refresh()`, so the rendered numbers always come from Postgres rather
 * than from a client-side guess that can drift out of step with the rollup.
 */

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';
import { v4 as uuid } from 'uuid';

import type {
  CompetencyId,
  Effort,
  GoalKind,
  GoalStatus,
  HorizonType,
  IsoDate,
  ItemStatus,
} from '@/lib/career/types';
import type { GeneratedPlan } from './plan';

/* ------------------------------------------------------------------ endpoints */

/**
 * The routes this screen talks to. The goal / milestone / task routes belong to
 * the master-table agent; only `reorderMilestones` is ours. They are collected
 * here so that if their paths ever differ from this convention, the fix is one
 * object rather than a hunt through three components.
 */
export const CAREER_API = {
  goal: (id: string) => `/api/career/goals/${encodeURIComponent(id)}`,
  milestones: '/api/career/milestones',
  milestone: (id: string) => `/api/career/milestones/${encodeURIComponent(id)}`,
  tasks: '/api/career/tasks',
  task: (id: string) => `/api/career/tasks/${encodeURIComponent(id)}`,
  reorderMilestones: (goalId: string) =>
    `/api/career/goals/${encodeURIComponent(goalId)}/milestones/reorder`,
  plan: (goalId: string) => `/api/career/goals/${encodeURIComponent(goalId)}/plan`,
} as const;

/* ---------------------------------------------------------------------- dates */

/**
 * Today as `YYYY-MM-DD`, read off the *local* calendar.
 *
 * Deliberately not `toIsoDate(new Date())` from horizon.ts, which reads UTC
 * fields. In Sydney (UTC+10/+11) a task ticked at 9am Monday is still Sunday in
 * UTC, and it would land on the wrong heatmap cell and the wrong day in the
 * achievement log. "Completed today" has to mean the day the person is living in.
 */
export function todayIso(now: Date = new Date()): IsoDate {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/* ------------------------------------------------------------------- reorder */

/**
 * Move one id from `from` to `to`, returning a new array. Pure, and exported
 * because both the drag handler and the keyboard ↑/↓ controls need it.
 * Out-of-range indices return the input unchanged rather than throwing.
 */
export function moveInOrder<T>(items: readonly T[], from: number, to: number): T[] {
  const next = items.slice();
  if (from < 0 || from >= next.length || to < 0 || to >= next.length || from === to) return next;
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/* --------------------------------------------------------------------- types */

export type EvidenceValue = {
  evidenceUrl: string | null;
  evidenceNote: string | null;
};

export type NewMilestoneInput = {
  title: string;
  /** Inherits from the goal. The add form does not ask. */
  competencyId: string;
  targetDate?: IsoDate | null;
  /** Appended to the end of the list when omitted. */
  sortOrder?: number;
};

export type NewTaskInput = {
  title: string;
  effort?: Effort;
  /** Null for a goal that holds tasks directly. */
  milestoneId?: string | null;
};

export type TaskRef = {
  id: string;
  status: ItemStatus | string;
  startedOn?: IsoDate | null;
  completedAt?: IsoDate | null;
};

export type MilestoneRef = {
  id: string;
  status: ItemStatus | string;
  completedAt?: IsoDate | null;
};

/**
 * What the goal header's edit form can change. Every field is optional and only
 * the ones that actually differ are sent, so a PATCH never re-asserts a value it
 * was not asked to touch — `horizonType` in particular re-derives all four
 * horizon columns server-side.
 */
export type GoalPatch = {
  title?: string;
  why?: string;
  status?: GoalStatus;
  kind?: GoalKind;
  competencyId?: CompetencyId;
  horizonType?: HorizonType;
  horizonValue?: string | null;
  customStart?: IsoDate | null;
  customEnd?: IsoDate | null;
  closeNote?: string | null;
  parentGoalId?: string | null;
};

export type ToastTone = 'neutral' | 'done' | 'error';

export type GoalToast = {
  /** Changes on every toast, so an `AnimatePresence` key re-runs the entrance. */
  id: string;
  message: string;
  tone: ToastTone;
  /** Present only where the action is genuinely reversible. */
  undo: (() => void) | null;
};

export type GoalMutations = {
  /** False on the public tree — every mutator becomes a no-op returning false. */
  editable: boolean;
  /** Ids (task / milestone / goal / the literal 'order') with a write in flight. */
  isPending: (id: string) => boolean;
  busy: boolean;
  toast: GoalToast | null;
  dismissToast: () => void;
  /**
   * The milestone that has just been reached, for ~1.4s. Feed it to
   * `MilestoneFlourish`. It is a moment, not a balance: it clears itself and
   * leaves nothing behind.
   */
  celebrating: string | null;

  startTask: (task: TaskRef) => Promise<boolean>;
  tickTask: (task: TaskRef) => Promise<boolean>;
  untickTask: (task: TaskRef) => Promise<boolean>;
  addTask: (input: NewTaskInput) => Promise<string | null>;

  /**
   * Retitle a row in place. Resolves false without a request when the title has
   * not actually changed, so closing an editor you only looked at is silent.
   */
  renameTask: (task: TaskRef, title: string) => Promise<boolean>;
  renameMilestone: (milestone: MilestoneRef, title: string) => Promise<boolean>;

  /**
   * Out of the tree and out of the count, without destroying anything. Reversible,
   * and the toast says so — `archivedAt` is a plain date column, so putting it
   * back is one more PATCH.
   */
  archiveTask: (task: TaskRef) => Promise<boolean>;
  archiveMilestone: (milestone: MilestoneRef) => Promise<boolean>;

  /**
   * The way back, for a row whose undo toast has long since gone. Without these
   * two, "archived" would only be a polite word for "lost": the toast is the
   * only other path back and it lasts a few seconds.
   */
  restoreTask: (taskId: string) => Promise<boolean>;
  restoreMilestone: (milestoneId: string) => Promise<boolean>;

  /**
   * Gone. The server refuses both of these once the row is done or reached — the
   * record is not something to edit out — so the failure here is a real sentence
   * telling you to archive or reopen it instead, and it lands in the toast.
   *
   * There is no undo, which is why every caller asks twice first. Deleting a
   * milestone does not delete its tasks; they come back up to the goal, and the
   * resolved count says how many did.
   */
  deleteTask: (task: TaskRef) => Promise<boolean>;
  deleteMilestone: (milestone: MilestoneRef) => Promise<{ releasedTasks: number } | null>;

  addMilestone: (input: NewMilestoneInput) => Promise<string | null>;
  completeMilestone: (
    milestone: MilestoneRef,
    evidence: EvidenceValue,
    options?: { remainingTaskIds?: readonly string[] },
  ) => Promise<boolean>;
  reopenMilestone: (milestone: MilestoneRef) => Promise<boolean>;
  saveEvidence: (milestoneId: string, evidence: EvidenceValue) => Promise<boolean>;

  reorderMilestones: (orderedIds: readonly string[]) => Promise<boolean>;

  /**
   * Write an approved generated plan: ticked milestones and their ticked tasks, in
   * one request. Resolves to what was written, or to null having already said why.
   *
   * Deliberately one call rather than a loop over `addMilestone` / `addTask`. A
   * five-milestone plan is fifteen writes, and fifteen writes over this driver
   * means fifteen chances to leave a goal holding half a plan.
   */
  commitPlan: (plan: GeneratedPlan) => Promise<{ milestones: number; tasks: number } | null>;

  /**
   * Edit the goal itself. Resolves to null when it saved, and to the sentence to
   * show the person when it did not — the server's own wording where there is
   * one, so `close_note_required` and `nesting_too_deep` read as instructions
   * rather than as a crash. The same sentence also goes to the toast.
   */
  updateGoal: (patch: GoalPatch) => Promise<string | null>;

  /**
   * Delete the goal itself, then leave for the dashboard — the moment this
   * succeeds, the screen it was called from is about a row that no longer exists.
   *
   * Resolves to null when it is gone and to the sentence to show the person when
   * it is not, exactly like `updateGoal`, so a locked session keeps you where you
   * are with the reason in the toast.
   *
   * No success toast, and that is deliberate rather than missing: the toast lives
   * in this provider, and this provider unmounts as the navigation lands. What
   * would have gone in it is said *before* the press instead — `GoalEditForm`
   * names the milestones and tasks that go with it and the child goals that do
   * not. There is no undo either; the counting happens while it can still matter.
   */
  deleteGoal: () => Promise<string | null>;
};

/* ------------------------------------------------------------------ transport */

/**
 * A failed write, carrying both halves of what the route said: `code` is the
 * machine slug (`evidence_required`, `close_note_required`, `nesting_too_deep`),
 * `message` is the sentence the route wrote for a human to read.
 */
class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

function stringField(payload: unknown, key: string): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** Its sibling, for counts a route reports back. Anything non-finite reads as absent. */
function numberField(payload: unknown, key: string): number | null {
  if (!payload || typeof payload !== 'object') return null;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

async function send(
  url: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  body: unknown,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'offline', 'offline');
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    /* an empty body is fine on a 2xx */
  }

  if (!response.ok) {
    const code = stringField(payload, 'error') ?? 'failed';
    // Every career route answers `{ ok: false, error, message }`, and `message`
    // is already written for a person. Keeping it is what turns a rule like
    // "dropping a goal needs a reason" into something you can act on.
    throw new ApiError(response.status, code, stringField(payload, 'message') ?? code);
  }
  return payload;
}

/** What the person reads. Never the raw server code. */
function humanError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'Editing is locked. Unlock with the code to make changes.';
    if (error.status === 0) return 'No connection — nothing was saved.';
    if (error.status === 409) return 'This list changed somewhere else. Reload to see it.';
    if (error.code === 'evidence_required')
      return 'A milestone needs a link or a note before it can be marked reached.';
    // A 4xx from these routes is a rule being explained, not a fault: the route
    // wrote the sentence, so show that rather than a generic apology. A 5xx is
    // not explicable, so it falls through.
    if (error.status >= 400 && error.status < 500 && error.message !== error.code) {
      return error.message;
    }
  }
  return 'That did not save, so nothing changed.';
}

const UNDO_MS = 8000;
const FLOURISH_MS = 1400;

/**
 * The pending key the generate/commit panel dims under. A literal, like `'order'`,
 * because the thing being written is the plan rather than any one row.
 */
export const PLAN_KEY = 'plan';

/** `1 milestone` / `3 milestones`. Only ever used on the plan toast. */
function countLabel(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/* ---------------------------------------------------------------------- hook */

export function useGoalMutations({
  goalId,
  editable = true,
  afterDeletePath = '/career/admin',
}: {
  goalId: string;
  editable?: boolean;
  /** Where `deleteGoal` goes once the goal is gone. The screen passes its own
   *  `basePath`, so a delete leaves you in the tree you were already in. */
  afterDeletePath?: string;
}): GoalMutations {
  const router = useRouter();
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const [toast, setToast] = useState<GoalToast | null>(null);
  const [celebrating, setCelebrating] = useState<string | null>(null);

  const timers = useRef<{ toast?: ReturnType<typeof setTimeout>; flourish?: ReturnType<typeof setTimeout> }>({});

  useEffect(() => {
    const held = timers.current;
    return () => {
      if (held.toast) clearTimeout(held.toast);
      if (held.flourish) clearTimeout(held.flourish);
    };
  }, []);

  const dismissToast = useCallback(() => {
    if (timers.current.toast) clearTimeout(timers.current.toast);
    setToast(null);
  }, []);

  const showToast = useCallback((message: string, tone: ToastTone, undo: (() => void) | null) => {
    if (timers.current.toast) clearTimeout(timers.current.toast);
    const entry: GoalToast = { id: uuid(), message, tone, undo };
    setToast(entry);
    timers.current.toast = setTimeout(() => {
      setToast((current) => (current?.id === entry.id ? null : current));
    }, UNDO_MS);
  }, []);

  const celebrate = useCallback((milestoneId: string) => {
    if (timers.current.flourish) clearTimeout(timers.current.flourish);
    setCelebrating(milestoneId);
    timers.current.flourish = setTimeout(() => {
      setCelebrating((current) => (current === milestoneId ? null : current));
    }, FLOURISH_MS);
  }, []);

  const mark = useCallback((id: string, on: boolean) => {
    setPending((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  /**
   * One write. Returns the parsed body on success and null on failure, having
   * already shown the person why. `key` is the id the UI dims while it is out.
   */
  const run = useCallback(
    async (
      key: string,
      url: string,
      method: 'POST' | 'PATCH' | 'DELETE',
      body: unknown,
    ): Promise<unknown | null> => {
      if (!editable) {
        showToast('This view is read-only.', 'error', null);
        return null;
      }
      mark(key, true);
      try {
        const result = await send(url, method, body);
        router.refresh();
        return result ?? {};
      } catch (error) {
        showToast(humanError(error), 'error', null);
        return null;
      } finally {
        mark(key, false);
      }
    },
    [editable, mark, router, showToast],
  );

  const isPending = useCallback((id: string) => pending.has(id), [pending]);

  /* ------------------------------------------------------------------ tasks */

  const patchTask = useCallback(
    (task: TaskRef, patch: Record<string, unknown>) =>
      run(task.id, CAREER_API.task(task.id), 'PATCH', patch),
    [run],
  );

  const startTask = useCallback<GoalMutations['startTask']>(
    async (task) => {
      const result = await patchTask(task, {
        status: 'doing',
        // Only stamped the first time, so picking a task back up does not rewrite
        // the day you actually started it.
        startedOn: task.startedOn ?? todayIso(),
      });
      return result !== null;
    },
    [patchTask],
  );

  /** One click, no confirmation, undo in the toast. This is the hot path. */
  const tickTask = useCallback<GoalMutations['tickTask']>(
    async (task) => {
      const previousStatus = task.status === 'done' ? 'todo' : task.status;
      const previousCompletedAt = task.completedAt ?? null;

      const result = await patchTask(task, { status: 'done', completedAt: todayIso() });
      if (result === null) return false;

      showToast('Done.', 'done', () => {
        dismissToast();
        void run(task.id, CAREER_API.task(task.id), 'PATCH', {
          status: previousStatus,
          completedAt: previousCompletedAt,
        });
      });
      return true;
    },
    [dismissToast, patchTask, run, showToast],
  );

  const untickTask = useCallback<GoalMutations['untickTask']>(
    async (task) => {
      const result = await patchTask(task, { status: 'todo', completedAt: null });
      return result !== null;
    },
    [patchTask],
  );

  const addTask = useCallback<GoalMutations['addTask']>(
    async (input) => {
      const title = input.title.trim();
      if (!title) return null;
      const id = uuid();
      const result = await run(id, CAREER_API.tasks, 'POST', {
        id,
        goalId,
        milestoneId: input.milestoneId ?? null,
        title,
        status: 'todo',
        effort: input.effort ?? 'M',
      });
      return result === null ? null : id;
    },
    [goalId, run],
  );


  /* ------------------------------------------- rename, archive, delete (tasks) */

  /**
   * Nothing is read off the response: the only thing a rename reports is whether
   * it went through, and `run` has already said so if it did not.
   */
  const renameTask = useCallback<GoalMutations['renameTask']>(
    async (task, title) => {
      const next = title.trim();
      if (!next) {
        showToast('A task needs a title.', 'error', null);
        return false;
      }
      const result = await run(task.id, CAREER_API.task(task.id), 'PATCH', { title: next });
      return result !== null;
    },
    [run, showToast],
  );

  const archiveTask = useCallback<GoalMutations['archiveTask']>(
    async (task) => {
      const result = await run(task.id, CAREER_API.task(task.id), 'PATCH', {
        archivedAt: todayIso(),
      });
      if (result === null) return false;
      showToast('Archived.', 'neutral', () => {
        dismissToast();
        void run(task.id, CAREER_API.task(task.id), 'PATCH', { archivedAt: null });
      });
      return true;
    },
    [dismissToast, run, showToast],
  );

  const restoreTask = useCallback<GoalMutations['restoreTask']>(
    async (taskId) => {
      const result = await run(taskId, CAREER_API.task(taskId), 'PATCH', { archivedAt: null });
      if (result !== null) showToast('Back in the tree.', 'neutral', null);
      return result !== null;
    },
    [run, showToast],
  );

  const deleteTask = useCallback<GoalMutations['deleteTask']>(
    async (task) => {
      const result = await run(task.id, CAREER_API.task(task.id), 'DELETE', undefined);
      if (result === null) return false;
      // No undo callback: there is nothing to PATCH back to.
      showToast('Deleted.', 'neutral', null);
      return true;
    },
    [run, showToast],
  );

  /* ------------------------------------------------------------- milestones */

  const addMilestone = useCallback<GoalMutations['addMilestone']>(
    async (input) => {
      const title = input.title.trim();
      if (!title) return null;
      const id = uuid();
      const result = await run(id, CAREER_API.milestones, 'POST', {
        id,
        goalId,
        title,
        competencyId: input.competencyId,
        status: 'todo',
        sortOrder: input.sortOrder ?? null,
        targetDate: input.targetDate ?? null,
      });
      return result === null ? null : id;
    },
    [goalId, run],
  );

  /**
   * The one deliberate piece of friction on this screen — and even here the
   * friction is the evidence itself, not a confirmation. Both evidence fields
   * empty is refused before the request leaves, because the database CHECK would
   * refuse it anyway and a 500 is a worse way to learn that.
   *
   * Spec: "A milestone can also be marked done directly, which completes its
   * remaining tasks." Those task PATCHes run first, so a mid-flight failure
   * leaves the milestone open rather than done-over-unfinished-tasks.
   */
  const completeMilestone = useCallback<GoalMutations['completeMilestone']>(
    async (milestone, evidence, options) => {
      const url = evidence.evidenceUrl?.trim() || null;
      const note = evidence.evidenceNote?.trim() || null;
      if (!url && !note) {
        showToast('A link or a note — one of the two is what makes this worth keeping.', 'error', null);
        return false;
      }

      if (!editable) {
        showToast('This view is read-only.', 'error', null);
        return false;
      }

      mark(milestone.id, true);
      try {
        const remaining = options?.remainingTaskIds ?? [];
        if (remaining.length > 0) {
          const completedAt = todayIso();
          await Promise.all(
            remaining.map((taskId) =>
              send(CAREER_API.task(taskId), 'PATCH', { status: 'done', completedAt }),
            ),
          );
        }

        await send(CAREER_API.milestone(milestone.id), 'PATCH', {
          status: 'done',
          completedAt: todayIso(),
          evidenceUrl: url,
          evidenceNote: note,
        });

        router.refresh();
        celebrate(milestone.id);
        showToast('Milestone reached.', 'done', null);
        return true;
      } catch (error) {
        showToast(humanError(error), 'error', null);
        return false;
      } finally {
        mark(milestone.id, false);
      }
    },
    [celebrate, editable, mark, router, showToast],
  );

  /** Moves it back to todo. The evidence stays — you did reach it once. */
  const reopenMilestone = useCallback<GoalMutations['reopenMilestone']>(
    async (milestone) => {
      const result = await run(milestone.id, CAREER_API.milestone(milestone.id), 'PATCH', {
        status: 'todo',
        completedAt: null,
      });
      return result !== null;
    },
    [run],
  );

  const saveEvidence = useCallback<GoalMutations['saveEvidence']>(
    async (milestoneId, evidence) => {
      const result = await run(milestoneId, CAREER_API.milestone(milestoneId), 'PATCH', {
        evidenceUrl: evidence.evidenceUrl?.trim() || null,
        evidenceNote: evidence.evidenceNote?.trim() || null,
      });
      if (result !== null) showToast('Evidence saved.', 'neutral', null);
      return result !== null;
    },
    [run, showToast],
  );


  /* -------------------------------------- rename, archive, delete (milestones) */

  const renameMilestone = useCallback<GoalMutations['renameMilestone']>(
    async (milestone, title) => {
      const next = title.trim();
      if (!next) {
        showToast('A milestone needs a title.', 'error', null);
        return false;
      }
      const result = await run(milestone.id, CAREER_API.milestone(milestone.id), 'PATCH', {
        title: next,
      });
      return result !== null;
    },
    [run, showToast],
  );

  const archiveMilestone = useCallback<GoalMutations['archiveMilestone']>(
    async (milestone) => {
      const result = await run(milestone.id, CAREER_API.milestone(milestone.id), 'PATCH', {
        archivedAt: todayIso(),
      });
      if (result === null) return false;
      showToast('Archived. Its evidence is still on it.', 'neutral', () => {
        dismissToast();
        void run(milestone.id, CAREER_API.milestone(milestone.id), 'PATCH', { archivedAt: null });
      });
      return true;
    },
    [dismissToast, run, showToast],
  );

  const restoreMilestone = useCallback<GoalMutations['restoreMilestone']>(
    async (milestoneId) => {
      const result = await run(milestoneId, CAREER_API.milestone(milestoneId), 'PATCH', {
        archivedAt: null,
      });
      if (result !== null) showToast('Back in the tree.', 'neutral', null);
      return result !== null;
    },
    [run, showToast],
  );

  const deleteMilestone = useCallback<GoalMutations['deleteMilestone']>(
    async (milestone) => {
      const result = await run(milestone.id, CAREER_API.milestone(milestone.id), 'DELETE', undefined);
      if (result === null) return null;

      const released = numberField(result, 'releasedTasks') ?? 0;
      showToast(
        released === 0
          ? 'Deleted.'
          : `Deleted. ${countLabel(released, 'task')} moved up to the goal.`,
        'neutral',
        null,
      );
      return { releasedTasks: released };
    },
    [run, showToast],
  );

  const reorderMilestones = useCallback<GoalMutations['reorderMilestones']>(
    async (orderedIds) => {
      if (orderedIds.length === 0) return true;
      const result = await run('order', CAREER_API.reorderMilestones(goalId), 'POST', {
        ids: [...orderedIds],
      });
      return result !== null;
    },
    [goalId, run],
  );

  /**
   * Commit a generated plan. One request, one toast, one refresh.
   *
   * No undo on this one, and that is the honest choice rather than a missing
   * feature: the reviewing happens *before* the write, in the panel, where every
   * row has a checkbox and an editable title. By the time this runs you have
   * already said yes to each line, so the toast reports what landed instead of
   * offering to take it back.
   */
  const commitPlan = useCallback<GoalMutations['commitPlan']>(
    async (plan) => {
      if (plan.milestones.length === 0) return null;

      const result = await run(PLAN_KEY, CAREER_API.plan(goalId), 'POST', {
        action: 'commit',
        plan,
      });
      if (result === null) return null;

      const written = result as { milestones?: number; tasks?: number };
      const milestoneCount = written.milestones ?? plan.milestones.length;
      const taskCount =
        written.tasks ?? plan.milestones.reduce((total, m) => total + m.tasks.length, 0);

      showToast(
        `Added ${countLabel(milestoneCount, 'milestone')} and ${countLabel(taskCount, 'task')}.`,
        'neutral',
        null,
      );
      return { milestones: milestoneCount, tasks: taskCount };
    },
    [goalId, run, showToast],
  );

  /* -------------------------------------------------------------- the goal */

  /**
   * Written out rather than routed through `run` because the header's form needs
   * the failure *sentence* back, not just a false — the server rules it can trip
   * (a drop with no reason, a parent that is already a child) are corrections you
   * make in the form you are standing in, so they have to appear beside the field.
   */
  const updateGoal = useCallback<GoalMutations['updateGoal']>(
    async (patch) => {
      if (!editable) {
        const message = 'This view is read-only.';
        showToast(message, 'error', null);
        return message;
      }
      if (Object.keys(patch).length === 0) return null;

      mark(goalId, true);
      try {
        await send(CAREER_API.goal(goalId), 'PATCH', patch);
        router.refresh();
        showToast('Goal saved.', 'neutral', null);
        return null;
      } catch (error) {
        const message = humanError(error);
        showToast(message, 'error', null);
        return message;
      } finally {
        mark(goalId, false);
      }
    },
    [editable, goalId, mark, router, showToast],
  );

  /**
   * Written out longhand for the same reason as `updateGoal`, plus one of its
   * own: `run` ends in `router.refresh()`, and refreshing a page whose goal has
   * just been deleted renders the 404 for as long as the navigation takes. This
   * pushes instead, and refreshes the dashboard it lands on so the row is
   * actually gone from it rather than served out of the client router cache.
   */
  const deleteGoal = useCallback<GoalMutations['deleteGoal']>(async () => {
    if (!editable) {
      const message = 'This view is read-only.';
      showToast(message, 'error', null);
      return message;
    }

    mark(goalId, true);
    try {
      await send(CAREER_API.goal(goalId), 'DELETE', undefined);
      router.push(afterDeletePath);
      router.refresh();
      return null;
    } catch (error) {
      const message = humanError(error);
      showToast(message, 'error', null);
      return message;
    } finally {
      mark(goalId, false);
    }
  }, [afterDeletePath, editable, goalId, mark, router, showToast]);

  return {
    editable,
    isPending,
    busy: pending.size > 0,
    toast,
    dismissToast,
    celebrating,
    startTask,
    tickTask,
    untickTask,
    addTask,
    addMilestone,
    completeMilestone,
    reopenMilestone,
    saveEvidence,
    renameTask,
    archiveTask,
    restoreTask,
    deleteTask,
    renameMilestone,
    archiveMilestone,
    restoreMilestone,
    deleteMilestone,
    reorderMilestones,
    commitPlan,
    updateGoal,
    deleteGoal,
  };
}

export default useGoalMutations;

/* ------------------------------------------------------------------ the wiring */

/**
 * One hook instance for the whole screen, shared by every row control.
 *
 * The goal detail screen is assembled server-side and takes its editing
 * affordances as `slots` — per-row `ReactNode`s that a server component cannot
 * give client state to. Without a context each row would end up calling
 * `useGoalMutations` for itself, and the screen would have one toast queue per
 * task and one pending set per milestone: tick two things quickly and you would
 * get two toasts stacked, each able to undo only its own row.
 *
 * So the page wraps the screen in this provider and drops context-reading
 * controls into the slots:
 *
 *     <GoalEditingProvider goalId={goal.id} editable>
 *       <GoalDetailScreen data={data} editable basePath="/career/admin" slots={…} />
 *       <GoalEditingToast />
 *     </GoalEditingProvider>
 *
 * Written with `createElement` rather than JSX only because this file is `.ts`.
 */
const GoalEditingContext = createContext<GoalMutations | null>(null);

export function GoalEditingProvider({
  goalId,
  editable = true,
  afterDeletePath,
  children,
}: {
  goalId: string;
  editable?: boolean;
  /** Passed through to `deleteGoal`. See `useGoalMutations`. */
  afterDeletePath?: string;
  children: ReactNode;
}) {
  const mutations = useGoalMutations({ goalId, editable, afterDeletePath });
  return createElement(GoalEditingContext.Provider, { value: mutations }, children);
}

/** Throws outside the provider, because a silently inert control is worse. */
export function useGoalEditing(): GoalMutations {
  const value = useContext(GoalEditingContext);
  if (!value) {
    throw new Error('useGoalEditing() must be called inside <GoalEditingProvider>.');
  }
  return value;
}
