/**
 * Write an approved plan under a goal: milestones, then their tasks.
 *
 * Lifted out of the plan route so quick-add can write the same rows the same way.
 * Two code paths inserting into these two tables with their own sort-order rules
 * is the bug this prevents — the second one always drifts.
 *
 * The driver is neon-http, which has no interactive transactions, so ids are
 * minted here and both inserts go as one `db.batch`. Nothing is read back.
 *
 * Two exports, one row builder: `writePlan` for an existing goal (it reads where
 * the existing milestones stop, then writes), and `planRows` for a caller that
 * needs the rows to join a batch of its own — quick-add puts the goal insert in
 * front of them so Save is all-or-nothing.
 */

import { desc, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { v4 as uuid } from 'uuid';

import { db } from '@/lib/db';
import { milestones, tasks } from '@/lib/db/schema';
import type { GeneratedPlan } from '@/app/career/_components/GoalDetail/plan';

export type PlanRows = {
  milestones: (typeof milestones.$inferInsert)[];
  tasks: (typeof tasks.$inferInsert)[];
};

/**
 * Build the rows, execute nothing.
 *
 * Split out for quick-add, which inserts the goal and its plan in a single
 * `db.batch` — one press of Save has to leave a goal with its plan or nothing at
 * all, and it cannot do that if this module runs its own statements. `startAt`
 * is the first `sortOrder` to use: {@link writePlan} reads it off the existing
 * milestones, a brand-new goal has none and starts at 0.
 */
export function planRows(
  goalId: string,
  competencyId: string,
  plan: GeneratedPlan,
  startAt: number,
): PlanRows {
  let sortOrder = startAt;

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

  return { milestones: milestoneRows, tasks: taskRows };
}

export async function writePlan(
  goalId: string,
  competencyId: string,
  plan: GeneratedPlan,
): Promise<{ milestones: number; tasks: number }> {
  // Existing milestones decide where this plan starts. A goal that already has
  // three keeps them; the plan is appended, never interleaved.
  const [last] = await db
    .select({ sortOrder: milestones.sortOrder })
    .from(milestones)
    .where(eq(milestones.goalId, goalId))
    .orderBy(desc(milestones.sortOrder))
    .limit(1);

  const { milestones: milestoneRows, tasks: taskRows } = planRows(
    goalId,
    competencyId,
    plan,
    (last?.sortOrder ?? -1) + 1,
  );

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
