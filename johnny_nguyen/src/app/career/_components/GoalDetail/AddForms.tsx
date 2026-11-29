'use client';

/**
 * Editing on the goal detail screen: the row controls, the two capture forms, the
 * reorder handles, and the feedback line they all share.
 *
 * **Friction scales with rarity** is the only rule that shaped this file.
 *
 *   - Ticking a task is one press. No confirmation, no dialog, no "are you sure" —
 *     an undo that stays live for eight seconds in the toast, which is the cheaper
 *     trade in both directions.
 *   - Starting a task is one press.
 *   - Adding a milestone or a task is one visible field and an Enter key, with no
 *     dropdown for anything that can be inherited: a milestone takes its competency
 *     from its goal without asking.
 *   - The only thing that asks anything of you is evidence on a milestone, which
 *     happens a few times a month, and it lives in EvidenceCapture.
 *
 * Every form stays open after a successful add, with the field cleared and still
 * focused, because milestones and tasks arrive in small bursts rather than one at
 * a time.
 *
 * **Nothing here is a card.** These controls sit in the ruled rows of the tree, so
 * they are drawn as type and hairlines: a ghost button that is only text until you
 * reach for it, fields that are a rule and a baseline, and one filled control per
 * form for the thing you actually came to press. The only filled *colour* is on
 * "Mark reached", because that is the one button whose result is a finished thing —
 * everything else acts on work that is still open, and open work is never coloured.
 *
 * Controls read their mutators from `GoalEditingProvider` rather than taking them
 * as props: the screen is assembled server-side and hands its editing affordances
 * in as `slots`, which a server component cannot give client state to.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';

import {
  COMPETENCY_SEED,
  EFFORTS,
  GOAL_KINDS,
  GOAL_STATUSES,
  HORIZON_TYPES,
  type CompetencyId,
  type Effort,
  type GoalKind,
  type GoalStatus,
  type HorizonType,
} from '@/lib/career/types';
import { EvidenceSheet, MilestoneFlourish } from './EvidenceCapture';
import {
  moveInOrder,
  useGoalEditing,
  type GoalPatch,
  type GoalToast,
  type MilestoneRef,
  type TaskRef,
} from './useGoalMutations';

/* --------------------------------------------------------------------- styles */

/* Four of these are exported, and only for `GeneratePlan.tsx` — its review panel is
   a third capture surface on this same screen and has to be indistinguishable from
   the two forms below it. Copies would drift, and what would drift first is the
   touch sizing, which is the part that is load-bearing rather than decorative. */

/* 44px and 16px on touch. Both are load-bearing rather than aesthetic: iOS Safari
   zooms the whole page when it focuses a field under 16px, and a 32px control is a
   miss waiting to happen on a moving train. Desktop tightens back to table density
   from `sm` up, where the pointer is precise and the rows are dense. */
const fieldClass =
  'box-border h-11 rounded-[3px] border border-rule bg-surface px-3 text-[16px] text-ink ' +
  'outline-none transition-colors placeholder:text-ink-faint focus:border-signal ' +
  'disabled:bg-surface-2 disabled:text-ink-faint sm:h-8 sm:text-[13px]';

/** Text until you reach for it. The resting state of every "add" affordance. */
export const ghostClass =
  'inline-flex min-h-[44px] items-center gap-2 rounded-[3px] px-2 text-[13px] text-ink-muted ' +
  'transition-colors hover:bg-surface-2 hover:text-ink disabled:cursor-not-allowed ' +
  'disabled:opacity-40 sm:min-h-0 sm:h-8 sm:text-[12.5px]';

/** A row control: full touch height on a phone, table height on a desktop. */
const rowButton =
  'inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-[3px] px-2.5 ' +
  'text-[12.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 sm:h-7 sm:px-2';

const rowQuiet = `${rowButton} text-ink-muted hover:bg-surface-2 hover:text-ink`;
const rowOutlined = `${rowButton} border border-rule-strong text-ink hover:bg-surface-2`;

export const filledClass =
  'inline-flex h-11 shrink-0 items-center justify-center rounded-[3px] bg-signal px-4 text-[14px] ' +
  'font-medium text-ink-on-signal transition-colors hover:bg-signal-hover ' +
  'disabled:cursor-not-allowed disabled:opacity-40 sm:h-8 sm:px-3.5 sm:text-[12.5px]';

export const outlinedClass =
  'inline-flex h-11 shrink-0 items-center justify-center rounded-[3px] border border-rule-strong ' +
  'px-4 text-[14px] font-medium text-ink transition-colors hover:bg-surface-2 ' +
  'disabled:cursor-not-allowed disabled:opacity-40 sm:h-8 sm:px-3.5 sm:text-[12.5px]';

/* A `<select>` keeps the platform picker, which on a phone is a wheel the thumb
   already knows. Styled to the same rule-and-baseline as the text fields so the
   goal form reads as one row of fields rather than as a control panel. */
const selectClass = `${fieldClass} w-full appearance-none pr-8`;

export const areaClass =
  'box-border w-full resize-none rounded-[3px] border border-rule bg-surface px-3 py-2.5 ' +
  'text-[16px] leading-[1.5] text-ink outline-none transition-colors ' +
  'placeholder:text-ink-faint focus:border-signal disabled:bg-surface-2 ' +
  'disabled:text-ink-faint sm:text-[13px]';

/* ------------------------------------------------------------- edit the goal */

/** Everything the header form can read off a goal row. A `Goal` satisfies it. */
export type EditableGoal = {
  id: string;
  title: string;
  why: string;
  status: string;
  kind: string;
  competencyId: string;
  horizonType: string;
  horizonValue: string | null;
  customStart: string | null;
  customEnd: string | null;
  parentGoalId: string | null;
  closeNote: string | null;
};

/**
 * What goes when the goal goes, counted server-side and handed down so the
 * confirmation can name it. Archived rows are included in the first two — they
 * are out of the tree, not out of the database, and the cascade takes them too.
 */
export type GoalConsequences = {
  milestones: number;
  tasks: number;
  /** Goals rolling up into this one. They SURVIVE, at the top level. */
  children: number;
};

export type GoalEditFormProps = {
  goal: EditableGoal;
  /**
   * Omit to leave the delete affordance out entirely. Present, it is what the
   * second press gets to read before it destroys anything.
   */
  consequences?: GoalConsequences;
  /**
   * Goals this one may roll up into: top-level ones, never itself. Omit to leave
   * the picker out entirely — which is what the screen does when this goal already
   * has goals rolling up into it, because nesting is one level only.
   */
  parentOptions?: readonly { id: string; title: string }[];
};

const HORIZON_LABEL: Record<HorizonType, string> = {
  none: 'No horizon',
  monthly: 'A month',
  quarterly: 'A quarter',
  yearly: 'A year',
  custom: 'Custom dates',
};

const HORIZON_PLACEHOLDER: Partial<Record<HorizonType, string>> = {
  monthly: '2026-09',
  quarterly: '2026-Q3',
  yearly: '2026',
};

const STATUS_LABEL: Record<GoalStatus, string> = {
  active: 'Active',
  paused: 'Paused',
  backlog: 'Backlog',
  done: 'Done',
  dropped: 'Dropped',
};

function sentence(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** `1 task` / `3 tasks`. */
function countLabel(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/**
 * What the second press is actually agreeing to, in plain numbers.
 *
 * Written as one sentence about what is destroyed and, where it applies, a
 * second about what is not — a child goal surviving at the top level is the
 * half of this that would otherwise be a surprise found a week later, because
 * the foreign key does it silently.
 */
function consequenceSentence({ milestones, tasks, children }: GoalConsequences): string {
  const going = [
    milestones > 0 ? countLabel(milestones, 'milestone') : null,
    tasks > 0 ? countLabel(tasks, 'task') : null,
  ].filter(Boolean) as string[];

  const first =
    going.length > 0
      ? `Its ${going.join(' and ')} go with it, and none of it comes back.`
      : 'It goes for good — there is no undo on this one.';

  if (children === 0) return first;
  return `${first} ${sentence(countLabel(children, 'goal'))} ${
    children === 1 ? 'rolls' : 'roll'
  } up into this one and ${children === 1 ? 'moves' : 'move'} to the top level rather than going with it.`;
}

/** One labelled field. Label above at condensed weight, control below, full width. */
function FormField({
  htmlFor,
  label,
  hint,
  className,
  children,
}: {
  htmlFor: string;
  label: string;
  hint?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`flex min-w-0 flex-col gap-1.5 ${className ?? ''}`}>
      <label htmlFor={htmlFor} className="type-condensed text-[11.5px] text-ink-faint">
        {label}
      </label>
      {children}
      {hint ? <span className="text-[11.5px] leading-[1.4] text-ink-faint">{hint}</span> : null}
    </div>
  );
}

type Draft = {
  title: string;
  why: string;
  status: GoalStatus;
  kind: GoalKind;
  competencyId: CompetencyId;
  horizonType: HorizonType;
  horizonValue: string;
  customStart: string;
  customEnd: string;
  parentGoalId: string;
  closeNote: string;
};

function draftFrom(goal: EditableGoal): Draft {
  return {
    title: goal.title,
    why: goal.why,
    status: goal.status as GoalStatus,
    kind: goal.kind as GoalKind,
    competencyId: goal.competencyId as CompetencyId,
    horizonType: goal.horizonType as HorizonType,
    horizonValue: goal.horizonValue ?? '',
    customStart: goal.customStart ?? '',
    customEnd: goal.customEnd ?? '',
    parentGoalId: goal.parentGoalId ?? '',
    closeNote: goal.closeNote ?? '',
  };
}

/**
 * The goal's own fields, edited in place on the masthead.
 *
 * Closed, it is one line of text — the header is for reading the goal, not for
 * administering it, and a form parked open under the why-line would turn the one
 * piece of prose in the app into a form's caption. Open, it is the masthead's own
 * fields in the masthead's own order: title, why, then the four facts the strip
 * above classifies the goal by.
 *
 * Two server rules can only be discovered by trying, so this shows what the server
 * said rather than a generic failure: a goal cannot go to Dropped without a reason,
 * and goals nest one level only. The reason field appears the moment you pick
 * Dropped, so the usual path never trips the rule in the first place.
 */
export function GoalEditForm({ goal, parentOptions, consequences }: GoalEditFormProps) {
  const reduced = useReducedMotion();
  const uid = useId();
  const { editable, isPending, updateGoal, deleteGoal } = useGoalEditing();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => draftFrom(goal));
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);

  // A refresh after some other write re-renders this with new server values; the
  // form is the goal's fields, so it follows them while it is closed.
  const saved = useMemo(() => draftFrom(goal), [goal]);
  useEffect(() => {
    if (!open) setDraft(saved);
  }, [open, saved]);

  useEffect(() => {
    if (open) titleRef.current?.focus();
  }, [open]);

  // Closing the form puts the question away with it, so re-opening never lands
  // you mid-delete on a form you thought you had walked away from.
  useEffect(() => {
    if (!open) setConfirming(false);
  }, [open]);

  /* Asking unmounts the button that was focused. Focus goes to "Keep it" rather
     than to "Really delete" — the safe half of the question — which also means a
     stray Enter or Space backs out instead of destroying the goal. */
  useEffect(() => {
    if (confirming) keepRef.current?.focus();
  }, [confirming]);

  if (!editable) return null;

  const pending = isPending(goal.id);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    // Touching any field means you are editing the goal, not deleting it.
    setConfirming(false);
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const horizonChanged =
    draft.horizonType !== saved.horizonType ||
    draft.horizonValue !== saved.horizonValue ||
    draft.customStart !== saved.customStart ||
    draft.customEnd !== saved.customEnd;

  const showCloseNote =
    draft.status === 'dropped' || draft.status === 'done' || saved.closeNote.length > 0;
  const missingReason = draft.status === 'dropped' && !draft.closeNote.trim();
  const dirty =
    draft.title.trim() !== saved.title ||
    draft.why.trim() !== saved.why ||
    draft.status !== saved.status ||
    draft.kind !== saved.kind ||
    draft.competencyId !== saved.competencyId ||
    draft.parentGoalId !== saved.parentGoalId ||
    draft.closeNote.trim() !== saved.closeNote ||
    horizonChanged;

  const ready = dirty && draft.title.trim().length > 0 && draft.why.trim().length > 0;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready || pending) return;
    setError(null);

    const patch: GoalPatch = {};
    if (draft.title.trim() !== saved.title) patch.title = draft.title.trim();
    if (draft.why.trim() !== saved.why) patch.why = draft.why.trim();
    if (draft.status !== saved.status) patch.status = draft.status;
    if (draft.kind !== saved.kind) patch.kind = draft.kind;
    if (draft.competencyId !== saved.competencyId) patch.competencyId = draft.competencyId;
    if (draft.closeNote.trim() !== saved.closeNote) patch.closeNote = draft.closeNote.trim() || null;
    if (parentOptions && draft.parentGoalId !== saved.parentGoalId) {
      patch.parentGoalId = draft.parentGoalId || null;
    }

    // One horizon field touched re-sends the whole horizon, because the server
    // re-derives all four columns from the type. Leaving the value blank on a
    // period horizon is deliberate: the server then fills in the current period.
    if (horizonChanged) {
      patch.horizonType = draft.horizonType;
      if (draft.horizonType === 'custom') {
        patch.customStart = draft.customStart || null;
        patch.customEnd = draft.customEnd || null;
      } else if (draft.horizonType !== 'none') {
        patch.horizonValue = draft.horizonValue.trim() || null;
      }
    }

    const failure = await updateGoal(patch);
    if (failure) setError(failure);
    else setOpen(false);
  };

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={ghostClass}>
        <Pencil />
        Edit this goal
      </button>
    );
  }

  return (
    <motion.form
      onSubmit={submit}
      initial={reduced ? false : { opacity: 0, y: -3 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18 }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          // Escape backs out of the question first and closes the form second, so
          // it never both cancels a delete and throws away the edits beside it.
          if (confirming) {
            setConfirming(false);
            return;
          }
          setOpen(false);
          setError(null);
        }
      }}
      aria-label="Edit this goal"
      className="flex w-full flex-col gap-4 border-t border-rule-strong pt-4"
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormField htmlFor={`${uid}-title`} label="Title" className="sm:col-span-2">
          <input
            ref={titleRef}
            id={`${uid}-title`}
            value={draft.title}
            onChange={(event) => set('title', event.target.value)}
            disabled={pending}
            className={`w-full ${fieldClass}`}
          />
        </FormField>

        <FormField
          htmlFor={`${uid}-why`}
          label="Why"
          hint="The sentence that decides whether you push or kill this in six months."
          className="sm:col-span-2"
        >
          <textarea
            id={`${uid}-why`}
            rows={2}
            value={draft.why}
            onChange={(event) => set('why', event.target.value)}
            disabled={pending}
            className={areaClass}
          />
        </FormField>

        <FormField htmlFor={`${uid}-status`} label="Status">
          <select
            id={`${uid}-status`}
            value={draft.status}
            onChange={(event) => set('status', event.target.value as GoalStatus)}
            disabled={pending}
            className={selectClass}
          >
            {GOAL_STATUSES.map((value) => (
              <option key={value} value={value}>
                {STATUS_LABEL[value]}
              </option>
            ))}
          </select>
        </FormField>

        <FormField htmlFor={`${uid}-kind`} label="Kind">
          <select
            id={`${uid}-kind`}
            value={draft.kind}
            onChange={(event) => set('kind', event.target.value as GoalKind)}
            disabled={pending}
            className={selectClass}
          >
            {GOAL_KINDS.map((value) => (
              <option key={value} value={value}>
                {sentence(value)}
              </option>
            ))}
          </select>
        </FormField>

        <FormField htmlFor={`${uid}-competency`} label="Competency" className="sm:col-span-2">
          <select
            id={`${uid}-competency`}
            value={draft.competencyId}
            onChange={(event) => set('competencyId', event.target.value as CompetencyId)}
            disabled={pending}
            className={selectClass}
          >
            {COMPETENCY_SEED.map((competency) => (
              <option key={competency.id} value={competency.id}>
                {competency.name}
              </option>
            ))}
          </select>
        </FormField>

        <FormField
          htmlFor={`${uid}-horizon`}
          label="Horizon"
          hint={
            draft.horizonType === 'none'
              ? 'No horizon means no pace line, and this goal is never late.'
              : undefined
          }
        >
          <select
            id={`${uid}-horizon`}
            value={draft.horizonType}
            onChange={(event) => {
              const next = event.target.value as HorizonType;
              setDraft((current) => ({
                ...current,
                horizonType: next,
                // A quarter string in a monthly goal is a CHECK violation waiting
                // to happen, so changing the type drops the old value. Left blank,
                // the server fills in the period we are actually in.
                horizonValue: next === saved.horizonType ? saved.horizonValue : '',
              }));
            }}
            disabled={pending}
            className={selectClass}
          >
            {HORIZON_TYPES.map((value) => (
              <option key={value} value={value}>
                {HORIZON_LABEL[value]}
              </option>
            ))}
          </select>
        </FormField>

        {draft.horizonType !== 'none' && draft.horizonType !== 'custom' ? (
          <FormField
            htmlFor={`${uid}-period`}
            label="Period"
            hint="Leave it empty for the one we are in."
          >
            <input
              id={`${uid}-period`}
              value={draft.horizonValue}
              onChange={(event) => set('horizonValue', event.target.value)}
              disabled={pending}
              spellCheck={false}
              placeholder={HORIZON_PLACEHOLDER[draft.horizonType]}
              className={`type-condensed w-full ${fieldClass}`}
            />
          </FormField>
        ) : null}

        {draft.horizonType === 'custom' ? (
          <div className="flex min-w-0 gap-3">
            <FormField htmlFor={`${uid}-start`} label="Opens" className="flex-1">
              <input
                id={`${uid}-start`}
                type="date"
                value={draft.customStart}
                onChange={(event) => set('customStart', event.target.value)}
                disabled={pending}
                className={`type-condensed w-full ${fieldClass}`}
              />
            </FormField>
            <FormField htmlFor={`${uid}-end`} label="Closes" className="flex-1">
              <input
                id={`${uid}-end`}
                type="date"
                value={draft.customEnd}
                onChange={(event) => set('customEnd', event.target.value)}
                disabled={pending}
                className={`type-condensed w-full ${fieldClass}`}
              />
            </FormField>
          </div>
        ) : null}

        {parentOptions ? (
          <FormField
            htmlFor={`${uid}-parent`}
            label="Rolls up into"
            hint="Goals nest one level only."
            className="sm:col-span-2"
          >
            <select
              id={`${uid}-parent`}
              value={draft.parentGoalId}
              onChange={(event) => set('parentGoalId', event.target.value)}
              disabled={pending}
              className={selectClass}
            >
              <option value="">Nothing — this one stands on its own</option>
              {parentOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.title}
                </option>
              ))}
            </select>
          </FormField>
        ) : null}

        {showCloseNote ? (
          <FormField
            htmlFor={`${uid}-close`}
            label={draft.status === 'dropped' ? 'Dropped because' : 'Closing note'}
            hint={
              draft.status === 'dropped'
                ? 'Required. What you learned by abandoning it is the reason the row stays.'
                : undefined
            }
            className="sm:col-span-2"
          >
            <textarea
              id={`${uid}-close`}
              rows={2}
              value={draft.closeNote}
              onChange={(event) => set('closeNote', event.target.value)}
              disabled={pending}
              className={areaClass}
            />
          </FormField>
        ) : null}
      </div>

      {/* The footer says what will happen if you press the primary button — and
          while the delete question is open, that IS the primary button, so the
          whole strip becomes the question rather than growing a fifth control
          beside the other four. */}
      <div className="flex flex-col gap-3 border-t border-rule pt-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="m-0 min-w-0 text-[12px] leading-[1.45]" aria-live="polite">
          {error ? (
            /* `overdue` is the palette's only red, and a refused write is the one
               thing on this screen that is genuinely wrong. */
            <span className="text-overdue">{error}</span>
          ) : confirming && consequences ? (
            <span className="text-ink-muted">{consequenceSentence(consequences)}</span>
          ) : missingReason ? (
            <span className="text-ink-muted">
              Dropping it needs a reason before this will save.
            </span>
          ) : dirty ? (
            <span className="text-ink-faint">Nothing is written until you save.</span>
          ) : (
            <span className="text-ink-faint">No changes yet.</span>
          )}
        </p>
        <div className="flex items-center gap-1 sm:shrink-0">
          {confirming && consequences ? (
            <>
              <button
                type="button"
                /* `overdue` is redefined in all six themes; a hard-coded red
                   would be mud on carbon. Tinted rather than filled, because the
                   signal is the only solid block of colour on this screen. */
                className={`${ghostClass} border border-overdue font-medium text-overdue hover:bg-overdue-soft`}
                disabled={pending}
                onClick={async () => {
                  setError(null);
                  // Resolves null having already left for the dashboard; anything
                  // else is the server's own sentence, and we stay put with it.
                  const failure = await deleteGoal();
                  if (failure) {
                    setConfirming(false);
                    setError(failure);
                  }
                }}
              >
                {pending ? 'Deleting' : 'Really delete'}
              </button>
              <button
                ref={keepRef}
                type="button"
                className={ghostClass}
                disabled={pending}
                onClick={() => setConfirming(false)}
              >
                Keep it
              </button>
            </>
          ) : (
            <>
              {/* Dropping is the usual way out of a goal and lives in the status
                  picker above; this is for the one that should never have been a
                  goal. Quiet, last in the tab order before Cancel, and it asks. */}
              {consequences ? (
                <button
                  type="button"
                  className={`${ghostClass} mr-2 text-ink-faint hover:text-overdue`}
                  disabled={pending}
                  onClick={() => {
                    setError(null);
                    setConfirming(true);
                  }}
                >
                  Delete
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setError(null);
                }}
                disabled={pending}
                className={ghostClass}
              >
                Cancel
              </button>
              <button type="submit" disabled={!ready || pending} className={filledClass}>
                {pending ? 'Saving' : 'Save goal'}
              </button>
            </>
          )}
        </div>
      </div>
    </motion.form>
  );
}

/* ------------------------------------------------------------ add a milestone */

export type AddMilestoneFormProps = {
  /** Inherited from the goal, per the spec. The form never asks for it. */
  competencyId: string;
  /** Appended to the end of the list. Pass `milestones.length`. */
  nextSortOrder?: number;
};

export function AddMilestoneForm({ competencyId, nextSortOrder }: AddMilestoneFormProps) {
  const reduced = useReducedMotion();
  const { editable, busy, addMilestone } = useGoalEditing();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  if (!editable) return null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    const id = await addMilestone({
      title: trimmed,
      competencyId,
      targetDate: targetDate || null,
      sortOrder: nextSortOrder,
    });
    setSaving(false);
    if (id) {
      setTitle('');
      setTargetDate('');
      inputRef.current?.focus();
    }
  };

  return (
    <div className="border-t border-rule pt-2">
      <AnimatePresence initial={false} mode="wait">
        {open ? (
          <motion.form
            key="form"
            onSubmit={submit}
            initial={reduced ? false : { opacity: 0, y: -3 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? undefined : { opacity: 0 }}
            transition={{ duration: 0.16 }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setOpen(false);
              }
            }}
            className="flex flex-col gap-2 py-1 sm:flex-row sm:flex-wrap sm:items-center"
          >
            <input
              ref={inputRef}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              disabled={saving || busy}
              placeholder="A checkpoint worth telling someone about"
              aria-label="Milestone title"
              className={`w-full sm:min-w-[220px] sm:w-auto sm:flex-grow ${fieldClass}`}
            />
            <div className="flex items-center gap-2">
              <input
                type="date"
                value={targetDate}
                onChange={(event) => setTargetDate(event.target.value)}
                disabled={saving || busy}
                aria-label="Target date, optional"
                title="Target date, optional"
                className={`type-condensed w-[150px] shrink-0 sm:w-[136px] ${fieldClass}`}
              />
              <button
                type="submit"
                disabled={!title.trim() || saving || busy}
                className={filledClass}
              >
                {saving ? 'Adding' : 'Add'}
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className={`${ghostClass} ml-auto sm:ml-0`}
              >
                Done adding
              </button>
            </div>
          </motion.form>
        ) : (
          <motion.button
            key="ghost"
            type="button"
            onClick={() => setOpen(true)}
            initial={reduced ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.16 }}
            className={`${ghostClass} -ml-2`}
          >
            <Plus />
            Add a milestone
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ----------------------------------------------------------------- add a task */

export type AddTaskFormProps = {
  /** Null for a goal that holds its tasks directly, with no milestones. */
  milestoneId?: string | null;
  placeholder?: string;
  /**
   * The closed state's wording. Worth setting on the goal-level form when the goal
   * also has milestones, where a bare "Add a task" does not say where it lands.
   */
  label?: string;
  /** Start expanded — useful directly under a milestone that has no tasks yet. */
  startOpen?: boolean;
};

export function AddTaskForm({
  milestoneId = null,
  placeholder = 'Something you can finish inside a week',
  label = 'Add a task',
  startOpen = false,
}: AddTaskFormProps) {
  const reduced = useReducedMotion();
  const { editable, busy, addTask } = useGoalEditing();
  const [open, setOpen] = useState(startOpen);
  const [title, setTitle] = useState('');
  // Remembered between adds: a burst of tasks is usually a burst of one size.
  const [effort, setEffort] = useState<Effort>('M');
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  if (!editable) return null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    const id = await addTask({ title: trimmed, effort, milestoneId });
    setSaving(false);
    if (id) {
      setTitle('');
      inputRef.current?.focus();
    }
  };

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={`${ghostClass} -ml-2`}>
        <Plus />
        {label}
      </button>
    );
  }

  return (
    <motion.form
      onSubmit={submit}
      initial={reduced ? false : { opacity: 0, y: -3 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.16 }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          setOpen(false);
        }
      }}
      className="flex flex-col gap-2 py-2 sm:flex-row sm:flex-wrap sm:items-center"
    >
      <input
        ref={inputRef}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        disabled={saving || busy}
        placeholder={placeholder}
        aria-label="Task title"
        className={`w-full sm:min-w-[180px] sm:w-auto sm:flex-grow ${fieldClass}`}
      />

      <div className="flex items-center gap-2">
        <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Effort">
          {EFFORTS.map((size) => {
            const on = size === effort;
            return (
              <button
                key={size}
                type="button"
                onClick={() => setEffort(size)}
                aria-pressed={on}
                title={size === 'S' ? 'Small' : size === 'M' ? 'Medium' : 'Large'}
                className={`type-condensed h-11 w-11 rounded-[3px] border text-[13px] transition-colors sm:h-8 sm:w-8 sm:text-[11.5px] ${
                  on
                    ? 'border-ink bg-ink text-ground'
                    : 'border-rule bg-surface text-ink-faint hover:border-rule-strong hover:text-ink-muted'
                }`}
              >
                {size}
              </button>
            );
          })}
        </div>

        <button
          type="submit"
          disabled={!title.trim() || saving || busy}
          className={outlinedClass}
        >
          {saving ? 'Adding' : 'Add'}
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className={`${ghostClass} ml-auto sm:ml-0`}
        >
          Done adding
        </button>
      </div>
    </motion.form>
  );
}

/* -------------------------------------------------------------- task controls */

/**
 * The per-task row slot: start it, tick it, or put it back.
 *
 * Tree draws the checkbox itself and draws it inert, so this is the live control.
 * No confirmation on any of the three — the undo in the toast is the way back, and
 * `untickTask` means even a missed undo costs one press.
 */
export function TaskRowControls({ task }: { task: TaskRef & { title: string } }) {
  const {
    editable,
    isPending,
    startTask,
    tickTask,
    untickTask,
    renameTask,
    archiveTask,
    deleteTask,
  } = useGoalEditing();
  const [editing, setEditing] = useState(false);
  const close = useCallback(() => setEditing(false), []);

  if (!editable) return null;

  const pending = isPending(task.id);
  const done = task.status === 'done';
  const doing = task.status === 'doing';

  /* The row keeps the one-click action it had; everything else is behind the
     pencil. A task row is a checkbox, a title and a size, and putting rename,
     archive and delete on it would have made ticking something harder in order
     to make changing your mind easier. */
  const pencil = (
    <button
      type="button"
      disabled={pending}
      onClick={() => setEditing((current) => !current)}
      className={rowQuiet}
      aria-label={editing ? 'Close the editor' : 'Rename, archive or delete this task'}
      aria-expanded={editing}
    >
      {editing ? <Close /> : <Pencil />}
    </button>
  );

  const editor = editing ? (
    <RowEditor
      kind="task"
      title={task.title}
      finished={done}
      busy={pending}
      onRename={(title) => renameTask(task, title)}
      onArchive={() => archiveTask(task)}
      onDelete={() => deleteTask(task)}
      onClose={close}
    />
  ) : null;

  if (done) {
    return (
      <span className="flex min-w-0 flex-col items-end">
        <span className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={pending}
            onClick={() => void untickTask(task)}
            className={rowQuiet}
          >
            Reopen
          </button>
          {pencil}
        </span>
        {editor}
      </span>
    );
  }

  return (
    <span className="flex min-w-0 flex-col items-end">
      <span className="flex shrink-0 items-center gap-1">
        {doing ? null : (
          <button
            type="button"
            disabled={pending}
            onClick={() => void startTask(task)}
            className={rowQuiet}
          >
            Start
          </button>
        )}
        <button
          type="button"
          disabled={pending}
          onClick={() => void tickTask(task)}
          className={rowOutlined}
        >
          <Check />
          Done
        </button>
        {pencil}
      </span>
      {editor}
    </span>
  );
}


/* --------------------------------------------------------------- row editing */

/**
 * Rename / archive / delete, for one row, at either level.
 *
 * One component for milestones and tasks because the two API routes were written
 * to the same shape on purpose, and because the rules are identical: a row that
 * is finished can be archived but not deleted, and a row that is not can be
 * deleted but has nothing yet worth archiving.
 *
 * It is behind a toggle rather than sitting in the row, because a task row is a
 * checkbox, a title and a size, and three more buttons on it would make the
 * common case — ticking something — harder in order to make a rare one easier.
 *
 * **Delete asks twice.** Not with a `confirm()`, which blocks the whole renderer
 * and reads as a browser error, but by making the button become the question.
 * The second press is the one that sends, and anything else — Escape, Cancel,
 * closing the editor, typing in the title — puts it back. Every other write on
 * this screen has an undo in the toast; this one cannot have one, so the asking
 * happens before rather than after.
 */
function RowEditor({
  kind,
  title,
  finished,
  busy,
  onRename,
  onArchive,
  onDelete,
  onClose,
}: {
  kind: 'milestone' | 'task';
  title: string;
  /** Reached, for a milestone; ticked, for a task. Decides archive vs delete. */
  finished: boolean;
  busy: boolean;
  onRename: (title: string) => Promise<boolean>;
  onArchive: () => Promise<boolean>;
  onDelete: () => Promise<boolean>;
  onClose: () => void;
}) {
  const uid = useId();
  const [draft, setDraft] = useState(title);
  const [confirming, setConfirming] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // rAF rather than a bare focus(): the editor mounts inside a row that is
    // still settling, and focusing mid-layout scrolls the tree by a few pixels.
    const id = requestAnimationFrame(() => inputRef.current?.select());
    return () => cancelAnimationFrame(id);
  }, []);

  /* Pressing Delete unmounts the button that was focused, and focus falls back to
     the body — where the Escape handler below never sees it, and where the next
     Tab starts from the top of the document. So focus moves to "Keep it": the
     safe half of the question, never the destructive one, which also means a
     stray Enter or Space backs out instead of deleting. */
  useEffect(() => {
    if (confirming) keepRef.current?.focus();
  }, [confirming]);

  const trimmed = draft.trim();
  const changed = trimmed.length > 0 && trimmed !== title;

  const save = async () => {
    if (!changed) {
      onClose();
      return;
    }
    if (await onRename(trimmed)) onClose();
  };

  return (
    <div
      className="mt-1.5 flex flex-col gap-2 rounded-[3px] border border-rule bg-surface-2 p-2"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          // Escape backs out of the question first and the editor second, so it
          // never both cancels a delete and closes the thing you were editing.
          if (confirming) setConfirming(false);
          else onClose();
        }
      }}
    >
      <label htmlFor={`${uid}-title`} className="sr-only">
        {kind === 'milestone' ? 'Milestone title' : 'Task title'}
      </label>
      <input
        ref={inputRef}
        id={`${uid}-title`}
        value={draft}
        disabled={busy}
        maxLength={300}
        onChange={(event) => {
          setDraft(event.target.value);
          setConfirming(false);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            void save();
          }
        }}
        className={`w-full ${fieldClass}`}
      />

      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className={rowOutlined} disabled={busy || !changed} onClick={save}>
          <Check />
          Save
        </button>
        <button type="button" className={rowQuiet} disabled={busy} onClick={onClose}>
          Cancel
        </button>

        <span className="flex-grow" />

        {finished ? (
          <button
            type="button"
            className={rowQuiet}
            disabled={busy}
            onClick={async () => {
              if (await onArchive()) onClose();
            }}
          >
            Archive
          </button>
        ) : confirming ? (
          <>
            <button
              type="button"
              /* `overdue` is the palette's red and is redefined in all six themes;
                 a hard-coded one would be mud on carbon. Tinted rather than
                 filled, because nothing else on this screen is a solid block of
                 colour except the signal. */
              className={`${rowButton} border border-overdue font-medium text-overdue hover:bg-overdue-soft`}
              disabled={busy}
              onClick={async () => {
                if (await onDelete()) onClose();
              }}
            >
              Really delete
            </button>
            <button
              ref={keepRef}
              type="button"
              className={rowQuiet}
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              Keep it
            </button>
          </>
        ) : (
          <button
            type="button"
            className={rowQuiet}
            disabled={busy}
            onClick={() => setConfirming(true)}
          >
            Delete
          </button>
        )}
      </div>

      {finished ? (
        <p className="m-0 text-[11.5px] leading-snug text-ink-faint">
          {kind === 'milestone'
            ? 'Reached milestones are not deleted — the evidence on them is the record. Archiving takes it out of the tree and the count and keeps the row.'
            : 'Ticked tasks are not deleted — this one is counted in the progress above. Archiving takes it out of both and keeps the row.'}
        </p>
      ) : kind === 'milestone' ? (
        <p className="m-0 text-[11.5px] leading-snug text-ink-faint">
          Any tasks under it move up to the goal. They are not deleted with it.
        </p>
      ) : null}
    </div>
  );
}

/* --------------------------------------------------------- milestone controls */

export type MilestoneRowControlsProps = {
  milestone: MilestoneRef & { title: string; evidenceUrl?: string | null; evidenceNote?: string | null };
  /** This goal's tasks. Marking a milestone reached completes the ones left under it. */
  tasks: readonly { id: string; milestoneId: string | null; status: string }[];
  index?: number;
  /** Pass the full ordered milestone list to get the reorder handles. */
  ordered?: readonly { id: string }[];
};

/**
 * The per-milestone slot. One button until you press it, then the evidence form —
 * inline on a desktop, a keyboard-aware sheet on a phone.
 *
 * Marking it reached is the only place in the app that asks for something, and the
 * ask is the evidence itself, never a confirmation. When it lands, the flourish
 * sweeps the row once and is gone.
 */
export function MilestoneRowControls({
  milestone,
  tasks,
  index,
  ordered,
}: MilestoneRowControlsProps) {
  const {
    editable,
    isPending,
    celebrating,
    toast,
    completeMilestone,
    reopenMilestone,
    saveEvidence,
    renameMilestone,
    archiveMilestone,
    deleteMilestone,
  } = useGoalEditing();
  const [capturing, setCapturing] = useState(false);
  const [editing, setEditing] = useState(false);
  // A third panel, and only ever one of the three is open: `close` clears all of
  // them and every opener calls it first, so the row has one open thing at a time.
  const [rowEditing, setRowEditing] = useState(false);

  const close = useCallback(() => {
    setCapturing(false);
    setEditing(false);
    setRowEditing(false);
  }, []);

  /* The database CHECK behind "a milestone cannot be done with both evidence
     fields empty" comes back as a 422 with a sentence attached. It is about the
     two fields you are looking at, so it belongs under them and not only in a
     toast at the foot of the page. */
  const failure = toast?.tone === 'error' ? toast.message : null;

  if (!editable) return null;

  const pending = isPending(milestone.id);
  const reached = milestone.status === 'done';
  const remainingTaskIds = tasks
    .filter((task) => task.milestoneId === milestone.id && task.status !== 'done')
    .map((task) => task.id);

  return (
    <div className="flex flex-col">
      <MilestoneFlourish active={celebrating === milestone.id}>
        <div className="flex flex-wrap items-center gap-2">
          {reached ? (
            <>
              <button
                type="button"
                className={outlinedClass}
                disabled={pending}
                onClick={() => {
                  const next = !editing;
                  close();
                  setEditing(next);
                }}
              >
                {editing ? 'Close' : 'Edit evidence'}
              </button>
              <button
                type="button"
                className={ghostClass}
                disabled={pending}
                onClick={() => void reopenMilestone(milestone)}
              >
                Reopen
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className={filledClass}
                disabled={pending}
                onClick={() => {
                  const next = !capturing;
                  close();
                  setCapturing(next);
                }}
              >
                {capturing ? 'Close' : 'Mark reached'}
              </button>
              {remainingTaskIds.length > 0 ? (
                <span className="text-[12px] text-ink-muted">
                  {remainingTaskIds.length === 1
                    ? 'The one task still open is ticked with it.'
                    : `The ${remainingTaskIds.length} tasks still open are ticked with it.`}
                </span>
              ) : null}
            </>
          )}

          <button
            type="button"
            className={rowQuiet}
            disabled={pending}
            onClick={() => {
              const next = !rowEditing;
              close();
              setRowEditing(next);
            }}
            aria-label={
              rowEditing ? 'Close the editor' : 'Rename, archive or delete this milestone'
            }
            aria-expanded={rowEditing}
          >
            {rowEditing ? <Close /> : <Pencil />}
          </button>

          {ordered && typeof index === 'number' ? (
            <>
              <span className="flex-grow" />
              <MilestoneReorderControls index={index} ordered={ordered} />
            </>
          ) : null}
        </div>
      </MilestoneFlourish>

      {rowEditing ? (
        <RowEditor
          kind="milestone"
          title={milestone.title}
          finished={reached}
          busy={pending}
          onRename={(title) => renameMilestone(milestone, title)}
          onArchive={() => archiveMilestone(milestone)}
          onDelete={async () => (await deleteMilestone(milestone)) !== null}
          onClose={close}
        />
      ) : null}

      <EvidenceSheet
        open={capturing}
        milestoneTitle={milestone.title}
        mode="capture"
        busy={pending}
        error={failure}
        onSubmit={async (value) => {
          const ok = await completeMilestone(milestone, value, { remainingTaskIds });
          if (ok) close();
        }}
        onCancel={close}
      />

      <EvidenceSheet
        open={editing}
        milestoneTitle={milestone.title}
        mode="edit"
        busy={pending}
        error={failure}
        initial={{
          evidenceUrl: milestone.evidenceUrl ?? null,
          evidenceNote: milestone.evidenceNote ?? null,
        }}
        onSubmit={async (value) => {
          const ok = await saveEvidence(milestone.id, value);
          if (ok) close();
        }}
        onCancel={close}
      />
    </div>
  );
}


/* ------------------------------------------------------------ archived shelf */

export type ArchivedShelfProps = {
  milestones: readonly { id: string; title: string }[];
  tasks: readonly { id: string; title: string }[];
};

/**
 * Everything archived on this goal, and the way back.
 *
 * This exists because without it `Archive` would be a one-way door wearing a
 * reversible label. The toast that appears when you archive something carries an
 * Undo, but it lasts a few seconds; after that the row is in the database, out of
 * every screen, and reachable only by someone willing to write SQL. "Archived"
 * has to mean "put away", not "lost", or it is worse than a delete — a delete at
 * least tells you the truth.
 *
 * Collapsed by default and absent entirely when there is nothing in it, so the
 * common case — a goal that has never archived anything — pays nothing for it.
 */
export function ArchivedShelf({ milestones, tasks }: ArchivedShelfProps) {
  const { editable, isPending, restoreMilestone, restoreTask } = useGoalEditing();
  const [open, setOpen] = useState(false);

  const total = milestones.length + tasks.length;
  if (!editable || total === 0) return null;

  return (
    <div className="mt-2 border-t border-rule pt-2">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        className={ghostClass}
        aria-expanded={open}
      >
        <Caret up={open} />
        {total === 1 ? '1 archived item' : `${total} archived items`}
      </button>

      {open ? (
        <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
          {[
            ...milestones.map((row) => ({ ...row, kind: 'milestone' as const })),
            ...tasks.map((row) => ({ ...row, kind: 'task' as const })),
          ].map((row) => {
            const pending = isPending(row.id);
            return (
              <li
                key={row.id}
                className="flex items-center gap-2 rounded-[3px] px-2 py-1 hover:bg-surface-2"
              >
                <span className="type-condensed shrink-0 text-[11px] uppercase text-ink-faint">
                  {row.kind}
                </span>
                {/* An archived title is still the person's own words, and some of
                    them are long. It wraps rather than being clipped — this is
                    the one place these rows are readable at all. */}
                <span className="min-w-0 flex-grow break-words text-[13px] text-ink-muted">
                  {row.title}
                </span>
                <button
                  type="button"
                  disabled={pending}
                  className={rowQuiet}
                  onClick={() =>
                    void (row.kind === 'milestone' ? restoreMilestone(row.id) : restoreTask(row.id))
                  }
                >
                  Restore
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------ reorder controls */

/**
 * Keyboard- and touch-reachable milestone reordering.
 *
 * Milestones are a narrative — "documents ingesting", then "search working", then
 * "a real user runs it" — so their order is content, not decoration. Drag is the
 * nice version and the caller is free to add it (`reorderMilestones` takes any
 * ordering); these two are the version that also works with a keyboard.
 *
 * They stack vertically at table density on a desktop and lay out side by side at
 * full touch size on a phone, because a 44px vertical stack would be taller than
 * the row it belongs to.
 */
export function MilestoneReorderControls({
  index,
  ordered,
}: {
  index: number;
  ordered: readonly { id: string }[];
}) {
  const { editable, busy, reorderMilestones } = useGoalEditing();
  if (!editable || ordered.length < 2) return null;

  const move = (to: number) => {
    const ids = ordered.map((item) => item.id);
    void reorderMilestones(moveInOrder(ids, index, to));
  };

  const base =
    'flex h-11 w-11 items-center justify-center rounded-[3px] text-ink-faint transition-colors ' +
    'hover:bg-surface-2 hover:text-ink-muted disabled:cursor-not-allowed disabled:opacity-25 ' +
    'sm:h-[18px] sm:w-[18px]';

  return (
    <span className="flex shrink-0 flex-row items-center gap-1 sm:flex-col sm:gap-[2px]">
      <button
        type="button"
        className={base}
        disabled={busy || index === 0}
        onClick={() => move(index - 1)}
        aria-label="Move milestone earlier"
      >
        <Caret up />
      </button>
      <button
        type="button"
        className={base}
        disabled={busy || index === ordered.length - 1}
        onClick={() => move(index + 1)}
        aria-label="Move milestone later"
      >
        <Caret />
      </button>
    </span>
  );
}

/* ---------------------------------------------------------------------- toast */

/**
 * The feedback line for every write on this screen.
 *
 * Ticking a task gets no confirmation dialog — it gets this, with an Undo that is
 * live for eight seconds. That is the trade the spec asks for: no friction going
 * in, a cheap way back out.
 *
 * It is a rule and a line of type on a raised surface, not a coloured banner. Only
 * a completion earns the signal colour, and it earns it as one small mark rather
 * than by tinting the whole strip; a failure is the palette's only red, because a
 * failed write is the one thing here that is genuinely wrong.
 */
export function GoalActionToast({
  toast,
  onDismiss,
}: {
  toast: GoalToast | null;
  onDismiss: () => void;
}) {
  const reduced = useReducedMotion();

  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center px-4 pb-4 sm:pb-6"
      style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
    >
      <AnimatePresence>
        {toast ? (
          <motion.div
            key={toast.id}
            role="status"
            aria-live="polite"
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
            transition={{ duration: 0.18, ease: [0.2, 0.7, 0.3, 1] }}
            className="pointer-events-auto flex w-full max-w-[420px] items-center gap-2 rounded-[4px] border border-rule bg-surface px-3 py-2 shadow-[0_10px_30px_rgba(0,0,0,0.16)] sm:w-auto"
          >
            {toast.tone === 'done' ? (
              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] bg-signal">
                <Check on="signal" />
              </span>
            ) : null}

            <span
              className={`min-w-0 flex-grow text-[13px] leading-[1.4] ${
                toast.tone === 'error' ? 'text-overdue' : 'text-ink'
              }`}
            >
              {toast.message}
            </span>

            {toast.undo ? (
              <button
                type="button"
                onClick={toast.undo}
                className="inline-flex h-11 shrink-0 items-center rounded-[3px] px-2 text-[13px] font-medium text-ink-muted underline underline-offset-4 transition-colors hover:text-ink sm:h-8"
              >
                Undo
              </button>
            ) : null}

            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss"
              className="inline-flex h-11 w-9 shrink-0 items-center justify-center rounded-[3px] text-ink-faint transition-colors hover:bg-surface-2 hover:text-ink sm:h-8 sm:w-7"
            >
              <Close />
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/** The toast, wired to the provider. Render once, anywhere inside it. */
export function GoalEditingToast() {
  const { toast, dismissToast } = useGoalEditing();
  return <GoalActionToast toast={toast} onDismiss={dismissToast} />;
}

/* --------------------------------------------------------------------- glyphs */

function Plus() {
  return (
    <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden focusable="false">
      <path d="M5.5 1v9M1 5.5h9" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function Pencil() {
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden focusable="false">
      <path
        d="M8.2 1.6 10.4 3.8 4.3 9.9 1.5 10.5l.6-2.8z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Check({ on }: { on?: 'signal' }) {
  return (
    <svg
      viewBox="0 0 12 12"
      width="11"
      height="11"
      fill="none"
      aria-hidden
      focusable="false"
      className="shrink-0"
    >
      <path
        d="M2.5 6.2 4.8 8.5 9.5 3.8"
        stroke={on === 'signal' ? 'var(--ink-on-signal)' : 'currentColor'}
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Caret({ up }: { up?: boolean }) {
  return (
    <svg
      viewBox="0 0 12 12"
      width="11"
      height="11"
      fill="none"
      aria-hidden
      focusable="false"
      className={up ? 'rotate-180' : ''}
    >
      <path
        d="M3 4.5 6 7.5 9 4.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Close() {
  return (
    <svg viewBox="0 0 12 12" width="11" height="11" fill="none" aria-hidden focusable="false">
      <path
        d="M3 3l6 6M9 3l-6 6"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}
