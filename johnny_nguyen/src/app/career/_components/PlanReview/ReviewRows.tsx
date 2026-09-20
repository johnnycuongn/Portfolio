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

/** A checkbox drawn to match the inert one `Tree` puts on every task row. */
function Tick({
  checked,
  onChange,
  label,
  dimmed,
}: {
  checked: boolean;
  onChange: () => void;
  label: string;
  dimmed?: boolean;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      // The hit area is 44px even though the mark is 18px: the mark is sized to
      // match the tree's checkbox, the target is sized for a thumb.
      className="flex h-11 w-8 shrink-0 items-center justify-center sm:h-8 sm:w-7"
    >
      <span
        className={`flex h-[18px] w-[18px] items-center justify-center rounded-[3px] border transition-colors ${
          checked
            ? 'border-signal bg-signal'
            : `border-rule-strong bg-surface ${dimmed ? 'opacity-50' : ''}`
        }`}
      >
        {checked ? <Check on="signal" /> : null}
      </span>
    </button>
  );
}

function EffortPicker({
  value,
  onChange,
  disabled,
}: {
  value: Effort;
  onChange: (next: Effort) => void;
  disabled: boolean;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Effort">
      {EFFORTS.map((size) => {
        const on = size === value;
        return (
          <button
            key={size}
            type="button"
            disabled={disabled}
            onClick={() => onChange(size)}
            aria-pressed={on}
            title={size === 'S' ? 'Small' : size === 'M' ? 'Medium' : 'Large'}
            className={`type-condensed h-11 w-8 rounded-[3px] border text-[13px] transition-colors disabled:opacity-40 sm:h-7 sm:w-7 sm:text-[11.5px] ${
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
  );
}

/* --------------------------------------------------------------------- panel */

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
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {review.map((milestone) => {
        const off = !milestone.included;
        return (
          <li key={milestone.id} className="border-b border-rule last:border-b-0">
            <div className="flex items-center gap-1 py-1.5">
              <Tick
                checked={milestone.included}
                onChange={() => onToggleMilestone(milestone.id)}
                label={`Include the milestone ${milestone.title}`}
              />
              <input
                value={milestone.title}
                disabled={busy}
                onChange={(event) => onRenameMilestone(milestone.id, event.target.value)}
                maxLength={PLAN_LIMITS.titleMax}
                aria-label="Milestone title"
                /* Borderless until you reach for it. Fifteen bordered fields stacked
                   would read as a form to fill in, and this is a list to approve. */
                className={`min-w-0 flex-grow rounded-[3px] border border-transparent bg-transparent px-2 py-1.5 text-[14px] font-medium outline-none transition-colors hover:border-rule focus:border-signal focus:bg-surface-2 ${
                  off ? 'text-ink-faint line-through' : 'text-ink'
                }`}
              />
            </div>

            {milestone.tasks.length > 0 ? (
              /* The same shallow indent and hairline the tree uses for a
                 milestone's tasks, so the panel previews the shape it is about
                 to create rather than inventing a second one. */
              <div className="mb-1.5 ml-[34px] border-l border-rule pl-2 sm:ml-[30px]">
                {milestone.tasks.map((task) => {
                  // A task under an unticked milestone is not going anywhere,
                  // whatever its own checkbox says. Greyed, and inert.
                  const taskOff = off || !task.included;
                  return (
                    <div key={task.id} className="flex items-center gap-1">
                      <Tick
                        checked={milestone.included && task.included}
                        dimmed={off}
                        onChange={() => onToggleTask(milestone.id, task.id)}
                        label={`Include the task ${task.title}`}
                      />
                      <input
                        value={task.title}
                        disabled={busy || off}
                        onChange={(event) =>
                          onRenameTask(milestone.id, task.id, event.target.value)
                        }
                        maxLength={PLAN_LIMITS.titleMax}
                        aria-label="Task title"
                        className={`min-w-0 flex-grow rounded-[3px] border border-transparent bg-transparent px-2 py-1.5 text-[13.5px] outline-none transition-colors hover:border-rule focus:border-signal focus:bg-surface-2 disabled:hover:border-transparent ${
                          taskOff ? 'text-ink-faint line-through' : 'text-ink'
                        }`}
                      />
                      <EffortPicker
                        value={task.effort}
                        disabled={busy || off}
                        onChange={(next) => onEffort(milestone.id, task.id, next)}
                      />
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="m-0 mb-2 ml-[34px] text-[12.5px] text-ink-muted sm:ml-[30px]">
                No tasks under this one — you can add them once it is in the tree.
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
