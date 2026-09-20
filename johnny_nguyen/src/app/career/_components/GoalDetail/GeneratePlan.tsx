'use client';

/**
 * "Break this down with Claude" — the button, and the panel you approve its answer in.
 *
 * The screen's rule is **friction scales with rarity**, and this is the rarest thing
 * on it: you break a goal down once, maybe twice more as it grows. So it is allowed
 * to ask for more than any other control here — but it asks *after* doing the work,
 * never before. Press it and it generates. The one question it puts up front is
 * optional and skippable with the same Enter key that submits.
 *
 * Then the panel, which is where the whole feature actually lives:
 *
 *   - Every row is ticked. The common case is keeping most of a plan, so the cheap
 *     gesture is removing the odd line rather than picking eleven checkboxes.
 *   - Every title is an editable field, not text. A model that is 80% right on the
 *     wording should cost a word, not a row.
 *   - Unticking a milestone greys its tasks and takes them with it, because a task
 *     whose checkpoint is not being created has nowhere to go.
 *   - The commit button counts what is actually ticked, live. "Add 2 milestones and
 *     4 tasks" is a sentence you can check against what you are looking at;
 *     "Add plan" is not.
 *
 * Nothing is written until that button. `Regenerate` is therefore a cheap button
 * and is drawn like one — there is no cost to disliking an answer.
 *
 * **It is the one raised surface on the tree**, the same `bg-surface shadow-panel`
 * an open milestone gets, because it is the thing you are working on and everything
 * else on the page should be quiet behind it. It is not *coloured*: the only filled
 * control is the commit button, which is the one press you came here to make.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { v4 as uuid } from 'uuid';

import type { Effort } from '@/lib/career/types';
import { areaClass, Close, filledClass, ghostClass, outlinedClass } from './AddForms';
import { coercePlan, countSelected, selectedPlan, toReview, type ReviewMilestone } from './plan';
import { CAREER_API, PLAN_KEY, useGoalEditing } from './useGoalMutations';
import { ReviewRows } from '../PlanReview/ReviewRows';

/** How tall the steer note is allowed to grow before it scrolls, in pixels. */
const NOTE_MAX_HEIGHT = 220;

/* ---------------------------------------------------------------------- state */

type Phase =
  /** The resting ghost button. */
  | { kind: 'idle' }
  /** The steer field is open, nothing asked for yet. */
  | { kind: 'asking' }
  | { kind: 'generating' }
  | { kind: 'reviewing' }
  | { kind: 'saving' };

/* ----------------------------------------------------------------- the button */

export type GeneratePlanProps = {
  /**
   * Passed in rather than read from the editing context, exactly as
   * `AddMilestoneForm` takes its `competencyId`: the context exposes mutators, and
   * generating is a read it does not own.
   */
  goalId: string;
};

export default function GeneratePlan({ goalId }: GeneratePlanProps) {
  const reduced = useReducedMotion();
  const { editable, isPending, commitPlan } = useGoalEditing();
  const noteId = useId();

  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [note, setNote] = useState('');
  const [review, setReview] = useState<ReviewMilestone[]>([]);
  const [error, setError] = useState<string | null>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);

  const planUrl = CAREER_API.plan(goalId);

  /*
   * The note is uncapped, so the box has to follow what is put in it: `areaClass`
   * is `resize-none`, and two rows is not a field anyone would paste a paragraph
   * into. It grows to about ten lines and scrolls after that, so a long steer
   * cannot push the commit button off a phone screen.
   */
  useEffect(() => {
    const area = noteRef.current;
    if (!area) return;
    area.style.height = 'auto';
    area.style.height = `${Math.min(area.scrollHeight, NOTE_MAX_HEIGHT)}px`;
    // `phase.kind` is here because the review panel unmounts this field and the
    // remounted one starts at its default height again.
  }, [note, phase.kind]);

  const counts = useMemo(() => countSelected(review), [review]);
  const working = phase.kind === 'generating' || phase.kind === 'saving';
  const pending = isPending(PLAN_KEY);

  const close = useCallback(() => {
    setPhase({ kind: 'idle' });
    setReview([]);
    setError(null);
    setNote('');
  }, []);

  const generate = useCallback(async () => {
    setPhase({ kind: 'generating' });
    setError(null);

    try {
      const response = await fetch(planUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'generate', note: note.trim() }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        plan?: unknown;
        message?: string;
      };

      if (!response.ok || body.ok !== true) {
        setError(body.message ?? 'Claude could not draft a plan just now.');
        setPhase({ kind: 'asking' });
        return;
      }

      // Coerced again on the way in. The route already did it, so this is belt and
      // braces rather than a trust boundary — but it is also what gives the panel a
      // typed plan to render instead of a cast over whatever arrived.
      const rows = toReview(coercePlan(body.plan), () => uuid());
      if (rows.length === 0) {
        setError(
          'Claude had nothing to add — going by what is already here, this goal looks broken down.',
        );
        setPhase({ kind: 'asking' });
        return;
      }

      setReview(rows);
      setPhase({ kind: 'reviewing' });
    } catch {
      setError('No connection, so nothing was generated.');
      setPhase({ kind: 'asking' });
    }
  }, [note, planUrl]);

  const save = useCallback(async () => {
    const plan = selectedPlan(review);
    if (plan.milestones.length === 0) {
      setError('Nothing is ticked, so there is nothing to add.');
      return;
    }

    setPhase({ kind: 'saving' });
    setError(null);
    const written = await commitPlan(plan);
    // A failure has already been said out loud in the toast; the panel stays open
    // with every edit intact, so retrying costs one press rather than the plan.
    if (written === null) {
      setPhase({ kind: 'reviewing' });
      return;
    }
    close();
  }, [close, commitPlan, review]);

  /* ------------------------------------------------------------- row edits */

  const toggleMilestone = useCallback((id: string) => {
    setReview((rows) =>
      rows.map((row) => (row.id === id ? { ...row, included: !row.included } : row)),
    );
    setError(null);
  }, []);

  const toggleTask = useCallback((milestoneId: string, taskId: string) => {
    setReview((rows) =>
      rows.map((row) =>
        row.id === milestoneId
          ? {
              ...row,
              tasks: row.tasks.map((task) =>
                task.id === taskId ? { ...task, included: !task.included } : task,
              ),
            }
          : row,
      ),
    );
  }, []);

  const renameMilestone = useCallback((id: string, title: string) => {
    setReview((rows) => rows.map((row) => (row.id === id ? { ...row, title } : row)));
  }, []);

  const renameTask = useCallback((milestoneId: string, taskId: string, title: string) => {
    setReview((rows) =>
      rows.map((row) =>
        row.id === milestoneId
          ? {
              ...row,
              tasks: row.tasks.map((task) => (task.id === taskId ? { ...task, title } : task)),
            }
          : row,
      ),
    );
  }, []);

  const setEffort = useCallback((milestoneId: string, taskId: string, effort: Effort) => {
    setReview((rows) =>
      rows.map((row) =>
        row.id === milestoneId
          ? {
              ...row,
              tasks: row.tasks.map((task) => (task.id === taskId ? { ...task, effort } : task)),
            }
          : row,
      ),
    );
  }, []);

  if (!editable) return null;

  /* ------------------------------------------------------------- the resting button */

  if (phase.kind === 'idle') {
    return (
      <button
        type="button"
        onClick={() => {
          setPhase({ kind: 'asking' });
          requestAnimationFrame(() => noteRef.current?.focus());
        }}
        className={ghostClass}
      >
        <Spark />
        Break this down with Claude
      </button>
    );
  }

  return (
    <motion.div
      initial={reduced ? false : { opacity: 0, y: -3 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18 }}
      onKeyDown={(event) => {
        // Escape gets you out of the steer field for free. Out of a reviewed plan
        // it does not, because that would throw away a minute of Claude's work and
        // every edit made to it on one stray keypress.
        if (event.key === 'Escape' && phase.kind === 'asking' && !working) {
          event.preventDefault();
          close();
        }
      }}
      /* A raised surface, exactly as an open milestone is. `w-full` is what
         makes it take a line of its own in the header row it now shares with
         "Edit this goal" — open, it is a panel; closed, it is one button of two. */
      className="w-full rounded-[4px] border border-rule bg-surface shadow-panel"
    >
      <div className="flex items-center gap-2 border-b border-rule px-3 py-2">
        <Spark />
        <h3 className="m-0 text-[13.5px] font-medium text-ink">
          {phase.kind === 'reviewing' || phase.kind === 'saving'
            ? 'Suggested plan'
            : 'Break this down with Claude'}
        </h3>
        <span className="flex-grow" />
        {phase.kind === 'reviewing' ? (
          <span className="type-condensed text-[11.5px] text-ink-faint">
            Claude, Sonnet · untick anything you do not want
          </span>
        ) : null}
        <button
          type="button"
          onClick={close}
          disabled={working}
          aria-label="Close"
          className="inline-flex h-11 w-9 shrink-0 items-center justify-center rounded-[3px] text-ink-faint transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-40 sm:h-7 sm:w-7"
        >
          <Close />
        </button>
      </div>

      <div className="px-3 py-3">
        <AnimatePresence initial={false} mode="wait">
          {phase.kind === 'reviewing' || phase.kind === 'saving' ? (
            <motion.div
              key="review"
              initial={reduced ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.16 }}
            >
              <ReviewRows
                review={review}
                busy={phase.kind === 'saving' || pending}
                onToggleMilestone={toggleMilestone}
                onToggleTask={toggleTask}
                onRenameMilestone={renameMilestone}
                onRenameTask={renameTask}
                onEffort={setEffort}
              />
            </motion.div>
          ) : (
            <motion.div
              key="ask"
              initial={reduced ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.16 }}
              className="flex flex-col gap-1.5"
            >
              <label htmlFor={noteId} className="type-condensed text-[11.5px] text-ink-faint">
                Anything to steer this? Optional
              </label>
              <textarea
                id={noteId}
                ref={noteRef}
                rows={2}
                value={note}
                disabled={working}
                onChange={(event) => setNote(event.target.value)}
                onKeyDown={(event) => {
                  // Enter generates; Shift+Enter is a newline. The field is
                  // optional, so the key that means "get on with it" has to work
                  // from inside it too.
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    if (!working) void generate();
                  }
                }}
                placeholder="What it should focus on, what to leave out, how far to take it"
                className={areaClass}
              />
              <p className="m-0 text-[11.5px] leading-[1.45] text-ink-faint">
                Claude sees this goal, its why-line, and any milestones it already has.
                Nothing is added until you approve it.
              </p>
            </motion.div>
          )}
        </AnimatePresence>

        {error ? (
          <p role="alert" className="m-0 mt-2.5 text-[12.5px] leading-[1.45] text-overdue">
            {error}
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-rule px-3 py-2">
        {phase.kind === 'reviewing' || phase.kind === 'saving' ? (
          <>
            <button
              type="button"
              onClick={() => {
                setReview([]);
                setPhase({ kind: 'asking' });
                setError(null);
              }}
              disabled={working || pending}
              className={ghostClass}
            >
              Start over
            </button>
            <span className="flex-grow" />
            <button
              type="button"
              onClick={save}
              disabled={working || pending || counts.milestones === 0}
              className={filledClass}
            >
              {phase.kind === 'saving'
                ? 'Adding'
                : counts.milestones === 0
                  ? 'Nothing ticked'
                  : `Add ${plural(counts.milestones, 'milestone')}${
                      counts.tasks > 0 ? ` and ${plural(counts.tasks, 'task')}` : ''
                    }`}
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={close} disabled={working} className={ghostClass}>
              Cancel
            </button>
            <span className="flex-grow" />
            {phase.kind === 'generating' ? (
              <span
                role="status"
                aria-live="polite"
                className="flex items-center gap-2 px-1 text-[12.5px] text-ink-muted"
              >
                <Pulse />
                Claude is working through it
              </span>
            ) : null}
            <button
              type="button"
              onClick={generate}
              disabled={working}
              className={review.length > 0 ? outlinedClass : filledClass}
            >
              {phase.kind === 'generating' ? 'Thinking' : 'Generate'}
            </button>
          </>
        )}
      </div>
    </motion.div>
  );
}

/* -------------------------------------------------------------------- helpers */

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/* -------------------------------------------------------------------- glyphs */

function Spark() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden
      focusable="false"
      className="shrink-0"
    >
      <path
        d="M6 1v3.2M6 7.8V11M1 6h3.2M7.8 6H11M2.8 2.8l1.4 1.4M7.8 7.8l1.4 1.4M9.2 2.8 7.8 4.2M4.2 7.8 2.8 9.2"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** A quiet pulse for the wait. Not a spinner — nothing else on this screen spins. */
function Pulse() {
  const reduced = useReducedMotion();
  return (
    <span aria-hidden className="flex shrink-0 items-center gap-[3px]">
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          className="block h-[3px] w-[3px] rounded-full bg-ink-faint"
          animate={reduced ? undefined : { opacity: [0.25, 1, 0.25] }}
          transition={{ duration: 1.1, repeat: Infinity, delay: i * 0.16, ease: 'easeInOut' }}
        />
      ))}
    </span>
  );
}
